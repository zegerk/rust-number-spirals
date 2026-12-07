import * as wasm from 'wasm-rust-number-spirals';
import { isHidden } from './point-layer.js';
import { nextTask } from './tasks.js';

const MM = 72 / 25.4;
const TITLE = 'Prime Number Spiral';
const SITE = 'number-spirals.zeger.app';
// The PDF holds the spiral as one image: 300 dpi, or less where that would exceed MAX_PIXELS.
const DPI = 300;
const MAX_PIXELS = 64e6;
// Image rows drawn at a time, a multiple of the raster's 64-pixel tiles.
const BAND = 256;
// Dots per Raster.draw or svg_shapes call between checks for a pause.
const SLICE = 65536;
// Average SVG bytes per shape, for the size estimate.
const SHAPE_BYTES = { [wasm.Shape.Dot]: 56, [wasm.Shape.Square]: 61, [wasm.Shape.Hexagon]: 96 };
// The page colors of the dark and light themes.
const THEMES = {
  dark: { background: [15, 17, 21], text: [230, 232, 236], muted: [143, 151, 164] },
  light: { background: [255, 255, 255], text: [17, 24, 39], muted: [95, 102, 115] },
};
const DEFAULTS = { paper: 'a4-portrait', content: 'poster', area: 'whole', format: 'pdf' };
const PREVIEW = { width: 200, height: 260 };

/**
 * Paper sizes, in points
 */
const ISO = [['A4', 210, 297], ['A3', 297, 420], ['A2', 420, 594], ['A1', 594, 841], ['A0', 841, 1189]];
const US = [['Letter', 8.5, 11], ['Tabloid', 11, 17], ['Arch D', 24, 36], ['Arch E', 36, 48]];

function paper(id, label, width, height, unit) {
  const scale = unit === 'in' ? 72 : MM;
  return { id, label, width: width * scale, height: height * scale, svgWidth: `${width}${unit}`, svgHeight: `${height}${unit}` };
}

function oriented(sizes, unit, landscape) {
  return sizes.map(([name, short, long]) => {
    const [width, height] = landscape ? [long, short] : [short, long];
    const id = `${name.toLowerCase().replace(' ', '-')}-${landscape ? 'landscape' : 'portrait'}`;
    return paper(id, `${name} · ${width} × ${height} ${unit}`, width, height, unit);
  });
}

const PAPER_GROUPS = [
  { label: 'ISO, portrait', papers: oriented(ISO, 'mm', false) },
  { label: 'ISO, landscape', papers: oriented(ISO, 'mm', true) },
  { label: 'US, portrait', papers: oriented(US, 'in', false) },
  { label: 'US, landscape', papers: oriented(US, 'in', true) },
  { label: 'Square', papers: [30, 50].map(side => paper(`square-${side}`, `Square · ${side} × ${side} cm`, 10 * side, 10 * side, 'mm')) },
];
const PAPERS = new Map(PAPER_GROUPS.flatMap(group => group.papers).map(paper => [paper.id, paper]));

/**
 * Text in the standard PDF fonts Helvetica and Helvetica-Bold, which need no embedding
 */
// Advance widths in 1/1000 em of WinAnsi codes 32 to 126.
const WIDTHS = {
  regular: [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
    556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556,
    556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
  ],
  bold: [
    278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
    556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611,
    611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
  ],
};
// Characters beyond ASCII: WinAnsi code and width, the same in both fonts.
const EXTRA = { '·': [0xb7, 278], '–': [0x96, 556], '×': [0xd7, 584] };

function winAnsi(text) {
  return Array.from(text, char => {
    const code = char.charCodeAt(0);
    return code >= 32 && code <= 126 ? code : EXTRA[char]?.[0] ?? 63;
  });
}

function textWidth(text, size, bold) {
  const widths = bold ? WIDTHS.bold : WIDTHS.regular;
  let width = 0;
  for (const char of text) {
    const code = char.charCodeAt(0);
    width += code >= 32 && code <= 126 ? widths[code - 32] : EXTRA[char]?.[1] ?? widths[63 - 32];
  }
  return width * size / 1000;
}

/**
 * Page layout
 */
// Numbers for PDF and SVG: at most three decimals, never an exponent.
function num(value) {
  return String(Math.round(value * 1000) / 1000 || 0);
}

function css([r, g, b]) {
  return '#' + [r, g, b].map(channel => channel.toString(16).padStart(2, '0')).join('');
}

// Palette colors are little-endian RGBA; the legend shows translucent ones over the page.
function over(rgba, background) {
  const alpha = (rgba >>> 24) / 255;
  return [0, 8, 16].map((shift, i) => Math.round(((rgba >>> shift) & 255) * alpha + background[i] * (1 - alpha)));
}

function legendEntries(scene, palette, theme, size) {
  return scene.legend.map(({ label, range, keys }) => {
    const colors = keys.map(key => over(palette[key], theme.background));
    const text = range && new Set(colors.map(css)).size > 1 ? `${label} (${range})` : label;
    const swatch = (colors.length > 1 ? 3.2 : 2.2) * size;
    return { text, colors, swatch, width: swatch + 0.6 * size + textWidth(text, size, false) };
  });
}

// Fill rows up to `width`, as centered lines of text would.
function wrap(entries, width, gap) {
  const rows = [];
  for (const entry of entries) {
    const row = rows.at(-1);
    if (row && row.width + gap + entry.width <= width) {
      row.entries.push(entry);
      row.width += gap + entry.width;
    } else {
      rows.push({ entries: [entry], width: entry.width });
    }
  }
  return rows;
}

// The page in points from its top left corner: its text, legend swatches and where the spiral
// goes. Sizes follow the shorter side of the paper, so every paper looks alike.
function layoutPage(paper, options, scene, palette) {
  const { width, height } = paper;
  const theme = THEMES[options.background];
  const unit = Math.min(width, height);
  const margin = 0.06 * unit;
  const gap = 0.03 * unit;
  const page = { paper, width, height, theme, texts: [], swatches: [], spiral: null };
  const area = { left: margin, top: margin, right: width - margin, bottom: height - margin };
  if (options.content === 'poster') {
    const title = 0.05 * unit, subtitle = 0.02 * unit, legend = 0.016 * unit, footer = 0.013 * unit;
    const middle = width / 2;
    // Helvetica capitals are 0.72 em tall, and descenders reach 0.21 em below the baseline.
    let baseline = margin + 0.72 * title;
    page.texts.push({ text: TITLE, x: middle, y: baseline, size: title, bold: true, color: theme.text, anchor: 'middle' });
    baseline += 0.45 * title + subtitle;
    const detail = options.area === 'view' ? ' · detail' : '';
    page.texts.push({
      text: `${scene.layoutName} · numbers up to ${scene.n.toLocaleString('en-US')}${detail}`,
      x: middle, y: baseline, size: subtitle, color: theme.muted, anchor: 'middle',
    });
    area.top = baseline + 0.21 * subtitle + gap;

    const bottom = height - margin;
    page.texts.push({ text: SITE, x: middle, y: bottom, size: footer, color: theme.muted, anchor: 'middle' });
    const rows = wrap(legendEntries(scene, palette, theme, legend), width - 2 * margin, 1.8 * legend);
    baseline = bottom - 0.72 * footer - 1.6 * legend - 2 * legend * (rows.length - 1);
    area.bottom = (rows.length ? baseline - 0.72 * legend : bottom - 0.72 * footer) - gap;
    for (const row of rows) {
      let x = (width - row.width) / 2;
      for (const entry of row.entries) {
        page.swatches.push({ x, y: baseline - 0.73 * legend, width: entry.swatch, height: 0.8 * legend, colors: entry.colors });
        page.texts.push({ text: entry.text, x: x + entry.swatch + 0.6 * legend, y: baseline, size: legend, color: theme.text });
        x += entry.width + 1.8 * legend;
      }
      baseline += 2 * legend;
    }
  }

  // Fit the whole spiral, or the current view, into the area.
  const bounds = scene.bounds;
  const source = options.area === 'view' && scene.view ? scene.view : bounds;
  const [areaWidth, areaHeight] = [area.right - area.left, area.bottom - area.top];
  if (!bounds || areaWidth <= 0 || areaHeight <= 0) return page;
  const scale = Math.min(areaWidth / (source[2] - source[0]), areaHeight / (source[3] - source[1]));
  const offsetX = (area.left + area.right - scale * (source[0] + source[2])) / 2;
  const offsetY = (area.top + area.bottom - scale * (source[1] + source[3])) / 2;
  // The page has the image's background, so the image only has to cover the spiral.
  const image = {
    left: Math.max(area.left, scale * bounds[0] + offsetX - 1),
    top: Math.max(area.top, scale * bounds[1] + offsetY - 1),
    right: Math.min(area.right, scale * bounds[2] + offsetX + 1),
    bottom: Math.min(area.bottom, scale * bounds[3] + offsetY + 1),
  };
  if (image.right > image.left && image.bottom > image.top) {
    page.spiral = { scale, offsetX, offsetY, radius: scene.radius * scene.size * scale, image };
  }
  return page;
}

/**
 * PDF: the spiral as an image, with the text and legend as vectors
 */
function imageSize({ left, top, right, bottom }) {
  const [width, height] = [right - left, bottom - top];
  const dpi = Math.min(DPI, 72 * Math.sqrt(MAX_PIXELS / (width * height)));
  const columns = Math.max(1, Math.round(width * dpi / 72));
  const pixelsPerPoint = columns / width;
  return { columns, rows: Math.max(1, Math.round(height * pixelsPerPoint)), pixelsPerPoint };
}

function pdfColor([r, g, b]) {
  return `${num(r / 255)} ${num(g / 255)} ${num(b / 255)}`;
}

function pdfString(text) {
  return '(' + winAnsi(text).map(code => {
    if (code === 40 || code === 41 || code === 92) return '\\' + String.fromCharCode(code);
    return code > 126 ? '\\' + code.toString(8) : String.fromCharCode(code);
  }).join('') + ')';
}

// A rectangle with half-circle ends, in PDF coordinates from a top-left `y`.
function pdfPill(x, y, width, height, pageHeight) {
  const r = height / 2, k = 0.5523 * r;
  const point = (px, py) => `${num(px)} ${num(pageHeight - py)}`;
  return [
    `${point(x + r, y)} m ${point(x + width - r, y)} l`,
    `${point(x + width - r + k, y)} ${point(x + width, y + r - k)} ${point(x + width, y + r)} c`,
    `${point(x + width, y + r + k)} ${point(x + width - r + k, y + height)} ${point(x + width - r, y + height)} c`,
    `${point(x + r, y + height)} l`,
    `${point(x + r - k, y + height)} ${point(x, y + r + k)} ${point(x, y + r)} c`,
    `${point(x, y + r - k)} ${point(x + r - k, y)} ${point(x + r, y)} c h`,
  ].join(' ');
}

// Draw the image in bands and deflate it as it goes, so memory stays small at any size.
async function pdfImage(page, scene, palette, job) {
  const { image, scale, offsetX, offsetY, radius } = page.spiral;
  const { columns, rows, pixelsPerPoint } = imageSize(image);
  const [r, g, b] = page.theme.background;
  const stream = new CompressionStream('deflate');
  const writer = stream.writable.getWriter();
  const compressed = new Response(stream.readable).blob();
  compressed.catch(() => {});
  const raster = new wasm.Raster(columns, Math.min(BAND, rows));
  const count = scene.points.length;
  let pause = performance.now() + 30;
  try {
    for (let top = 0; top < rows; top += BAND) {
      raster.clear();
      for (let start = 0; start < count; start += SLICE) {
        raster.draw(scene.points, start, start + SLICE, scale * pixelsPerPoint, (offsetX - image.left) * pixelsPerPoint,
          (offsetY - image.top) * pixelsPerPoint - top, radius * pixelsPerPoint, scene.shape, scene.fills, scene.hidden,
          palette);
        if (performance.now() > pause) {
          await nextTask();
          job.check();
          pause = performance.now() + 30;
        }
      }
      const band = Math.min(BAND, rows - top);
      const pointer = raster.png_rows(band, r | g << 8 | b << 16);
      // A copy: the next band reuses this memory.
      const bytes = new Uint8Array(wasm.wasm_memory().buffer, pointer, band * (3 * columns + 1)).slice();
      await writer.ready;
      job.check();
      writer.write(bytes).catch(() => {});
      job.progress((top + band) / rows);
    }
    await writer.close();
  } catch (error) {
    writer.abort(error).catch(() => {});
    throw error;
  } finally {
    raster.free();
  }
  return { data: await compressed, columns, rows, height: rows / pixelsPerPoint };
}

// Objects are numbered from 1 in order; a stream object gives its dictionary entries and data.
function pdfFile(objects) {
  const encoder = new TextEncoder();
  const parts = [];
  let length = 0;
  const add = part => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part;
    parts.push(bytes);
    length += bytes instanceof Blob ? bytes.size : bytes.length;
  };
  add('%PDF-1.4\n');
  // Bytes above 127 mark the file as binary for transfer tools.
  add(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  const offsets = objects.map((object, i) => {
    const offset = length;
    if (typeof object === 'string') {
      add(`${i + 1} 0 obj\n${object}\nendobj\n`);
    } else {
      const data = typeof object.data === 'string' ? encoder.encode(object.data) : object.data;
      const size = data instanceof Blob ? data.size : data.length;
      add(`${i + 1} 0 obj\n<< ${object.dictionary} /Length ${size} >>\nstream\n`);
      add(data);
      add('\nendstream\nendobj\n');
    }
    return offset;
  });
  const xref = length;
  add(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
    + offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join(''));
  add(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

async function renderPdf(page, scene, palette, job) {
  const { width, height, theme } = page;
  const content = [`${pdfColor(theme.background)} rg 0 0 ${num(width)} ${num(height)} re f`];
  const image = page.spiral && await pdfImage(page, scene, palette, job);
  if (image) {
    const { left, top, right } = page.spiral.image;
    content.push(`q ${num(right - left)} 0 0 ${num(image.height)} ${num(left)} ${num(height - top - image.height)} cm /Im1 Do Q`);
  }
  for (const { x, y, width: w, height: h, colors } of page.swatches) {
    content.push(`q ${pdfPill(x, y, w, h, height)} W n`);
    // Each stripe reaches the end, so the next one overlaps it instead of leaving a seam.
    colors.forEach((color, i) => {
      const start = x + i * w / colors.length;
      content.push(`${pdfColor(color)} rg ${num(start)} ${num(height - y - h)} ${num(x + w - start)} ${num(h)} re f`);
    });
    content.push('Q');
  }
  for (const text of page.texts) {
    const x = text.anchor === 'middle' ? text.x - textWidth(text.text, text.size, text.bold) / 2 : text.x;
    content.push(`BT /F${text.bold ? 2 : 1} ${num(text.size)} Tf ${pdfColor(text.color)} rg `
      + `${num(x)} ${num(height - text.y)} Td ${pdfString(text.text)} Tj ET`);
  }
  const font = name => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;
  return pdfFile([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(width)} ${num(height)}] /Contents 4 0 R `
      + `/Resources << /Font << /F1 5 0 R /F2 6 0 R >>${image ? ' /XObject << /Im1 8 0 R >>' : ''} >> >>`,
    { dictionary: '', data: content.join('\n') + '\n' },
    font('Helvetica'),
    font('Helvetica-Bold'),
    `<< /Title ${pdfString(TITLE)} /Creator ${pdfString(SITE)} >>`,
    ...image ? [{
      dictionary: `/Type /XObject /Subtype /Image /Width ${image.columns} /Height ${image.rows} /ColorSpace /DeviceRGB `
        + `/BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 `
        + `/Columns ${image.columns} >>`,
      data: image.data,
    }] : [],
  ]);
}

/**
 * SVG: one vector shape per number
 */
function escapeXml(text) {
  return text.replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
}

// `spiral` holds the parts drawn inside the image area.
function svgParts(page, spiral, style = '', crisp = false) {
  const { width, height, paper, theme } = page;
  const parts = [
    '<?xml version="1.0" encoding="UTF-8"?>\n',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${paper.svgWidth}" height="${paper.svgHeight}" `
      + `viewBox="0 0 ${num(width)} ${num(height)}">\n`,
    `<title>${escapeXml(TITLE)}</title>\n`,
  ];
  if (style) parts.push(`<style>\n${style}</style>\n`);
  parts.push(`<rect width="${num(width)}" height="${num(height)}" fill="${css(theme.background)}"/>\n`);
  if (page.spiral && spiral.length) {
    const { left, top, right, bottom } = page.spiral.image;
    parts.push(
      `<clipPath id="spiral"><rect x="${num(left)}" y="${num(top)}" width="${num(right - left)}" height="${num(bottom - top)}"/></clipPath>\n`,
      // Shapes that tile the plane would otherwise show faint antialiased seams on screen.
      `<g clip-path="url(#spiral)"${crisp ? ' shape-rendering="crispEdges"' : ''}>\n`,
      ...spiral,
      '</g>\n',
    );
  }
  if (page.texts.length) {
    parts.push('<g font-family="Helvetica, Arial, sans-serif">\n');
    page.swatches.forEach(({ x, y, width: w, height: h, colors }, i) => {
      let fill = css(colors[0]);
      if (colors.length > 1) {
        const stops = colors.flatMap((color, j) => [j, j + 1].map(edge =>
          `<stop offset="${num(edge / colors.length)}" stop-color="${css(color)}"/>`)).join('');
        parts.push(`<linearGradient id="swatch-${i}">${stops}</linearGradient>\n`);
        fill = `url(#swatch-${i})`;
      }
      parts.push(`<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" rx="${num(h / 2)}" fill="${fill}"/>\n`);
    });
    for (const text of page.texts) {
      parts.push(`<text x="${num(text.x)}" y="${num(text.y)}" font-size="${num(text.size)}"`
        + `${text.bold ? ' font-weight="bold"' : ''}${text.anchor === 'middle' ? ' text-anchor="middle"' : ''} `
        + `fill="${css(text.color)}">${escapeXml(text.text)}</text>\n`);
    }
    parts.push('</g>\n');
  }
  parts.push('</svg>\n');
  return parts;
}

async function renderSvg(page, scene, palette, job) {
  const shapes = [];
  const used = new Uint8Array(palette.length);
  if (page.spiral) {
    const { image, scale, offsetX, offsetY, radius } = page.spiral;
    const clip = new Float64Array([image.left, image.top, image.right, image.bottom]);
    const count = scene.points.length;
    for (let start = 0; start < count; start += SLICE) {
      shapes.push(wasm.svg_shapes(scene.points, start, start + SLICE, scale, offsetX, offsetY, radius, scene.shape,
        scene.hidden, clip, used));
      job.progress(Math.min(1, (start + SLICE) / count));
      await nextTask();
      job.check();
    }
  }
  const style = [...used.keys()].filter(key => used[key]).map(key => {
    const alpha = palette[key] >>> 24;
    const opacity = alpha < 255 ? `;fill-opacity:${num(alpha / 255)}` : '';
    return `.k${key}{fill:${css([0, 8, 16].map(shift => (palette[key] >>> shift) & 255))}${opacity}}\n`;
  }).join('');
  return new Blob(svgParts(page, shapes, style, scene.fills && scene.size === 1), { type: 'image/svg+xml' });
}

/**
 * Preview: the page as SVG with a small image of the spiral
 */
const previewCanvas = document.createElement('canvas');

function previewUrl(page, scene, palette) {
  const scale = Math.min(PREVIEW.width / page.width, PREVIEW.height / page.height) * devicePixelRatio;
  const spiral = [];
  if (page.spiral) {
    const { image, offsetX, offsetY } = page.spiral;
    const columns = Math.max(1, Math.ceil((image.right - image.left) * scale));
    const rows = Math.max(1, Math.ceil((image.bottom - image.top) * scale));
    const raster = new wasm.Raster(columns, rows);
    try {
      raster.draw(scene.points, 0, scene.points.length, page.spiral.scale * scale, (offsetX - image.left) * scale,
        (offsetY - image.top) * scale, page.spiral.radius * scale, scene.shape, scene.fills, scene.hidden, palette);
      const pointer = raster.image();
      previewCanvas.width = columns;
      previewCanvas.height = rows;
      const pixels = new Uint8ClampedArray(wasm.wasm_memory().buffer, pointer, columns * rows * 4);
      previewCanvas.getContext('2d').putImageData(new ImageData(pixels, columns, rows), 0, 0);
    } finally {
      raster.free();
    }
    spiral.push(`<image href="${previewCanvas.toDataURL()}" x="${num(image.left)}" y="${num(image.top)}" `
      + `width="${num(columns / scale)}" height="${num(rows / scale)}" preserveAspectRatio="none"/>\n`);
  }
  return URL.createObjectURL(new Blob(svgParts(page, spiral), { type: 'image/svg+xml' }));
}

function visibleCount(scene) {
  const words = new Uint32Array(wasm.wasm_memory().buffer, scene.points.pointer(), scene.points.length * 4);
  let count = 0;
  for (let i = 3; i < words.length; i += 4) {
    if (!isHidden(words[i], scene.hidden)) count++;
  }
  return count;
}

function megabytes(bytes) {
  return `${(bytes / 1e6).toLocaleString('en-US', { maximumFractionDigits: bytes < 1e7 ? 1 : 0 })} MB`;
}

/**
 * The export dialog
 */
class Cancelled extends Error {}

// `getScene` returns what is on display, or null: see exportScene in index.js.
export function initExport(button, getScene) {
  const dialog = document.getElementById('export-dialog');
  const form = document.getElementById('export-form');
  const fields = document.getElementById('export-fields');
  const paperSelect = document.getElementById('export-paper');
  const preview = document.getElementById('export-preview');
  const hint = document.getElementById('export-hint');
  const status = document.getElementById('export-status');
  const label = document.getElementById('export-label');
  const progress = document.getElementById('export-progress');
  const download = document.getElementById('export-download');
  const cancel = document.getElementById('export-cancel');
  const canDeflate = typeof CompressionStream === 'function';
  let scene = null;
  let job = null;
  let previewSource = '';

  for (const group of PAPER_GROUPS) {
    const optgroup = paperSelect.appendChild(document.createElement('optgroup'));
    optgroup.label = group.label;
    for (const { id, label } of group.papers) optgroup.append(new Option(label, id));
  }
  if (!canDeflate) form.elements.format[0].disabled = true;

  const options = () => ({
    paper: paperSelect.value,
    ...Object.fromEntries(['content', 'background', 'area', 'format'].map(name => [name, form.elements[name].value])),
  });

  function restore() {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem('export')) ?? {};
    } catch (error) {
      // Start from the defaults.
    }
    const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    const chosen = { ...DEFAULTS, background: theme, ...saved };
    paperSelect.value = PAPERS.has(chosen.paper) ? chosen.paper : DEFAULTS.paper;
    for (const name of ['content', 'background', 'area', 'format']) {
      const radios = [...form.elements[name]];
      const radio = radios.find(radio => radio.value === chosen[name] && !radio.disabled)
        ?? radios.find(radio => !radio.disabled);
      radio.checked = true;
    }
  }

  function page(chosen = options()) {
    const palette = scene.palette(chosen.background === 'dark');
    return { palette, page: layoutPage(PAPERS.get(chosen.paper), chosen, scene, palette) };
  }

  function refresh() {
    const chosen = options();
    try {
      localStorage.setItem('export', JSON.stringify(chosen));
    } catch (error) {
      // The choices still apply until the page closes.
    }
    const { palette, page: layout } = page(chosen);
    URL.revokeObjectURL(previewSource);
    previewSource = previewUrl(layout, scene, palette);
    preview.src = previewSource;
    const fit = Math.min(PREVIEW.width / layout.width, PREVIEW.height / layout.height);
    preview.width = Math.round(layout.width * fit);
    preview.height = Math.round(layout.height * fit);
    if (!layout.spiral) {
      hint.textContent = 'Nothing of the spiral falls on this page.';
    } else if (chosen.format === 'pdf') {
      const { columns, rows, pixelsPerPoint } = imageSize(layout.spiral.image);
      hint.textContent = `The spiral as a ${Math.round(72 * pixelsPerPoint)} dpi image of `
        + `${columns.toLocaleString('en-US')} × ${rows.toLocaleString('en-US')} pixels, with sharp text. `
        + 'Opens in any PDF viewer or print shop.';
    } else {
      const count = visibleCount(scene);
      hint.textContent = `${chosen.area === 'view' ? 'Up to ' : ''}${count.toLocaleString('en-US')} vector shapes, `
        + `about ${megabytes(count * SHAPE_BYTES[scene.shape])}. Sharp at any size, `
        + 'though large files open slowly in editors.';
    }
    if (!canDeflate) hint.textContent += ' PDF export needs a newer browser.';
    status.hidden = true;
  }

  function releaseScene() {
    if (job || dialog.open || !scene) return;
    scene.release();
    scene = null;
  }

  button.addEventListener('click', () => {
    if (job) return;
    scene = getScene();
    if (!scene) return;
    restore();
    dialog.showModal();
    refresh();
  });
  fields.addEventListener('change', refresh);
  // Some embedded browsers, such as Electron's, do not close a modal dialog on Escape.
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented) dialog.close();
  });
  document.getElementById('export-close').addEventListener('click', () => dialog.close());
  cancel.addEventListener('click', () => {
    if (job) job.cancelled = true;
    else dialog.close();
  });
  dialog.addEventListener('close', () => {
    if (job) job.cancelled = true;
    URL.revokeObjectURL(previewSource);
    previewSource = '';
    preview.removeAttribute('src');
    releaseScene();
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (job || !scene) return;
    const chosen = options();
    const { palette, page: layout } = page(chosen);
    const parameter = scene.parameterSlug ? `-${scene.parameterSlug}` : '';
    const name = `prime-spiral-${scene.layoutId.toLowerCase()}${parameter}-${scene.n}-${chosen.paper}`
      + `${chosen.area === 'view' ? '-detail' : ''}.${chosen.format}`;
    job = {
      cancelled: false,
      check() {
        if (this.cancelled) throw new Cancelled();
      },
      progress(fraction) {
        progress.value = fraction;
        label.textContent = `${chosen.format === 'pdf' ? 'Drawing' : 'Writing'} ${name}: ${Math.floor(100 * fraction)}%`;
      },
    };
    fields.disabled = true;
    download.disabled = true;
    cancel.textContent = 'Cancel';
    status.hidden = false;
    progress.hidden = false;
    job.progress(0);
    try {
      const render = chosen.format === 'pdf' ? renderPdf : renderSvg;
      const file = await render(layout, scene, palette, job);
      job.check();
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      label.textContent = `Saved ${name}, ${megabytes(file.size)}.`;
    } catch (error) {
      if (error instanceof Cancelled) {
        label.textContent = 'Export cancelled.';
      } else {
        console.error('Export failed:', error);
        label.textContent = 'Could not export the spiral. Try a smaller paper size.';
      }
    } finally {
      job = null;
      progress.hidden = true;
      fields.disabled = false;
      download.disabled = false;
      cancel.textContent = 'Close';
      releaseScene();
    }
  });
}
