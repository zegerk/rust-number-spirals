import { Points, Raster, Shape, wasm_memory } from 'wasm-rust-number-spirals';
import { nextTask } from './tasks.js';

// Four 32-bit words per dot, as appended by Spiral.next_points.
const WORDS = 4;
const SLICE = 2048;
const FLAGS = { mersenne: 1, twin: 2, germain: 4, safe: 8, cousin: 16, balanced: 32, 'six-apart': 64, emirp: 128 };
export const HIDE = { ...FLAGS, 'other-prime': 1 << 8, composite: 1 << 9 };

// Whether a dot is hidden by the `hidden` mask, as is_hidden in raster.rs decides. `metadata` is
// the last word of the dot's record.
export function isHidden(metadata, hidden) {
  const flags = metadata & 255, divisors = (metadata >>> 8) & 255;
  if (divisors !== 1) return (hidden & HIDE.composite) !== 0;
  if (flags === 0) return (hidden & HIDE['other-prime']) !== 0;
  return (flags & ~hidden) === 0;
}

function surface(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.className = 'point-mipmap';
  canvas.style.opacity = '0';
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D is unavailable');
  return context;
}

// ImageData reads the pixels straight out of WASM memory; putImageData copies them. The buffer is
// read after image(), which can grow the memory and so detach an earlier buffer.
function showRaster(context, raster) {
  const { width, height } = raster;
  const pointer = raster.image();
  const pixels = new Uint8ClampedArray(wasm_memory().buffer, pointer, width * height * 4);
  context.putImageData(new ImageData(pixels, width, height), 0, 0);
  return context;
}

// The canvases only receive finished pixels: the dots and the prefiltered mip levels are
// rasterized in WASM. Each Raster owns WASM memory, so it is freed as soon as it is shown.
function mipmaps(raster) {
  const levels = [];
  for (let level = raster; ; ) {
    levels.push(showRaster(surface(level.width, level.height), level));
    const next = level.width > 768 ? level.downsample() : null;
    level.free();
    if (!next) return levels;
    level = next;
  }
}

function paintInSlices(raster, count, paint, done, onCancel = () => {}) {
  let isCancelled = false;
  (async () => {
    let start = 0;
    do {
      await nextTask();
      if (isCancelled) {
        raster.free();
        onCancel();
        return;
      }
      const deadline = performance.now() + 6;
      do {
        const end = Math.min(start + SLICE, count);
        paint(start, end);
        start = end;
      } while (start < count && performance.now() < deadline);
    } while (start < count);
    done(raster);
  })();
  return () => { isCancelled = true; };
}

export class PointLayer {
  // `style` holds the `palette`, the RGBA of every color key as returned by wasm.palette(); the
  // `shape` and its `size`, a fraction of `radius`; and `fills`, as returned by wasm.fills_cells().
  constructor(count, radius, extent, container, style) {
    this.points = new Points(count);
    this.radius = radius;
    this.extent = extent;
    this.container = container;
    this.hidden = 0;
    this.style = style;
    this.side = Math.max(1, Math.min(3072, Math.ceil(2 * devicePixelRatio *
      Math.min(container.clientWidth, container.clientHeight))));
    this.raster = new Raster(this.side, this.side);
    this.levels = [];
    this.detail = surface(1, 1);
    this.detail.canvas.className = 'point-detail';
    this.detail.canvas.style.opacity = '1';
    this.detail.canvas.hidden = true;
    this.pendingLayout = null;
  }

  syncCanvases() {
    const overlays = [...this.container.querySelectorAll(':scope > canvas.prime-gap-overlay')];
    this.container.replaceChildren(...this.levels.map(level => level.canvas), this.detail.canvas, ...overlays, this.svg);
  }

  append(spiral) {
    const start = this.points.length;
    spiral.next_points(this.points, SLICE);
    this.paint(this.raster, this.side / this.extent, 0, 0, start, this.points.length);
  }

  // Pixel position = scale * spiral position + offset.
  paint(raster, scale, offsetX, offsetY, start, end, style = this.style) {
    raster.draw(this.points, start, end, scale, offsetX, offsetY, this.radius * style.size * scale,
      style.shape, style.fills, this.hidden, style.palette);
  }

  attach(svg, viewport, onPick) {
    this.svg = svg;
    this.levels = mipmaps(this.raster);
    this.raster = null;
    this.syncCanvases();
    let press;
    svg.addEventListener('pointerdown', event => { press = [event.clientX, event.clientY]; });
    svg.addEventListener('pointermove', event => {
      if (press && event.buttons && Math.hypot(event.clientX - press[0], event.clientY - press[1]) > 4) press = null;
    });
    svg.addEventListener('click', event => {
      if (press === null) return;
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(viewport.getScreenCTM().inverse());
      const dot = this.pick(point.x, point.y);
      if (dot) onPick(dot);
    });
    this.observer = new ResizeObserver(() => this.move(this.matrix));
    this.observer.observe(this.container);
  }

  move(matrix) {
    if (!matrix || !this.observer) return;
    this.matrix = matrix;
    const targetWidth = matrix.a * this.extent * devicePixelRatio;
    let high = this.levels[0], low = high;
    if (targetWidth < high.canvas.width) {
      for (let i = 1; i < this.levels.length; i++) {
        if (this.levels[i].canvas.width <= targetWidth) {
          high = this.levels[i - 1];
          low = this.levels[i];
          break;
        }
        high = low = this.levels[i];
      }
    }
    if (high === low) {
      low.canvas.style.opacity = '1';
    } else {
      const highWidth = high.canvas.width, lowWidth = low.canvas.width;
      const blend = Math.max(0, Math.min(1,
        Math.log(highWidth / targetWidth) / Math.log(highWidth / lowWidth)));
      high.canvas.style.opacity = String(1 - blend);
      low.canvas.style.opacity = String(blend);
    }
    for (const level of this.levels) {
      const canvas = level.canvas;
      const isBlended = level === high || level === low;
      const scale = matrix.a * this.extent / canvas.width;
      canvas.style.transform = `matrix(${scale},0,0,${scale},${matrix.e},${matrix.f})`;
      canvas.hidden = !isBlended;
    }
    this.detail.canvas.hidden = true;
    clearTimeout(this.settleTimer);
    if (this.cancelDetail) this.cancelDetail();
    // Refine from the dot data only when the full-resolution overview is magnified.
    const scale = matrix.a * this.extent / this.side;
    if (scale * devicePixelRatio > 1 && !this.cancelFilter) {
      this.settleTimer = setTimeout(() => this.refine(matrix), 150);
    }
  }

  refine(matrix) {
    const { detail, container } = this;
    const dpr = devicePixelRatio;
    const raster = new Raster(Math.round(container.clientWidth * dpr), Math.round(container.clientHeight * dpr));
    let cancel;
    cancel = paintInSlices(raster, this.points.length,
      (start, end) => this.paint(raster, matrix.a * dpr, matrix.e * dpr, matrix.f * dpr, start, end), () => {
      if (this.cancelDetail === cancel) this.cancelDetail = null;
      detail.canvas.width = raster.width;
      detail.canvas.height = raster.height;
      showRaster(detail, raster);
      raster.free();
      detail.canvas.hidden = false;
      for (const level of this.levels) level.canvas.hidden = true;
    }, () => {
      if (this.cancelDetail === cancel) this.cancelDetail = null;
      this.applyPendingLayout();
    });
    this.cancelDetail = cancel;
  }

  setVisible(className, visible) {
    const previous = this.hidden;
    const mask = HIDE[className];
    if (mask === undefined) throw new Error(`Unknown point layer: ${className}`);
    if (visible) this.hidden &= ~mask;
    else this.hidden |= mask;
    if (previous !== this.hidden) this.redraw();
  }

  // Change some of the style properties given to the constructor.
  setStyle(changes) {
    const style = { ...this.style, ...changes };
    const { palette } = this.style;
    const samePalette = style.palette.length === palette.length && style.palette.every((rgba, i) => rgba === palette[i]);
    if (samePalette && ['shape', 'size', 'fills'].every(key => style[key] === this.style[key])) return;
    this.style = style;
    // A dragged color picker or size slider changes the style faster than a large spiral
    // repaints. Finish the repaint in progress, then paint the latest style, so the spiral keeps
    // up while dragging.
    if (this.cancelFilter && this.restyling) this.stale = true;
    else this.redraw(true);
  }

  relayout(n, layout, parameter, onApplied) {
    this.pendingLayout = { n, layout, parameter, onApplied };
    clearTimeout(this.settleTimer);
    if (this.cancelFilter) return;
    if (this.cancelDetail) {
      this.cancelDetail();
      return;
    }
    this.applyPendingLayout();
  }

  applyPendingLayout() {
    if (!this.pendingLayout || !this.points || this.cancelFilter || this.cancelDetail) return;
    const { n, layout, parameter, onApplied } = this.pendingLayout;
    this.pendingLayout = null;
    this.radius = this.points.relayout(n, layout, parameter);
    if (onApplied) onApplied(this.radius);
    this.redraw();
  }

  // Keep showing the current canvases until the replacement is fully painted.
  redraw(restyling = false) {
    if (!this.points || !this.points.length) return;
    if (this.cancelFilter) this.cancelFilter();
    this.restyling = restyling;
    this.stale = false;
    const raster = new Raster(this.side, this.side);
    const scale = this.side / this.extent;
    const { style } = this;
    let cancel;
    cancel = paintInSlices(raster, this.points.length,
      (start, end) => this.paint(raster, scale, 0, 0, start, end, style), () => {
      if (this.cancelFilter === cancel) this.cancelFilter = null;
      if (this.pendingLayout) {
        this.restyling = false;
        this.stale = false;
        raster.free();
        this.applyPendingLayout();
        return;
      }
      this.levels = mipmaps(raster);
      this.syncCanvases();
      this.move(this.matrix);
      if (this.stale) this.redraw(true);
    }, () => {
      if (this.cancelFilter === cancel) {
        this.cancelFilter = null;
        this.applyPendingLayout();
      }
    });
    this.cancelFilter = cancel;
    this.move(this.matrix);
  }

  pick(x, y) {
    if (!this.points) return null;
    const { buffer } = wasm_memory();
    const words = new Uint32Array(buffer, this.points.pointer(), this.points.length * WORDS);
    const coordinates = new Float32Array(buffer, words.byteOffset, words.length);
    const r = this.radius * this.style.size;
    const inside = {
      [Shape.Dot]: (dx, dy) => dx * dx + dy * dy <= r * r,
      [Shape.Square]: (dx, dy) => Math.abs(dx) <= r && Math.abs(dy) <= r,
      // Pointy-top: r is the distance from the center to every side.
      [Shape.Hexagon]: (dx, dy) => Math.abs(dx) <= r && Math.abs(dx) / 2 + Math.abs(dy) * Math.sqrt(3) / 2 <= r,
    }[this.style.shape];
    // Test only on click, in reverse drawing order so the top visible dot wins.
    for (let i = words.length - WORDS; i >= 0; i -= WORDS) {
      if (!inside(x - coordinates[i], y - coordinates[i + 1])) continue;
      const metadata = words[i + 3], flags = metadata & 255, divisors = metadata >>> 8;
      if (isHidden(metadata, this.hidden)) continue;
      return {
        number: words[i + 2], divisors, is_prime: divisors === 1,
        is_mersenne: !!(flags & FLAGS.mersenne), is_twin: !!(flags & FLAGS.twin),
        is_germain: !!(flags & FLAGS.germain), is_safe: !!(flags & FLAGS.safe),
        is_cousin: !!(flags & FLAGS.cousin), is_balanced: !!(flags & FLAGS.balanced),
        is_six_apart: !!(flags & FLAGS['six-apart']), is_emirp: !!(flags & FLAGS.emirp),
      };
    }
    return null;
  }

  destroy() {
    this.pendingLayout = null;
    if (this.raster) this.raster.free();
    this.raster = null;
    if (this.points) this.points.free();
    this.points = null;
    if (this.observer) this.observer.disconnect();
    this.observer = null;
    clearTimeout(this.settleTimer);
    if (this.cancelDetail) this.cancelDetail();
    if (this.cancelFilter) this.cancelFilter();
    this.levels = [];
  }
}
