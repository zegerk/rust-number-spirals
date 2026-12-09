import { wasm_memory } from 'wasm-rust-number-spirals';
import { HIDE, isHidden } from './point-layer.js';

const WORDS = 4;
const SEGMENT_WORDS = 7;
const EXTENT = 4096;
const STROKE = '#aeb7c5';
const CATEGORIES = [
  { gap: 1, label: '1', color: '#f5bd4f' },
  { gap: 2, label: '2', color: '#4da3ff' },
  { gap: 4, label: '4', color: '#f078a5' },
  { gap: 6, label: '6', color: '#43b9a2' },
  { gap: 8, label: '8', color: '#b28cff' },
  { gap: 10, label: '10', color: '#ec8c48' },
  { gap: 12, label: '12+', color: '#a3c94f' },
];

function categoryFor(gap) {
  return gap >= 12 ? 12 : gap;
}

export class PrimeGapOverlay {
  constructor(container) {
    this.container = container;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'prime-gap-overlay';
    this.canvas.hidden = true;
    this.context = this.canvas.getContext('2d');
    if (!this.context) throw new Error('Canvas 2D is unavailable');
    this.backgroundCanvas = document.createElement('canvas');
    this.backgroundContext = this.backgroundCanvas.getContext('2d');
    if (!this.backgroundContext) throw new Error('Canvas 2D is unavailable');
    this.backgroundMatrix = null;
    this.source = null;
    this.visible = false;
    this.hidden = 0;
    this.highlights = new Set();
    this.paths = null;
    this.matrix = null;
    this.frame = 0;
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
  }

  setSource(source) {
    this.source = source;
    this.invalidatePaths();
    this.draw();
  }

  setVisible(visible) {
    this.visible = visible;
    this.canvas.hidden = !visible;
    if (visible) {
      if (!this.canvas.isConnected) this.container.append(this.canvas);
      this.resize();
    }
    this.invalidatePaths();
    this.draw();
  }

  setHidden(hidden) {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    this.invalidatePaths();
    this.draw();
  }

  setHighlights(highlights) {
    this.highlights = new Set(highlights);
    this.draw();
  }

  refresh() {
    this.invalidatePaths();
    this.draw();
  }

  invalidatePaths() {
    this.paths = null;
    this.backgroundMatrix = null;
  }

  move(matrix) {
    this.matrix = matrix;
    this.draw();
  }

  resize() {
    const dpr = devicePixelRatio || 1;
    const width = Math.max(1, Math.ceil(this.container.clientWidth * dpr));
    const height = Math.max(1, Math.ceil(this.container.clientHeight * dpr));
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas.width = width;
    this.canvas.height = height;
    this.backgroundCanvas.width = width;
    this.backgroundCanvas.height = height;
    this.invalidatePaths();
    this.draw();
  }

  makePaths() {
    const paths = new Map(CATEGORIES.map(({ gap }) => [gap, new Path2D()]));
    const background = new Path2D();
    const add = (x1, y1, flags1, x2, y2, flags2, gap) => {
      if (this.hidden
          && (isHidden(0x100 | flags1, this.hidden) || isHidden(0x100 | flags2, this.hidden))) return;
      const category = categoryFor(gap);
      if (!paths.has(category)) return;
      background.moveTo(x1, y1);
      background.lineTo(x2, y2);
      const path = paths.get(category);
      path.moveTo(x1, y1);
      path.lineTo(x2, y2);
    };

    if (this.source?.points) {
      const { points } = this.source;
      const buffer = wasm_memory().buffer;
      const words = new Uint32Array(buffer, points.pointer(), points.length * WORDS);
      const coordinates = new Float32Array(buffer, words.byteOffset, words.length);
      let hasPrevious = false, previousX = 0, previousY = 0, previousFlags = 0, previousNumber = 0;
      for (let offset = 0; offset < words.length; offset += WORDS) {
        const metadata = words[offset + 3];
        if (((metadata >>> 8) & 255) !== 1) continue;
        const x = coordinates[offset], y = coordinates[offset + 1];
        const flags = metadata & 255, number = words[offset + 2];
        if (hasPrevious) {
          add(previousX, previousY, previousFlags, x, y, flags, number - previousNumber);
        }
        hasPrevious = true;
        previousX = x;
        previousY = y;
        previousFlags = flags;
        previousNumber = number;
      }
    } else if (this.source?.segments) {
      const segments = this.source.segments;
      for (let offset = 0; offset < segments.length; offset += SEGMENT_WORDS) {
        add(
          segments[offset],
          segments[offset + 1],
          segments[offset + 2],
          segments[offset + 3],
          segments[offset + 4],
          segments[offset + 5],
          segments[offset + 6],
        );
      }
    }

    this.paths = { background, categories: paths };
  }

  draw() {
    if (!this.visible || !this.source || !this.matrix || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (!this.visible || !this.source || !this.matrix) return;
      if (!this.canvas.width || !this.canvas.height) {
        this.resize();
        return;
      }
      if (!this.paths) this.makePaths();

      const { context, canvas, matrix, backgroundCanvas, backgroundContext } = this;
      const dpr = devicePixelRatio || 1;
      const cached = this.backgroundMatrix;
      if (!cached
          || cached.width !== canvas.width
          || cached.height !== canvas.height
          || cached.dpr !== dpr
          || cached.a !== matrix.a
          || cached.b !== matrix.b
          || cached.c !== matrix.c
          || cached.d !== matrix.d
          || cached.e !== matrix.e
          || cached.f !== matrix.f) {
        backgroundContext.setTransform(1, 0, 0, 1, 0, 0);
        backgroundContext.clearRect(0, 0, backgroundCanvas.width, backgroundCanvas.height);
        backgroundContext.setTransform(
          dpr * matrix.a,
          dpr * matrix.b,
          dpr * matrix.c,
          dpr * matrix.d,
          dpr * matrix.e,
          dpr * matrix.f,
        );
        backgroundContext.lineCap = 'round';
        backgroundContext.lineJoin = 'round';
        backgroundContext.lineWidth = 1.15 / Math.max(matrix.a, 0.0001);
        backgroundContext.globalAlpha = 0.18;
        backgroundContext.strokeStyle = STROKE;
        backgroundContext.stroke(this.paths.background);
        backgroundContext.globalAlpha = 1;
        this.backgroundMatrix = { ...matrix, width: canvas.width, height: canvas.height, dpr };
      }

      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.setTransform(
        dpr,
        0,
        0,
        dpr,
        0,
        0,
      );
      context.globalAlpha = 1;
      context.drawImage(backgroundCanvas, 0, 0, canvas.width / dpr, canvas.height / dpr);
      context.setTransform(
        dpr * matrix.a,
        dpr * matrix.b,
        dpr * matrix.c,
        dpr * matrix.d,
        dpr * matrix.e,
        dpr * matrix.f,
      );
      context.lineCap = 'round';
      context.lineJoin = 'round';
      context.lineWidth = 1.15 / Math.max(matrix.a, 0.0001);
      context.globalAlpha = 0.9;
      for (const { gap, color } of CATEGORIES) {
        if (!this.highlights.has(gap)) continue;
        context.strokeStyle = color;
        context.stroke(this.paths.categories.get(gap));
      }
      context.globalAlpha = 1;
    });
  }

  destroy() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.canvas.remove();
    this.source = null;
    this.invalidatePaths();
  }
}

export { CATEGORIES as PRIME_GAP_CATEGORIES };
