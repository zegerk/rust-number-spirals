import * as wasm from "wasm-rust-number-spirals";
import svgPanZoom from "svg-pan-zoom";
import { PointLayer } from './point-layer.js';
import { nextTask } from './tasks.js';

const generateButton = document.getElementById('generate');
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
const layoutSelect = document.getElementById('layout');
const layoutHint = document.getElementById('layout-hint');
// Colors for the color-<key> classes of SVG circles.
const dotColors = document.head.appendChild(document.createElement('style'));
const MAX_DOT_DIAMETER = 300;
let panZoom;
let pointLayer;

const toggleConfig = [
  { id: 'toggle-mersenne', className: 'mersenne' },
  { id: 'toggle-twin', className: 'twin' },
  { id: 'toggle-safe', className: 'safe' },
  { id: 'toggle-germain', className: 'germain' },
  { id: 'toggle-cousin', className: 'cousin' },
  { id: 'toggle-balanced', className: 'balanced' },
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
}

async function generateNumberSpiral() {
  if (!input.reportValidity()) return;
  const n = input.valueAsNumber;
  const layout = wasm.Layout[layoutSelect.value];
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
    spiral = new wasm.Spiral(n, layout);
    const total = spiral.remaining;
    progress.max = Math.max(total, 1);
    progress.value = 0;

    const template = document.createElement('template');
    template.innerHTML = wasm.generate_svg(0, layout);
    const svg = template.content.firstElementChild;
    const viewBoxWidth = svg.viewBox.baseVal.width;
    const viewBoxHeight = svg.viewBox.baseVal.height;
    if (n >= 10000) nextLayer = new PointLayer(total, spiral.radius, svg.viewBox.baseVal.width, container, currentScheme(), isDark());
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

// SVG circles call this from their onclick attribute.
window.handleCircleClick = event => showNumber(JSON.parse(event.target.getAttribute('number-data')));

document.getElementById('inspector-close').addEventListener('click', () => { inspector.hidden = true; });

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

// Canvas layers draw from the same palette in WASM.
function applyColors() {
  const scheme = currentScheme();
  const dark = isDark();
  const palette = wasm.palette(scheme, dark);
  dotColors.textContent = Array.from(palette, (color, key) => `.color-${key}{fill:${hex(color)}}`).join('\n');
  for (const swatch of document.querySelectorAll('.swatch')) {
    const colors = swatch.dataset.keys.split(' ').map(key => hex(palette[key]));
    swatch.style.background = colors.length > 1 ? `linear-gradient(to right, ${colors})` : colors[0];
  }
  if (pointLayer) pointLayer.setColors(scheme, dark);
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
schemeSelect.addEventListener('change', () => {
  store('scheme', schemeSelect.value);
  applyColors();
});

function showLayoutHint() {
  layoutHint.textContent = layoutSelect.selectedOptions[0].dataset.hint;
}

try {
  layoutSelect.value = localStorage.getItem('layout') || 'Sacks';
} catch (error) {
  // Keep the default layout.
}
if (wasm.Layout[layoutSelect.value] === undefined) layoutSelect.value = 'Sacks';
showLayoutHint();
layoutSelect.addEventListener('change', () => {
  store('layout', layoutSelect.value);
  showLayoutHint();
  generateNumberSpiral();
});

applyColors();
generateNumberSpiral();

/**
 * Visualisation
 */
function applySvgVisibility() {
  const circles = container.querySelectorAll('circle.spiral-number');
  for (const circle of circles) {
    let visible;
    if (circle.classList.contains('composite')) {
      visible = document.getElementById('toggle-composite').checked;
    } else if (circle.classList.contains('other-prime')) {
      visible = document.getElementById('toggle-other-prime').checked;
    } else {
      visible = toggleConfig.some(({ id, className }) =>
        className !== 'composite'
        && className !== 'other-prime'
        && document.getElementById(id).checked
        && circle.classList.contains(className));
    }
    circle.style.display = visible ? 'inline' : 'none';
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