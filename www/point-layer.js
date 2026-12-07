import { Points, Raster, wasm_memory } from 'wasm-rust-number-spirals';
import { nextTask } from './tasks.js';

// Four 32-bit words per dot, as appended by Spiral.next_points.
const WORDS = 4;
const SLICE = 2048;
const FLAGS = { mersenne: 1, twin: 2, germain: 4, safe: 8, cousin: 16, balanced: 32 };
const HIDE = { ...FLAGS, 'other-prime': 1 << 6, composite: 1 << 7 };
const COMPOSITE = 64;
const PRIME_TYPES = 63;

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

function paintInSlices(raster, count, paint, done) {
  let cancelled = false;
  (async () => {
    let start = 0;
    do {
      await nextTask();
      if (cancelled) {
        raster.free();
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
  return () => { cancelled = true; };
}

export class PointLayer {
  constructor(count, radius, extent, container, scheme, dark) {
    this.points = new Points(count);
    this.radius = radius;
    this.extent = extent;
    this.container = container;
    this.hidden = 0;
    this.scheme = scheme;
    this.dark = dark;
    this.side = Math.max(1, Math.min(3072, Math.ceil(2 * devicePixelRatio *
      Math.min(container.clientWidth, container.clientHeight))));
    this.raster = new Raster(this.side, this.side);
    this.levels = [];
    this.detail = surface(1, 1);
    this.detail.canvas.className = 'point-detail';
    this.detail.canvas.style.opacity = '1';
    this.detail.canvas.hidden = true;
  }

  syncCanvases() {
    this.container.replaceChildren(...this.levels.map(level => level.canvas), this.detail.canvas, this.svg);
  }

  append(spiral) {
    const start = this.points.length;
    spiral.next_points(this.points, SLICE);
    this.paint(this.raster, this.side / this.extent, 0, 0, start, this.points.length);
  }

  // Pixel position = scale * spiral position + offset.
  paint(raster, scale, offsetX, offsetY, start, end) {
    raster.draw(this.points, start, end, scale, offsetX, offsetY, this.radius * scale, this.hidden, this.scheme, this.dark);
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
    this.cancelDetail = paintInSlices(raster, this.points.length,
      (start, end) => this.paint(raster, matrix.a * dpr, matrix.e * dpr, matrix.f * dpr, start, end), () => {
      this.cancelDetail = null;
      detail.canvas.width = raster.width;
      detail.canvas.height = raster.height;
      showRaster(detail, raster);
      raster.free();
      detail.canvas.hidden = false;
      for (const level of this.levels) level.canvas.hidden = true;
    });
  }

  setVisible(className, visible) {
    const previous = this.hidden;
    const mask = HIDE[className];
    if (mask === undefined) throw new Error(`Unknown point layer: ${className}`);
    if (visible) this.hidden &= ~mask;
    else this.hidden |= mask;
    if (previous !== this.hidden) this.redraw();
  }

  setColors(scheme, dark) {
    if (scheme === this.scheme && dark === this.dark) return;
    this.scheme = scheme;
    this.dark = dark;
    this.redraw();
  }

  // Keep showing the current canvases until the replacement is fully painted.
  redraw() {
    if (!this.points || !this.points.length) return;
    if (this.cancelFilter) this.cancelFilter();
    const raster = new Raster(this.side, this.side);
    const scale = this.side / this.extent;
    this.cancelFilter = paintInSlices(raster, this.points.length, (start, end) => this.paint(raster, scale, 0, 0, start, end), () => {
      this.cancelFilter = null;
      this.levels = mipmaps(raster);
      this.syncCanvases();
      this.move(this.matrix);
    });
    this.move(this.matrix);
  }

  pick(x, y) {
    if (!this.points) return null;
    const { buffer } = wasm_memory();
    const words = new Uint32Array(buffer, this.points.pointer(), this.points.length * WORDS);
    const coordinates = new Float32Array(buffer, words.byteOffset, words.length);
    // Test only on click, in reverse drawing order so the top visible dot wins.
    for (let i = words.length - WORDS; i >= 0; i -= WORDS) {
      const dx = x - coordinates[i], dy = y - coordinates[i + 1];
      if (dx * dx + dy * dy > this.radius * this.radius) continue;
      const metadata = words[i + 3], style = metadata & 255;
      const hidden = style === COMPOSITE
        ? this.hidden & HIDE.composite
        : style === 0
          ? this.hidden & HIDE['other-prime']
          : (style & ~this.hidden & PRIME_TYPES) === 0;
      if (hidden) continue;
      return {
        number: words[i + 2], divisors: metadata >> 8, is_prime: style !== COMPOSITE,
        is_mersenne: !!(style & FLAGS.mersenne), is_twin: !!(style & FLAGS.twin),
        is_germain: !!(style & FLAGS.germain), is_safe: !!(style & FLAGS.safe),
        is_cousin: !!(style & FLAGS.cousin), is_balanced: !!(style & FLAGS.balanced),
      };
    }
    return null;
  }

  destroy() {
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
