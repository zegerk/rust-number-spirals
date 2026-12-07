import * as wasm from "wasm-rust-number-spirals";
import svgPanZoom from "svg-pan-zoom";
import { HIDE, PointLayer } from './point-layer.js';
import { initExport } from './export.js';
import { nextTask } from './tasks.js';

const generateButton = document.getElementById('generate');
const exportButton = document.getElementById('export-open');
const form = document.getElementById('spiral-form');
const presets = [...document.querySelectorAll('[data-n]')];
const input = document.getElementById('n');
const container = document.getElementById('svg-container');
const status = document.getElementById('generation-status');
const label = document.getElementById('generation-label');
const progress = document.getElementById('generation-progress');
const inspector = document.getElementById('inspector');
const themeToggle = document.getElementById('toggle-dark');
const schemeSelect = document.getElementById('color-scheme');
const schemeHint = document.getElementById('scheme-hint');
const layoutSelect = document.getElementById('layout');
const layoutHint = document.getElementById('layout-hint');
const shapeSelect = document.getElementById('shape');
const sizeInput = document.getElementById('size');
const sizeValue = document.getElementById('size-value');
// Colors for the color-<key> classes of SVG shapes.
const dotColors = document.head.appendChild(document.createElement('style'));
const MAX_DOT_DIAMETER = 300;
let panZoom;
let pointLayer;
// The spiral on display, with the shape and size it was drawn with.
let shown;

const toggleConfig = [
  { id: 'toggle-mersenne', className: 'mersenne' },
  { id: 'toggle-twin', className: 'twin' },
  { id: 'toggle-safe', className: 'safe' },
  { id: 'toggle-germain', className: 'germain' },
  { id: 'toggle-cousin', className: 'cousin' },
  { id: 'toggle-balanced', className: 'balanced' },
  { id: 'toggle-six-apart', className: 'six-apart' },
  { id: 'toggle-emirp', className: 'emirp' },
  { id: 'toggle-other-prime', className: 'other-prime' },
  { id: 'toggle-composite', className: 'composite' },
];


// Resume after the browser has had a chance to paint a status message. Throttled frames, as in
// background tabs and some embedded browsers, would not paint it sooner anyway, so wait at most a
// little over one frame.
function afterPaint() {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, 20);
    requestAnimationFrame(() => setTimeout(() => {
      clearTimeout(timer);
      resolve();
    }, 0));
  });
}

function setGenerating(generating) {
  for (const control of [generateButton, layoutSelect, ...presets]) control.disabled = generating;
  exportButton.disabled = generating || !shown;
}

async function generateNumberSpiral() {
  if (!input.reportValidity()) return;
  const n = input.valueAsNumber;
  const layout = wasm.Layout[layoutSelect.value];
  const style = dotStyle(layout);
  setGenerating(true);
  container.setAttribute('aria-busy', 'true');
  status.hidden = false;
  progress.hidden = false;
  progress.removeAttribute('value');
  label.textContent = 'Preparing spiral...';
  let spiral;
  let nextLayer;
  try {
    await afterPaint();
    spiral = new wasm.Spiral(n, layout, style.shape, style.size);
    const total = spiral.remaining;
    progress.max = Math.max(total, 1);
    progress.value = 0;

    const template = document.createElement('template');
    template.innerHTML = wasm.generate_svg(0, layout, style.shape, style.size);
    const svg = template.content.firstElementChild;
    const viewBoxWidth = svg.viewBox.baseVal.width;
    const viewBoxHeight = svg.viewBox.baseVal.height;
    if (n >= 10000) {
      nextLayer = new PointLayer(total, spiral.radius, viewBoxWidth, container, { ...style, palette: currentPalette() });
    }
    const viewport = document.createElementNS(svg.namespaceURI, 'g');
    svg.appendChild(viewport);

    while (spiral.remaining) {
      const deadline = performance.now() + 8;
      do {
        if (nextLayer) nextLayer.append(spiral);
        else viewport.insertAdjacentHTML('beforeend', spiral.next_batch(512));
      } while (spiral.remaining && performance.now() < deadline);
      progress.value = total - spiral.remaining;
      label.textContent = `Building spiral: ${Math.floor(100 * progress.value / total)}%`;
      if (spiral.remaining) await nextTask();
    }

    label.textContent = 'Displaying spiral...';
    await afterPaint();
    if (panZoom) panZoom.destroy();
    if (pointLayer) pointLayer.destroy();
    pointLayer = nextLayer;
    inspector.hidden = true;
    if (nextLayer) {
      nextLayer.attach(svg, viewport, showNumber);
    } else {
      container.replaceChildren(svg);
    }
    shown = { n, layout, svg, viewport, ...style };
    applyColors();
    panZoom = svgPanZoom(svg, {
      viewportSelector: viewport,
      onUpdatedCTM: matrix => { if (nextLayer) nextLayer.move(matrix); },
    });
    panZoom.resize();
    panZoom.fit();
    panZoom.center();
    const fitScale = Math.min(
      svg.clientWidth / viewBoxWidth,
      svg.clientHeight / viewBoxHeight,
    );
    const fittedZoom = panZoom.getZoom();
    panZoom.setMaxZoom(Math.max(
      fittedZoom,
      fittedZoom * MAX_DOT_DIAMETER / (2 * spiral.radius * fitScale),
    ));
    updateToggles();
    // The shape controls stay usable while a spiral is built.
    applyShape();
    status.hidden = true;
  } catch (error) {
    progress.hidden = true;
    label.textContent = 'Could not generate the spiral. Try a smaller number.';
    console.error('Spiral generation failed:', error);
  } finally {
    if (spiral) spiral.free();
    if (nextLayer && nextLayer !== pointLayer) nextLayer.destroy();
    container.removeAttribute('aria-busy');
    setGenerating(false);
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  generateNumberSpiral();
});

function syncPresets() {
  for (const preset of presets) preset.setAttribute('aria-pressed', String(input.valueAsNumber === Number(preset.dataset.n)));
}

input.addEventListener('input', syncPresets);
for (const preset of presets) {
  preset.addEventListener('click', () => {
    input.value = preset.dataset.n;
    syncPresets();
    generateNumberSpiral();
  });
}
syncPresets();

/**
 * Zoom controls and dot details
 */
document.getElementById('zoom-in').addEventListener('click', () => { if (panZoom) panZoom.zoomBy(1.5); });
document.getElementById('zoom-out').addEventListener('click', () => { if (panZoom) panZoom.zoomBy(1 / 1.5); });
document.getElementById('zoom-fit').addEventListener('click', () => {
  if (!panZoom) return;
  panZoom.resize();
  panZoom.fit();
  panZoom.center();
});

function showNumber(data) {
  for (const property in data) {
    const value = data[property];
    if (property.startsWith('is_')) {
      const element = document.getElementById(property.slice(3));
      element.textContent = value ? 'Yes' : 'No';
      element.dataset.value = value ? 'yes' : 'no';
    } else {
      document.getElementById(property).textContent = value.toLocaleString();
    }
  }
  inspector.hidden = false;
}

// SVG shapes call this from their onclick attribute.
window.handleCircleClick = event => showNumber(JSON.parse(event.target.getAttribute('number-data')));

document.getElementById('inspector-close').addEventListener('click', () => { inspector.hidden = true; });

// Click, tap and keyboard activation use the native popover. A mouse can also
// preview it, then cross onto the card to follow its link or click to keep it open.
for (const card of document.querySelectorAll('.prime-card')) {
  let preview = false;
  let leaveTimer;
  const stay = () => clearTimeout(leaveTimer);
  const leave = () => {
    if (preview) leaveTimer = setTimeout(() => card.hidePopover(), 250);
  };
  card.addEventListener('pointerenter', stay);
  card.addEventListener('pointerleave', leave);
  card.addEventListener('beforetoggle', () => { stay(); preview = false; });
  card.addEventListener('focusin', () => { stay(); preview = false; });

  for (const button of document.querySelectorAll(`[popovertarget="${card.id}"]`)) {
    button.addEventListener('pointerenter', event => {
      stay();
      if (event.pointerType === 'mouse' && !card.matches(':popover-open')) {
        card.showPopover({ source: button });
        preview = true;
      }
    });
    button.addEventListener('pointerleave', leave);
    button.addEventListener('click', event => {
      if (preview) {
        event.preventDefault();
        stay();
        preview = false;
      }
    });
  }
}

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') document.querySelector('.prime-card:popover-open, .color-card:popover-open')?.hidePopover();
});

/**
 * Theme and color scheme
 */
function isDark() {
  return document.documentElement.dataset.theme !== 'light';
}

function currentScheme() {
  return wasm.Scheme[schemeSelect.value];
}

function store(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    // The choice still applies for this page when storage is unavailable.
  }
}

// Palette colors are little-endian RGBA.
function hex(color) {
  return '#' + [0, 8, 16, 24].map(shift => ((color >>> shift) & 255).toString(16).padStart(2, '0')).join('');
}

/**
 * Custom colors, per scheme and theme: "Classic dark" → { swatch key: "#rrggbb" }.
 */
const colorCards = [...document.querySelectorAll('.color-card')];
const colorInputs = colorCards.flatMap(card => [...card.querySelectorAll('input[type=color]')]);
const customColors = loadCustomColors();
let colorFrame = 0;

function loadCustomColors() {
  const custom = {};
  try {
    for (const [scope, colors] of Object.entries(JSON.parse(localStorage.getItem('colors')) ?? {})) {
      for (const [key, color] of Object.entries(colors ?? {})) {
        if (/^\d+$/.test(key) && /^#[0-9a-f]{6}$/i.test(color)) (custom[scope] ??= {})[key] = color.toLowerCase();
      }
    }
  } catch (error) {
    // Start without custom colors.
  }
  return custom;
}

function colorScope(dark = isDark()) {
  return `${schemeSelect.value} ${dark ? 'dark' : 'light'}`;
}

// A custom color per swatch key as opaque little-endian RGBA; 0 keeps the scheme color.
function tuning(dark = isDark()) {
  const custom = customColors[colorScope(dark)] ?? {};
  const tuned = new Uint32Array(Math.max(...colorInputs.map(input => input.dataset.key)) + 1);
  for (const [key, color] of Object.entries(custom)) {
    if (key < tuned.length) {
      const rgb = parseInt(color.slice(1), 16);
      tuned[key] = ((rgb >> 16) | (rgb & 0xff00) | ((rgb & 0xff) << 16) | (0xff << 24)) >>> 0;
    }
  }
  return tuned;
}

function currentPalette() {
  return wasm.palette(currentScheme(), isDark(), tuning());
}

for (const input of colorInputs) {
  input.addEventListener('input', () => {
    (customColors[colorScope()] ??= {})[input.dataset.key] = input.value;
    // A dragged picker fires many input events; recolor once per frame.
    colorFrame ||= requestAnimationFrame(() => {
      colorFrame = 0;
      store('colors', JSON.stringify(customColors));
      applyColors();
    });
  });
}

for (const card of colorCards) {
  card.querySelector('[data-reset]').addEventListener('click', () => {
    const scope = colorScope();
    for (const input of card.querySelectorAll('input[type=color]')) delete customColors[scope]?.[input.dataset.key];
    if (customColors[scope] && !Object.keys(customColors[scope]).length) delete customColors[scope];
    store('colors', JSON.stringify(customColors));
    // Reset is disabled once nothing is custom, so keep focus in the card.
    card.querySelector('input').focus();
    applyColors();
  });
}

function refreshColorCards(palette) {
  const custom = customColors[colorScope()] ?? {};
  const scope = `Applies to ${schemeSelect.selectedOptions[0].text} in ${isDark() ? 'dark' : 'light'} mode.`;
  for (const card of colorCards) {
    let tuned = false;
    let faint = false;
    for (const input of card.querySelectorAll('input[type=color]')) {
      const color = palette[input.dataset.key];
      const value = hex(color).slice(0, 7);
      if (input.value !== value) input.value = value;
      input.parentElement.querySelector('code').textContent = value;
      tuned ||= input.dataset.key in custom;
      faint ||= color >>> 24 < 255;
    }
    card.querySelector('.color-scope').textContent = scope;
    card.querySelector('.color-note').hidden = !faint;
    card.querySelector('[data-reset]').disabled = !tuned;
  }
}

// Canvas layers draw from the same palette in WASM.
function applyColors() {
  const palette = currentPalette();
  dotColors.textContent = Array.from(palette, (color, key) => `.color-${key}{fill:${hex(color)}}`).join('\n');
  for (const swatch of document.querySelectorAll('.swatch')) {
    const colors = swatch.dataset.keys.split(' ').map(key => hex(palette[key]));
    swatch.style.background = colors.length > 1 ? `linear-gradient(to right, ${colors})` : colors[0];
  }
  refreshColorCards(palette);
  if (pointLayer) pointLayer.setStyle({ palette });
}

themeToggle.checked = isDark();
themeToggle.addEventListener('change', () => {
  const theme = themeToggle.checked ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  store('theme', theme);
  applyColors();
});

try {
  schemeSelect.value = localStorage.getItem('scheme') || 'Classic';
} catch (error) {
  // Keep the default scheme.
}
if (currentScheme() === undefined) schemeSelect.value = 'Classic';
showHint(schemeSelect, schemeHint);
schemeSelect.addEventListener('change', () => {
  store('scheme', schemeSelect.value);
  showHint(schemeSelect, schemeHint);
  applyColors();
});

function showHint(select, hint) {
  hint.textContent = select.selectedOptions[0].dataset.hint;
}

try {
  layoutSelect.value = localStorage.getItem('layout') || 'Sacks';
} catch (error) {
  // Keep the default layout.
}
if (wasm.Layout[layoutSelect.value] === undefined) layoutSelect.value = 'Sacks';
showHint(layoutSelect, layoutHint);
layoutSelect.addEventListener('change', () => {
  store('layout', layoutSelect.value);
  showHint(layoutSelect, layoutHint);
  showAutoShape();
  generateNumberSpiral();
});

/**
 * Shape and size
 */
let shapeFrame = 0;

// Auto picks the shape of the layout's cells.
function dotStyle(layout) {
  const shape = shapeSelect.value === 'Auto' ? wasm.auto_shape(layout) : wasm.Shape[shapeSelect.value];
  return { shape, size: sizeInput.valueAsNumber / 100, fills: wasm.fills_cells(layout, shape) };
}

function applyShape() {
  if (!shown) return;
  const style = dotStyle(shown.layout);
  if (pointLayer) {
    pointLayer.setStyle(style);
  } else if (style.shape !== shown.shape || style.size !== shown.size) {
    // Replace the shapes inside the zoomed viewport, which keeps the view.
    const spiral = new wasm.Spiral(shown.n, shown.layout, style.shape, style.size);
    try {
      shown.viewport.innerHTML = spiral.next_batch(spiral.remaining);
    } finally {
      spiral.free();
    }
    Object.assign(shown, style);
    applySvgVisibility();
  }
  shown.svg.classList.toggle('tiles', style.fills && style.size === 1);
}

function showAutoShape() {
  const auto = wasm.Shape[wasm.auto_shape(wasm.Layout[layoutSelect.value])];
  const name = shapeSelect.querySelector(`option[value="${auto}"]`).textContent.toLowerCase();
  shapeSelect.options[0].textContent = `Auto (${name})`;
}

function showSize() {
  sizeValue.textContent = `${sizeInput.value}%`;
}

try {
  shapeSelect.value = localStorage.getItem('shape') || 'Auto';
  const size = Number(localStorage.getItem('size'));
  if (size >= Number(sizeInput.min) && size <= Number(sizeInput.max)) sizeInput.value = size;
} catch (error) {
  // Keep the default shape and size.
}
if (shapeSelect.selectedIndex < 0) shapeSelect.value = 'Auto';
showAutoShape();
showSize();
shapeSelect.addEventListener('change', () => {
  store('shape', shapeSelect.value);
  applyShape();
});
sizeInput.addEventListener('input', () => {
  showSize();
  store('size', sizeInput.value);
  // A dragged slider fires many input events; redraw once per frame.
  shapeFrame ||= requestAnimationFrame(() => {
    shapeFrame = 0;
    applyShape();
  });
});

applyColors();
generateNumberSpiral();

/**
 * Visualisation
 */
function applySvgVisibility() {
  const shapes = container.querySelectorAll('.spiral-number');
  for (const shape of shapes) {
    let visible;
    if (shape.classList.contains('composite')) {
      visible = document.getElementById('toggle-composite').checked;
    } else if (shape.classList.contains('other-prime')) {
      visible = document.getElementById('toggle-other-prime').checked;
    } else {
      visible = toggleConfig.some(({ id, className }) =>
        className !== 'composite'
        && className !== 'other-prime'
        && document.getElementById(id).checked
        && shape.classList.contains(className));
    }
    shape.style.display = visible ? 'inline' : 'none';
  }
}

function updateToggles() {
  if (pointLayer) {
    toggleConfig.forEach(({ id, className }) => {
      pointLayer.setVisible(className, document.getElementById(id).checked);
    });
  } else {
    applySvgVisibility();
  }
}

toggleConfig.forEach(({ id }) => {
  document.getElementById(id).addEventListener('change', () => {
    updateToggles();
  });
});

/**
 * Export for print
 */
// What export.js draws: the spiral on display with the current layers, shape and colors.
function exportScene() {
  if (!shown) return null;
  const { n, layout } = shown;
  const { shape, size, fills } = pointLayer ? pointLayer.style : shown;
  let points, radius, release = () => {};
  if (pointLayer) {
    ({ points, radius } = pointLayer);
  } else {
    // Small spirals are SVG elements, so lay out their dots again.
    const spiral = new wasm.Spiral(n, layout, shape, size);
    try {
      radius = spiral.radius;
      points = new wasm.Points(spiral.remaining);
      spiral.next_points(points, spiral.remaining);
    } finally {
      spiral.free();
    }
    release = () => points.free();
  }

  // The dot centers, widened by how far a shape reaches: a hexagon's corners point up and down.
  const centers = points.bounds();
  const reachX = radius * size;
  const reachY = shape === wasm.Shape.Hexagon ? reachX * 2 / Math.sqrt(3) : reachX;
  const bounds = centers.length
    ? [centers[0] - reachX, centers[1] - reachY, centers[2] + reachX, centers[3] + reachY]
    : null;
  // The visible part of the spiral, in its own coordinates.
  const matrix = shown.viewport.getCTM();
  const { clientWidth: width, clientHeight: height } = shown.svg;
  const view = matrix && width && height
    ? [-matrix.e / matrix.a, -matrix.f / matrix.d, (width - matrix.e) / matrix.a, (height - matrix.f) / matrix.d]
    : null;

  let hidden = 0;
  const legend = [];
  for (const toggle of document.querySelectorAll('.layer input[type=checkbox]')) {
    const className = toggleConfig.find(({ id }) => id === toggle.id).className;
    if (!toggle.checked) {
      hidden |= HIDE[className];
      continue;
    }
    const keys = toggle.closest('.layer-row').querySelector('.swatch').dataset.keys.split(' ').map(Number);
    legend.push({ label: toggle.dataset.legend, range: toggle.dataset.range, keys });
  }

  return {
    n,
    layoutId: wasm.Layout[layout],
    layoutName: layoutSelect.querySelector(`option[value="${wasm.Layout[layout]}"]`).textContent,
    points, radius, release, shape, size, fills, hidden, legend, bounds, view,
    palette: dark => wasm.palette(currentScheme(), dark, tuning(dark)),
  };
}

initExport(exportButton, exportScene);