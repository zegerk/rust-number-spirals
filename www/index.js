import * as wasm from "wasm-rust-number-spirals";
import svgPanZoom from "svg-pan-zoom";
import { HIDE, PointLayer } from './point-layer.js';
import { initExport } from './export.js';
import { nextTask } from './tasks.js';
import { PrimeGapOverlay, PRIME_GAP_CATEGORIES } from './prime-gaps.js';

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
const layoutParameterPanel = document.getElementById('layout-parameter');
const layoutParameterLabel = document.getElementById('layout-parameter-label');
const layoutParameterRange = document.getElementById('layout-parameter-range');
const layoutParameterNumber = document.getElementById('layout-parameter-number');
const layoutParameterOutput = document.getElementById('layout-parameter-value');
const layoutParameterReset = document.getElementById('layout-parameter-reset');
const layoutParameterPresets = document.getElementById('layout-parameter-presets');
const layoutParameterHint = document.getElementById('layout-parameter-hint');
const shapeSelect = document.getElementById('shape');
const sizeInput = document.getElementById('size');
const sizeValue = document.getElementById('size-value');
const primeGapToggle = document.getElementById('toggle-prime-gaps');
const primeGapCategories = document.getElementById('prime-gap-categories');
// Colors for the color-<key> classes of SVG shapes.
const dotColors = document.head.appendChild(document.createElement('style'));
const MAX_DOT_DIAMETER = 300;
let panZoom;
let pointLayer;
const primeGapOverlay = new PrimeGapOverlay(container);
const highlightedGaps = new Set();
// The spiral on display, with the shape and size it was drawn with.
let shown;
let layoutParameter = 0;
let parameterFrame = 0;
let generating = false;
let parameterBusy = false;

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

function setGenerating(value) {
  generating = value;
  for (const control of [
    generateButton, layoutSelect, ...presets, layoutParameterRange, layoutParameterNumber,
    layoutParameterReset, ...layoutParameterPresets.children, primeGapToggle,
    ...primeGapCategories.children,
  ]) {
    control.disabled = value;
  }
  if (!value) updateParameterControls();
  updateExportButton();
}

function updateExportButton() {
  exportButton.disabled = generating || parameterBusy || !shown;
}

async function generateNumberSpiral() {
  if (!input.reportValidity()) return;
  const n = input.valueAsNumber;
  const layout = wasm.Layout[layoutSelect.value];
  if (isGrid(layoutSelect.value) && layoutParameter > parameterBounds(layoutSelect.value, n).max) {
    parameterReset();
  }
  const parameter = currentLayoutParameter();
  const style = dotStyle(layout);
  setGenerating(true);
  container.setAttribute('aria-busy', 'true');
  status.hidden = false;
  progress.hidden = false;
  progress.removeAttribute('value');
  label.textContent = 'Preparing spiral...';
  let spiral;
  let nextLayer;
  let gapSegments;
  try {
    await afterPaint();
    spiral = new wasm.Spiral(n, layout, style.shape, style.size, parameter);
    const total = spiral.remaining;
    progress.max = Math.max(total, 1);
    progress.value = 0;

    const template = document.createElement('template');
    template.innerHTML = wasm.generate_svg_with_parameter(0, layout, style.shape, style.size, parameter);
    const svg = template.content.firstElementChild;
    const viewBoxWidth = svg.viewBox.baseVal.width;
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

    if (!nextLayer) gapSegments = spiral.prime_gaps();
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
    shown = { n, layout, parameter, radius: spiral.radius, svg, viewport, gapSegments, ...style };
    primeGapOverlay.setSource(pointLayer ? { points: pointLayer.points } : { segments: gapSegments });
    primeGapOverlay.setVisible(primeGapToggle.checked);
    applyColors();
    panZoom = svgPanZoom(svg, {
      viewportSelector: viewport,
      onUpdatedCTM: matrix => {
        if (nextLayer) nextLayer.move(matrix);
        primeGapOverlay.move(matrix);
      },
    });
    fitView();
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
    parameterBusy = false;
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

input.addEventListener('input', () => {
  syncPresets();
  updateParameterControls();
});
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
document.getElementById('zoom-fit').addEventListener('click', fitView);

function fitView() {
  if (!panZoom) return;
  panZoom.resize();
  panZoom.fit();
  panZoom.center();
  primeGapOverlay.move(shown.viewport.getCTM());
  updateMaximumZoom(shown.radius);
}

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

function updateMaximumZoom(radius) {
  // svg-pan-zoom removes the SVG's viewBox attribute but keeps its original dimensions.
  const { width, height, viewBox } = panZoom.getSizes();
  const fitScale = Math.min(width / viewBox.width, height / viewBox.height);
  const maxZoom = Math.max(1, MAX_DOT_DIAMETER / (2 * radius * fitScale));
  panZoom.setMaxZoom(maxZoom);
  if (panZoom.getZoom() > maxZoom) panZoom.zoom(maxZoom);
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

const GOLDEN_TURNS = 0.3819660112501051;
const PARAMETER_CONFIG = {
  Sacks: {
    label: 'Turns per √n', unit: '×', min: 0.05, max: 4, step: 0.01,
    presets: [{ label: '½', value: 0.5 }, { label: '1', value: 1 }, { label: '2', value: 2 }],
    hint: value => value === 1
      ? 'At 1×, square numbers line up on a ray. Other rates change their angle; rational rates can make several repeating rays.'
      : `Each √n step turns ${formatNumber(value, 2)} times; rational rates can make several repeating square-number rays.`,
  },
  Sunflower: {
    label: 'Angle per number', unit: '°', min: 0, max: 180, step: 0.001,
    presets: [
      { label: 'Golden', value: GOLDEN_TURNS * 360 },
      { label: '360°/7', value: 360 / 7 },
      { label: '90°', value: 90 },
      { label: '137.6°', value: 137.6 },
    ],
    hint: value => Math.abs(value - GOLDEN_TURNS * 360) < 1e-8
      ? 'The golden angle is 137.508°. Its Fibonacci near-repeats make the sunflower pattern.'
      : Math.abs(value - 360 / 7) < 1e-8
        ? 'Every 7th number returns to the same direction, making 7 repeating spokes.'
        : 'Change the turn per number to reveal repeating spokes and near-repeating arms.',
  },
  Polar: {
    label: 'Angle step per number', unit: 'rad', min: 0.001, max: Math.PI, step: 0.001,
    presets: [
      { label: '1 rad', value: 1 },
      { label: '6 arms', value: Math.PI / 3 },
      { label: '30 arms', value: Math.PI / 15 },
      { label: 'Golden', value: Math.PI * 2 * GOLDEN_TURNS },
    ],
    hint: value => Math.abs(value - 1) < 1e-8
      ? 'At 1 radian, near-repeats at 6, 44 and 710 numbers create arms at different scales.'
      : 'Steps near a fraction of a full turn form arms; the presets show exact 6- and 30-arm repeats.',
  },
  Grid6: {
    label: 'Columns', unit: 'cols', min: 6, step: 6,
    presets: [{ label: 'Auto', value: 0 }, { label: '6', value: 6 }, { label: '210', value: 210 }],
  },
  Grid30: {
    label: 'Columns', unit: 'cols', min: 30, step: 30,
    presets: [{ label: 'Auto', value: 0 }, { label: '30', value: 30 }, { label: '210', value: 210 }],
  },
};

function isGrid(layout) {
  return layout === 'Grid6' || layout === 'Grid30';
}

function parameterBounds(layout, n = input.valueAsNumber) {
  const config = PARAMETER_CONFIG[layout];
  if (!config) return null;
  if (isGrid(layout)) {
    const count = Number.isFinite(n) ? Math.max(1, n) : 1;
    return { min: config.min, max: Math.max(config.min, Math.ceil(4 * Math.sqrt(count) / config.step) * config.step) };
  }
  return { min: config.min, max: config.max };
}

function currentLayoutParameter() {
  return layoutParameter;
}

function displayParameter(layout, parameter, n = input.valueAsNumber) {
  if (layout === 'Sunflower') return parameter * 360;
  if (isGrid(layout)) return wasm.effective_layout_parameter(wasm.Layout[layout], n, parameter);
  return parameter;
}

function formatNumber(value, digits = 3) {
  return Number(value.toFixed(digits)).toString();
}

function formatParameter(layout, parameter, n) {
  const config = PARAMETER_CONFIG[layout];
  if (!config) return '';
  if (isGrid(layout)) {
    const width = displayParameter(layout, parameter, n);
    return parameter === 0 ? `Auto (${width} columns)` : `${width} columns`;
  }
  const value = displayParameter(layout, parameter, n);
  const suffix = config.unit === '°' ? '°' : ` ${config.unit}`;
  return `${formatNumber(value, 3)}${suffix}`;
}

function parameterFromStorage(layout, n) {
  const config = PARAMETER_CONFIG[layout];
  if (!config) return 0;
  let saved;
  try {
    saved = localStorage.getItem(`layout-param:${layout}`);
  } catch (error) {
    return wasm.default_layout_parameter(wasm.Layout[layout]);
  }
  if (saved === null) return wasm.default_layout_parameter(wasm.Layout[layout]);
  if (isGrid(layout) && saved === 'auto') return 0;
  const value = Number(saved);
  const { min, max } = parameterBounds(layout, n);
  if (!Number.isFinite(value) || value < min || value > max) {
    return wasm.default_layout_parameter(wasm.Layout[layout]);
  }
  if (isGrid(layout) && value % config.step !== 0) {
    return wasm.default_layout_parameter(wasm.Layout[layout]);
  }
  if (layout === 'Sunflower' && Math.abs(value - GOLDEN_TURNS * 360) < 1e-10) {
    return wasm.default_layout_parameter(wasm.Layout[layout]);
  }
  return layout === 'Sunflower' ? value / 360 : value;
}

function persistLayoutParameter(layout, parameter) {
  const display = displayParameter(layout, parameter);
  const value = isGrid(layout) && parameter === 0 ? 'auto' : String(display);
  store(`layout-param:${layout}`, value);
}

function updateParameterControls() {
  const layout = layoutSelect.value;
  const config = PARAMETER_CONFIG[layout];
  layoutParameterPanel.hidden = !config;
  if (!config) return;

  const { min, max } = parameterBounds(layout);
  const value = displayParameter(layout, layoutParameter);
  const sliderValue = Math.max(min, Math.min(max, value));
  layoutParameterLabel.textContent = config.label;
  layoutParameterRange.min = min;
  layoutParameterRange.max = max;
  layoutParameterRange.step = config.step;
  layoutParameterRange.value = sliderValue;
  layoutParameterNumber.min = min;
  layoutParameterNumber.max = max;
  layoutParameterNumber.step = isGrid(layout) ? config.step : 'any';
  layoutParameterNumber.value = formatNumber(value, 8);
  layoutParameterNumber.setAttribute('aria-label', `${config.label} value`);
  layoutParameterNumber.setAttribute('aria-describedby', 'layout-parameter-hint');
  layoutParameterRange.setAttribute('aria-describedby', 'layout-parameter-hint');
  layoutParameterOutput.textContent = formatParameter(layout, layoutParameter, input.valueAsNumber);
  layoutParameterHint.textContent = config.hint
    ? config.hint(value)
    : `Each column holds one remainder mod ${config.step}; the width stays a multiple of ${config.step}.`;
  layoutParameterReset.disabled = Math.abs(
    layoutParameter - wasm.default_layout_parameter(wasm.Layout[layout]),
  ) < 1e-12;

  layoutParameterPresets.replaceChildren(...config.presets
    .filter(preset => !isGrid(layout) || preset.value === 0 || preset.value <= max)
    .map(preset => {
      const button = document.createElement('button');
      button.className = 'chip';
      button.type = 'button';
      button.textContent = preset.label;
      button.dataset.value = preset.value;
      button.setAttribute('aria-pressed', String(
        layoutParameter === (layout === 'Sunflower' ? preset.value / 360 : preset.value),
      ));
      return button;
    }));
}

function setLayoutParameterFromDisplay(value, persist = true) {
  const layout = layoutSelect.value;
  const config = PARAMETER_CONFIG[layout];
  if (!config) return;
  const { min, max } = parameterBounds(layout);
  const autoGrid = isGrid(layout) && value === 0;
  if (!Number.isFinite(value) || (!autoGrid && (value < min || value > max))
      || (isGrid(layout) && !autoGrid && value % config.step !== 0)) {
    updateParameterControls();
    return;
  }
  const next = layout === 'Sunflower' && Math.abs(value - GOLDEN_TURNS * 360) < 1e-10
    ? wasm.default_layout_parameter(wasm.Layout[layout])
    : layout === 'Sunflower' ? value / 360 : value;
  const changed = next !== layoutParameter;
  layoutParameter = next;
  if (persist) persistLayoutParameter(layout, layoutParameter);
  updateParameterControls();
  if (changed && shown && shown.layout === wasm.Layout[layout]) {
    parameterBusy = true;
    updateExportButton();
    parameterFrame ||= requestAnimationFrame(() => {
      parameterFrame = 0;
      applyLayoutParameter();
    });
  }
}

function parameterReset() {
  const layout = layoutSelect.value;
  const next = wasm.default_layout_parameter(wasm.Layout[layout]);
  const changed = next !== layoutParameter;
  layoutParameter = next;
  try {
    localStorage.removeItem(`layout-param:${layout}`);
  } catch (error) {
    // The default still applies for this page.
  }
  updateParameterControls();
  if (changed && shown && shown.layout === wasm.Layout[layout]) {
    parameterBusy = true;
    updateExportButton();
    parameterFrame ||= requestAnimationFrame(() => {
      parameterFrame = 0;
      applyLayoutParameter();
    });
  }
}

layoutParameterRange.addEventListener('input', () => {
  setLayoutParameterFromDisplay(layoutParameterRange.valueAsNumber);
});
layoutParameterNumber.addEventListener('change', () => {
  if (!layoutParameterNumber.reportValidity()) {
    updateParameterControls();
    return;
  }
  setLayoutParameterFromDisplay(layoutParameterNumber.valueAsNumber);
});
layoutParameterNumber.addEventListener('keydown', event => {
  if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const config = PARAMETER_CONFIG[layoutSelect.value];
  const step = config.step * (event.shiftKey ? 10 : event.altKey ? 0.01 : 1);
  setLayoutParameterFromDisplay(layoutParameterNumber.valueAsNumber
    + (event.key === 'ArrowUp' ? step : -step));
});
layoutParameterPresets.addEventListener('click', event => {
  const button = event.target.closest('button[data-value]');
  if (button) setLayoutParameterFromDisplay(Number(button.dataset.value));
});
layoutParameterReset.addEventListener('click', parameterReset);

try {
  layoutSelect.value = localStorage.getItem('layout') || 'Sacks';
} catch (error) {
  // Keep the default layout.
}
if (wasm.Layout[layoutSelect.value] === undefined) layoutSelect.value = 'Sacks';
layoutParameter = parameterFromStorage(layoutSelect.value);
showHint(layoutSelect, layoutHint);
updateParameterControls();
layoutSelect.addEventListener('change', () => {
  store('layout', layoutSelect.value);
  showHint(layoutSelect, layoutHint);
  showAutoShape();
  layoutParameter = parameterFromStorage(layoutSelect.value);
  updateParameterControls();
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
    const spiral = new wasm.Spiral(shown.n, shown.layout, style.shape, style.size, shown.parameter);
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

function applyLayoutParameter() {
  if (!shown || generating || shown.layout !== wasm.Layout[layoutSelect.value]) {
    parameterBusy = false;
    updateExportButton();
    return;
  }
  shown.parameter = layoutParameter;
  if (pointLayer) {
    pointLayer.relayout(shown.n, shown.layout, shown.parameter, radius => {
      shown.radius = radius;
      primeGapOverlay.refresh();
      updateMaximumZoom(radius);
      parameterBusy = false;
      updateExportButton();
    });
    return;
  }

  const spiral = new wasm.Spiral(shown.n, shown.layout, shown.shape, shown.size, shown.parameter);
  try {
    shown.viewport.innerHTML = spiral.next_batch(spiral.remaining);
    shown.radius = spiral.radius;
    shown.gapSegments = spiral.prime_gaps();
  } finally {
    spiral.free();
  }
  primeGapOverlay.setSource({ segments: shown.gapSegments });
  primeGapOverlay.move(shown.viewport.getCTM());
  applySvgVisibility();
  updateMaximumZoom(shown.radius);
  parameterBusy = false;
  updateExportButton();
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
  primeGapOverlay.setHidden(primeHiddenMask());
}

toggleConfig.forEach(({ id }) => {
  document.getElementById(id).addEventListener('change', () => {
    updateToggles();
  });
});

function primeHiddenMask() {
  let hidden = 0;
  for (const { id, className } of toggleConfig) {
    if (!document.getElementById(id).checked) hidden |= HIDE[className];
  }
  return hidden;
}

for (const { gap, label, color } of PRIME_GAP_CATEGORIES) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'chip gap-chip';
  button.textContent = label;
  button.style.setProperty('--gap-color', color);
  button.dataset.gap = gap;
  button.setAttribute('aria-label', gap === 12 ? 'Highlight gaps of 12 or more' : `Highlight gaps of ${gap}`);
  button.setAttribute('aria-pressed', 'false');
  button.addEventListener('click', () => {
    if (highlightedGaps.has(gap)) highlightedGaps.delete(gap);
    else highlightedGaps.add(gap);
    button.setAttribute('aria-pressed', String(highlightedGaps.has(gap)));
    primeGapOverlay.setHighlights(highlightedGaps);
  });
  primeGapCategories.append(button);
}

primeGapToggle.addEventListener('change', () => {
  primeGapOverlay.setVisible(primeGapToggle.checked);
});

/**
 * Export for print
 */
// What export.js draws: the spiral on display with the current layers, shape and colors.
function exportScene() {
  if (!shown) return null;
  const { n, layout, parameter } = shown;
  const { shape, size, fills } = pointLayer ? pointLayer.style : shown;
  const layoutKey = layoutSelect.querySelector(`option[value="${wasm.Layout[layout]}"]`).value;
  let points, radius, release = () => {};
  if (pointLayer) {
    ({ points, radius } = pointLayer);
  } else {
    // Small spirals are SVG elements, so lay out their dots again.
    const spiral = new wasm.Spiral(n, layout, shape, size, parameter);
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
    layoutName: `${layoutSelect.querySelector(`option[value="${wasm.Layout[layout]}"]`).textContent}`
      + (PARAMETER_CONFIG[layoutKey] ? ` · ${formatParameter(layoutKey, parameter, n)}` : ''),
    parameterSlug: PARAMETER_CONFIG[layoutKey]
      ? isGrid(layoutKey)
        ? `width-${parameter === 0 ? 'auto' : displayParameter(layoutKey, parameter, n)}`
        : layoutKey === 'Sunflower'
          ? `deg-${formatNumber(parameter * 360, 6).replace('.', '-')}`
          : layoutKey === 'Polar'
            ? `rad-${formatNumber(parameter, 6).replace('.', '-')}`
            : `turns-${formatNumber(parameter, 4).replace('.', '-')}`
      : '',
    points, radius, release, shape, size, fills, hidden, legend, bounds, view,
    palette: dark => wasm.palette(currentScheme(), dark, tuning(dark)),
  };
}

initExport(exportButton, exportScene);