use crate::colors::{key, KEYS};
use crate::layout::{Geometry, Layout, LayoutParameter, Shape};
use std::f32::consts::PI;
use wasm_bindgen::prelude::*;

// Spiral::next_points records: f32 x/y, number, [prime flags, divisors, 0, 0].
pub(crate) const WORDS: usize = 4;
// Dot centers are quantized to 1/16 pixel when a precomputed coverage kernel is used.
const SUBPIXELS: usize = 16;
// Dots up to this radius use a precomputed kernel, at most 33 x 33 pixels per position.
const KERNEL_RADIUS: f32 = 16.0;
// Kernel weights are fixed point: 1 << WEIGHT_BITS is full coverage.
const WEIGHT_BITS: u32 = 12;
// Packed RGBA with one 16-bit lane per channel, see `spread`.
const LANES: u64 = 0x00FF_00FF_00FF_00FF;
// Pixels are stored in TILE x TILE blocks. A dot then touches one or two memory pages instead
// of one per row, which halves the drawing time in the spiral's ring order.
const TILE_BITS: u32 = 6;
const TILE: usize = 1 << TILE_BITS;
// Low byte: prime types. Next two bits: other primes and composites.
const HIDE_OTHER_PRIME: u32 = 1 << 8;
const HIDE_COMPOSITE: u32 = 1 << 9;
// Bytes per pixel of png_rows.
const RGB: usize = 3;

// A prime with types stays visible while any of its types is shown.
pub(crate) fn is_hidden(flags: u8, divisors: u8, hidden: u32) -> bool {
    if divisors != 1 {
        hidden & HIDE_COMPOSITE != 0
    } else if flags == 0 {
        hidden & HIDE_OTHER_PRIME != 0
    } else {
        u32::from(flags) & !hidden == 0
    }
}

// Dot records appended by Spiral::next_points. They stay in WASM memory, so drawing them again
// for a filter, color or zoom change copies nothing.
#[wasm_bindgen]
pub struct Points {
    pub(crate) words: Vec<u32>,
}

#[wasm_bindgen]
impl Points {
    #[wasm_bindgen(constructor)]
    pub fn new(capacity: usize) -> Self {
        Self {
            words: Vec::with_capacity(capacity.saturating_mul(WORDS)),
        }
    }

    // Number of dots.
    #[wasm_bindgen(getter)]
    pub fn length(&self) -> usize {
        self.words.len() / WORDS
    }

    // The records as u32 words for a view of `wasm_memory()`, valid until the next append.
    pub fn pointer(&self) -> *const u32 {
        self.words.as_ptr()
    }

    // The smallest [left, top, right, bottom] around every dot center; empty without dots.
    pub fn bounds(&self) -> Vec<f32> {
        let dots = self.words.as_chunks::<WORDS>().0;
        if dots.is_empty() {
            return Vec::new();
        }
        let mut bounds = [
            f32::INFINITY,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::NEG_INFINITY,
        ];
        for dot in dots {
            let (x, y) = (f32::from_bits(dot[0]), f32::from_bits(dot[1]));
            bounds = [
                bounds[0].min(x),
                bounds[1].min(y),
                bounds[2].max(x),
                bounds[3].max(y),
            ];
        }
        bounds.to_vec()
    }

    pub fn relayout(&mut self, n: u32, layout: Layout, parameter: f64) -> f64 {
        let geometry = Geometry::with_parameter(
            layout,
            n as usize,
            LayoutParameter::new(layout, n as usize, parameter),
        );
        for dot in self.words.as_chunks_mut::<WORDS>().0 {
            let [x, y] = geometry.position(dot[2] as usize);
            dot[0] = (x as f32).to_bits();
            dot[1] = (y as f32).to_bits();
        }
        geometry.radius
    }
}

// Antialiased dots in a premultiplied RGBA buffer, like a canvas backing store. Chrome
// rasterizes canvas arc() calls in a deferred pass that costs microseconds per dot, so the
// canvas layer only receives finished pixels.
#[wasm_bindgen]
pub struct Raster {
    width: usize,
    height: usize,
    tiles_x: usize,
    // Premultiplied little-endian RGBA in tiles, see `index`.
    pixels: Vec<u32>,
    // Unpremultiplied rows, filled by `image`.
    image: Vec<u32>,
    // Filtered RGB rows, filled by `png_rows`, and the last row before filtering.
    png: Vec<u8>,
    above: Vec<u8>,
    kernels: Option<Kernels>,
    paints: Option<Paints>,
    // Coverage differences of one hexagon, see `hexagon`.
    cells: Vec<f32>,
}

#[wasm_bindgen]
impl Raster {
    #[wasm_bindgen(constructor)]
    pub fn new(width: usize, height: usize) -> Self {
        let (width, height) = (width.max(1), height.max(1));
        let tiles_x = width.div_ceil(TILE);
        Self {
            width,
            height,
            tiles_x,
            pixels: vec![0; tiles_x * height.div_ceil(TILE) * TILE * TILE],
            image: Vec::new(),
            png: Vec::new(),
            above: Vec::new(),
            kernels: None,
            paints: None,
            cells: Vec::new(),
        }
    }

    #[wasm_bindgen(getter)]
    pub fn width(&self) -> usize {
        self.width
    }

    #[wasm_bindgen(getter)]
    pub fn height(&self) -> usize {
        self.height
    }

    // Draw dots start..end. Pixel position = scale * spiral position + offset. `radius` is in
    // pixels, see Shape. `fills` says the shapes fill the layout's cells, as fills_cells()
    // returns: their coverage then adds up, so shared edges leave no seam. `hidden` has one
    // bit per prime property, plus bits for other primes and composites. `palette` is the RGBA
    // of every color key, as returned by palette().
    #[allow(clippy::too_many_arguments)]
    pub fn draw(
        &mut self,
        points: &Points,
        start: usize,
        end: usize,
        scale: f32,
        offset_x: f32,
        offset_y: f32,
        radius: f32,
        shape: Shape,
        fills: bool,
        hidden: u32,
        palette: &[u32],
    ) {
        let end = end.min(points.length());
        let words = &points.words[start.min(end) * WORDS..end * WORDS];
        let kernels = match self.kernels.take() {
            kept if shape != Shape::Dot => kept,
            Some(kernels) if kernels.radius == radius => Some(kernels),
            _ => Kernels::new(radius),
        };
        let paints = match self.paints.take() {
            Some(paints) if paints.colors == palette => paints,
            _ => Paints::new(palette),
        };
        let hexagon = Hexagon::new(radius);
        // How far a shape reaches from its center, plus its antialiased edge.
        let reach = match shape {
            Shape::Dot => radius.max(0.5) + 0.5,
            Shape::Square => radius + 1.0,
            Shape::Hexagon => hexagon.corner + 1.0,
        };
        let (right, bottom) = (self.width as f32 + reach, self.height as f32 + reach);
        for dot in words.as_chunks::<WORDS>().0 {
            let x = f32::from_bits(dot[0]) * scale + offset_x;
            let y = f32::from_bits(dot[1]) * scale + offset_y;
            if x <= -reach || y <= -reach || x >= right || y >= bottom {
                continue;
            }
            let [flags, divisors, ..] = dot[3].to_le_bytes();
            if is_hidden(flags, divisors, hidden) {
                continue;
            }
            let paint = &paints.paints[key(flags, divisors)];
            match (shape, &kernels) {
                (Shape::Dot, Some(kernels)) => self.stamp(kernels, x, y, paint),
                (Shape::Dot, None) => self.disc(x, y, reach, paint),
                (Shape::Square, _) => self.square(x, y, radius, paint, fills),
                (Shape::Hexagon, _) => self.hexagon(&hexagon, x, y, paint, fills),
            }
        }
        self.kernels = kernels;
        self.paints = Some(paints);
    }

    // A 2x2 box filter over premultiplied pixels is the exact prefilter for half size.
    pub fn downsample(&self) -> Raster {
        let mut half = Raster::new((self.width / 2).max(1), (self.height / 2).max(1));
        let low = |p: u32| p & 0x00FF_00FF;
        let high = |p: u32| (p >> 8) & 0x00FF_00FF;
        for y in 0..half.height {
            let bottom_y = (2 * y + 1).min(self.height - 1);
            // The rows of each source tile become half a row of one output tile.
            for tile in 0..self.tiles_x {
                let x = tile * TILE / 2;
                if x >= half.width {
                    break;
                }
                let top = &self.pixels[self.index(tile * TILE, 2 * y)..][..TILE];
                let bottom = &self.pixels[self.index(tile * TILE, bottom_y)..][..TILE];
                let start = half.index(x, y);
                let out = &mut half.pixels[start..start + (half.width - x).min(TILE / 2)];
                for ((pixel, top), bottom) in out
                    .iter_mut()
                    .zip(top.as_chunks::<2>().0)
                    .zip(bottom.as_chunks::<2>().0)
                {
                    let quad = [top[0], top[1], bottom[0], bottom[1]];
                    // Two channels per add; each 16-bit lane sums at most 4 * 255 + 2.
                    let even = quad.iter().map(|&p| low(p)).sum::<u32>() + 0x0002_0002;
                    let odd = quad.iter().map(|&p| high(p)).sum::<u32>() + 0x0002_0002;
                    *pixel = ((even >> 2) & 0x00FF_00FF) | (((odd >> 2) & 0x00FF_00FF) << 8);
                }
            }
        }
        half
    }

    // Unpremultiplied RGBA rows in the layout ImageData expects, for a view of `wasm_memory()`
    // that is valid until the raster is used again.
    pub fn image(&mut self) -> *const u32 {
        // 255 / a in 16.16 fixed point; 0 maps the empty pixel to itself.
        let mut reciprocal = [0u64; 256];
        for (a, k) in reciprocal.iter_mut().enumerate().skip(1) {
            *k = (255 << 16) / a as u64;
        }
        let mut image = std::mem::take(&mut self.image);
        image.clear();
        image.reserve_exact(self.width * self.height);
        for y in 0..self.height {
            // Each tile holds a contiguous run of the row.
            for x in (0..self.width).step_by(TILE) {
                let run = &self.pixels[self.index(x, y)..][..TILE.min(self.width - x)];
                image.extend(run.iter().map(|&pixel| {
                    let k = reciprocal[(pixel >> 24) as usize];
                    // R and B in 32-bit lanes, G alone. Premultiplied channels never exceed
                    // alpha, so every product stays below 255 << 16 and fits its lane.
                    let rb = (u64::from(pixel & 0xFF) | u64::from(pixel & 0xFF_0000) << 16) * k;
                    let g = u64::from(pixel & 0xFF00) * k;
                    let rb = rb + 0x0000_8000_0000_8000;
                    let g = g + 0x0080_0000;
                    (rb >> 16) as u32 & 0xFF
                        | (rb >> 32) as u32 & 0xFF_0000
                        | (g >> 16) as u32 & 0xFF00
                        | pixel & 0xFF00_0000
                }));
            }
        }
        self.image = image;
        self.image.as_ptr()
    }

    // Erase every pixel, to draw the next band of a larger image.
    pub fn clear(&mut self) {
        self.pixels.fill(0);
    }

    // The first `rows` rows over an opaque little-endian RGB `background`, as the PNG-predicted
    // RGB that PDF's FlateDecode with /Predictor 15 reads: each row starts with the number of
    // the filter that suits it best. Rows continue from the previous call, so a tall image can
    // be drawn in bands. The bytes are a view of `wasm_memory()`, valid until the raster is used
    // again.
    pub fn png_rows(&mut self, rows: usize, background: u32) -> *const u8 {
        let stride = RGB * self.width;
        // A premultiplied channel plus background * (1 - alpha) never exceeds 255.
        let under: [[u8; 256]; RGB] = std::array::from_fn(|channel| {
            let color = (background >> (8 * channel)) & 0xFF;
            std::array::from_fn(|alpha| ((color * (255 - alpha as u32) + 127) / 255) as u8)
        });
        let mut png = std::mem::take(&mut self.png);
        png.clear();
        png.reserve_exact(rows.min(self.height) * (stride + 1));
        let mut above = std::mem::take(&mut self.above);
        above.resize(stride, 0);
        let mut row = vec![0; stride];
        for y in 0..rows.min(self.height) {
            for x in (0..self.width).step_by(TILE) {
                let run = &self.pixels[self.index(x, y)..][..TILE.min(self.width - x)];
                for (rgb, &pixel) in row[RGB * x..].as_chunks_mut::<RGB>().0.iter_mut().zip(run) {
                    let [r, g, b, alpha] = pixel.to_le_bytes();
                    let alpha = usize::from(alpha);
                    *rgb = [
                        r + under[0][alpha],
                        g + under[1][alpha],
                        b + under[2][alpha],
                    ];
                }
            }
            filter(&row, &above, &mut png);
            std::mem::swap(&mut row, &mut above);
        }
        self.above = above;
        self.png = png;
        self.png.as_ptr()
    }
}

// PNG filter types; the stored byte is the row minus the predictor.
const SUB: u8 = 1;
const UP: u8 = 2;
const PAETH: u8 = 4;

#[inline(always)]
fn predict<const FILTER: u8>(row: &[u8], above: &[u8], i: usize) -> u8 {
    let left = if i >= RGB { row[i - RGB] } else { 0 };
    match FILTER {
        SUB => left,
        UP => above[i],
        _ => {
            let up_left = if i >= RGB { above[i - RGB] } else { 0 };
            let (a, b, c) = (i16::from(left), i16::from(above[i]), i16::from(up_left));
            let estimate = a + b - c;
            let (pa, pb, pc) = (
                (estimate - a).abs(),
                (estimate - b).abs(),
                (estimate - c).abs(),
            );
            if pa <= pb && pa <= pc {
                left
            } else if pb <= pc {
                above[i]
            } else {
                up_left
            }
        }
    }
}

// The sum of the filtered bytes as signed magnitudes, PNG's usual estimate of how well a row
// compresses.
fn cost<const FILTER: u8>(row: &[u8], above: &[u8]) -> u32 {
    (0..row.len())
        .map(|i| {
            u32::from((row[i].wrapping_sub(predict::<FILTER>(row, above, i)) as i8).unsigned_abs())
        })
        .sum()
}

fn apply<const FILTER: u8>(row: &[u8], above: &[u8], png: &mut Vec<u8>) {
    png.push(FILTER);
    png.extend((0..row.len()).map(|i| row[i].wrapping_sub(predict::<FILTER>(row, above, i))));
}

fn filter(row: &[u8], above: &[u8], png: &mut Vec<u8>) {
    let up = cost::<UP>(row, above);
    // Background rows repeat the row above exactly.
    if up == 0 {
        return apply::<UP>(row, above, png);
    }
    let sub = cost::<SUB>(row, above);
    let paeth = cost::<PAETH>(row, above);
    if paeth < up && paeth < sub {
        apply::<PAETH>(row, above, png);
    } else if sub < up {
        apply::<SUB>(row, above, png);
    } else {
        apply::<UP>(row, above, png);
    }
}

impl Raster {
    #[inline]
    fn index(&self, x: usize, y: usize) -> usize {
        let tile = (y >> TILE_BITS) * self.tiles_x + (x >> TILE_BITS);
        (tile << (2 * TILE_BITS)) | ((y & (TILE - 1)) << TILE_BITS) | (x & (TILE - 1))
    }

    // Blend the precomputed kernel for the center's sub-pixel position.
    fn stamp(&mut self, kernels: &Kernels, cx: f32, cy: f32, paint: &Paint) {
        let (ix, iy) = (cx.floor(), cy.floor());
        let qx = (((cx - ix) * SUBPIXELS as f32) as usize).min(SUBPIXELS - 1);
        let qy = (((cy - iy) * SUBPIXELS as f32) as usize).min(SUBPIXELS - 1);
        let taps = kernels.taps(qy * SUBPIXELS + qx);
        let (span, half) = (kernels.span, (kernels.span / 2) as isize);
        let (x0, y0) = (ix as isize - half, iy as isize - half);
        let fits = |start: isize, size: usize| {
            start >= 0 && start as usize + span <= size && (start as usize % TILE) + span <= TILE
        };
        if fits(x0, self.width) && fits(y0, self.height) {
            // The common case: the whole kernel lies inside one tile.
            let start = self.index(x0 as usize, y0 as usize);
            let block = &mut self.pixels[start..start + ((span - 1) << TILE_BITS) + span];
            for tap in taps {
                paint.blend(&mut block[tap.offset()], tap.weight);
            }
        } else {
            for tap in taps {
                let (x, y) = (x0 + isize::from(tap.dx), y0 + isize::from(tap.dy));
                if x >= 0 && y >= 0 && (x as usize) < self.width && (y as usize) < self.height {
                    let i = self.index(x as usize, y as usize);
                    paint.blend(&mut self.pixels[i], tap.weight);
                }
            }
        }
    }

    // Dots beyond KERNEL_RADIUS, only seen when zoomed far in: the same one-pixel edge ramp
    // computed per pixel. They cover enough pixels to need no area correction.
    fn disc(&mut self, cx: f32, cy: f32, reach: f32, paint: &Paint) {
        let left = ((cx - reach - 0.5).ceil() as isize).max(0);
        let right = ((cx + reach - 0.5).floor() as isize).min(self.width as isize - 1);
        let top = ((cy - reach - 0.5).ceil() as isize).max(0);
        let bottom = ((cy + reach - 0.5).floor() as isize).min(self.height as isize - 1);
        let (inner, outer) = ((reach - 1.0) * (reach - 1.0), reach * reach);
        for y in top..=bottom {
            let dy = y as f32 + 0.5 - cy;
            for x in left..=right {
                let dx = x as f32 + 0.5 - cx;
                let distance = dx * dx + dy * dy;
                if distance < outer {
                    let coverage = if distance <= inner {
                        1.0
                    } else {
                        reach - distance.sqrt()
                    };
                    let weight = (coverage * (1 << WEIGHT_BITS) as f32 + 0.5) as u16;
                    let i = self.index(x as usize, y as usize);
                    paint.blend(&mut self.pixels[i], weight);
                }
            }
        }
    }

    // Exact coverage: the product of the overlaps with the square's columns and rows.
    fn square(&mut self, cx: f32, cy: f32, half: f32, paint: &Paint, fills: bool) {
        let (x0, x1, y0, y1) = (cx - half, cx + half, cy - half, cy + half);
        let (left, right) = self.columns(x0, x1);
        let (top, bottom) = self.rows(y0, y1);
        for y in top..bottom {
            let fy = overlap(y as f32, y0, y1);
            for x in left..right {
                let coverage = overlap(x as f32, x0, x1) * fy;
                self.cover(x, y, coverage, paint, fills);
            }
        }
    }

    // Exact area coverage. Each edge adds the area to its right, signed by which side of the
    // hexagon it bounds, in the rows it crosses. These are stored as differences along each row,
    // so a running sum gives every pixel's coverage. Neighbors in the hexagon tiling share their
    // edges, so their coverage of a shared pixel adds up to one.
    fn hexagon(&mut self, hexagon: &Hexagon, cx: f32, cy: f32, paint: &Paint, fills: bool) {
        let (a, c) = (hexagon.apothem, hexagon.corner);
        let (left, top) = ((cx - a).floor(), (cy - c).floor());
        let columns = ((cx + a).ceil() - left) as usize;
        let rows = ((cy + c).ceil() - top) as usize;
        // The cell past the right side ends the coverage, and slanted edges write a fixed number
        // of cells in each row, which may reach further. Edges also write a fixed number of rows:
        // rows past the hexagon get no area, so writes past the last row are dropped.
        let stride = columns + SPAN;
        let (x, y) = (cx - left, cy - top);
        let mut cells = std::mem::take(&mut self.cells);
        cells.clear();
        cells.resize(stride * rows, 0.0);
        hexagon.add_sides(&mut cells, stride, x, y);
        hexagon.add_corner(&mut cells, stride, x, y - c, 0.0, SQRT_3);
        hexagon.add_corner(&mut cells, stride, x, y + c / 2.0, a, -SQRT_3);
        let (left, top) = (left as isize, top as isize);
        // The columns inside the raster.
        let last = (self.width as isize - left).clamp(0, columns as isize) as usize;
        let first = (-left).clamp(0, last as isize) as usize;
        for (row, differences) in cells.chunks_exact(stride).enumerate() {
            let py = top + row as isize;
            if py < 0 || py >= self.height as isize {
                continue;
            }
            let mut coverage: f32 = differences[..first].iter().sum();
            for (column, difference) in differences[first..last].iter().enumerate() {
                coverage += difference;
                let px = (left + (first + column) as isize) as usize;
                self.cover(px, py as usize, coverage, paint, fills);
            }
        }
        self.cells = cells;
    }

    // The pixel columns and rows that overlap [start, end), clipped to the raster.
    fn columns(&self, start: f32, end: f32) -> (usize, usize) {
        let clip = |v: f32| v.clamp(0.0, self.width as f32) as usize;
        (clip(start.floor()), clip(end.ceil()))
    }

    fn rows(&self, start: f32, end: f32) -> (usize, usize) {
        let clip = |v: f32| v.clamp(0.0, self.height as f32) as usize;
        (clip(start.floor()), clip(end.ceil()))
    }

    #[inline]
    fn cover(&mut self, x: usize, y: usize, coverage: f32, paint: &Paint, fills: bool) {
        let weight = (coverage * (1 << WEIGHT_BITS) as f32 + 0.5) as u16;
        if weight != 0 {
            let i = self.index(x, y);
            if fills {
                paint.add(&mut self.pixels[i], weight);
            } else {
                paint.blend(&mut self.pixels[i], weight);
            }
        }
    }
}

// How much of pixel [p, p + 1) lies in [start, end).
#[inline]
fn overlap(p: f32, start: f32, end: f32) -> f32 {
    min(max(min(end, p + 1.0) - max(start, p), 0.0), 1.0)
}

// Add the area right of a slanted edge that crosses [left, right] in a row of `height`, times
// `sign`, to the differences from the edge's first pixel on: three cells if the edge is narrower
// than a pixel, else four. The row starts at cells[row].
#[inline(always)]
fn add_slant(
    cells: &mut [f32],
    row: usize,
    left: f32,
    right: f32,
    height: f32,
    sign: f32,
    wide: bool,
) {
    // Truncation is the floor, as left >= 0 but for rounding.
    let start = left as i32;
    let index = row + start as usize;
    let start = start as f32;
    // The area right of the edge and left of a vertical line at x > left. Where the line
    // crosses the edge, it bounds a triangle of base `inside` and height inside / √3. Past the
    // edge, the area is height * (x - middle).
    let area = |x: f32| {
        let inside = min(x, right) - left;
        inside * inside * (0.5 / SQRT_3) + height * max(x - right, 0.0)
    };
    let middle = (left + right) / 2.0;
    // Pixel i is covered area(i + 1) - area(i), so the differences are second differences.
    // Both area(start) and area(start - 1) are zero, and the edge ends before start + 2, or
    // start + 3 if wide.
    if wide {
        if let Some([d0, d1, d2, d3]) = cells.get_mut(index..index + 4) {
            let (a1, a2) = (area(start + 1.0), area(start + 2.0));
            let a3 = height * (start + 3.0 - middle);
            *d0 += sign * a1;
            *d1 += sign * (a2 - 2.0 * a1);
            *d2 += sign * (a3 - 2.0 * a2 + a1);
            *d3 += sign * (height - a3 + a2);
        }
    } else if let Some([d0, d1, d2]) = cells.get_mut(index..index + 3) {
        let a1 = area(start + 1.0);
        let a2 = height * (start + 2.0 - middle);
        *d0 += sign * a1;
        *d1 += sign * (a2 - 2.0 * a1);
        *d2 += sign * (height - a2 + a1);
    }
}

// How much of the pixel row [row, row + 1) lies in [top, bottom].
#[inline]
fn height(row: f32, top: f32, bottom: f32) -> f32 {
    max(min(row + 1.0, bottom) - max(row, top), 0.0)
}

// f32::min and max also handle NaN, which takes several more instructions in WebAssembly.
#[inline]
fn min(a: f32, b: f32) -> f32 {
    if a < b {
        a
    } else {
        b
    }
}

#[inline]
fn max(a: f32, b: f32) -> f32 {
    if a > b {
        a
    } else {
        b
    }
}

const SQRT_3: f32 = 1.732_050_8;
// The most cells a slanted edge changes in one row: it spans √3 pixels in a full row.
const SPAN: usize = 4;

// A pointy-top hexagon, the cell shape of the hexagon layout. Its six edges form three mirrored
// pairs that cross the same rows: the vertical sides and the slanted edges at the top and bottom
// corners. Coordinates are relative to the top-left of the cells passed in, one row per `stride`.
struct Hexagon {
    // Half the width, between the vertical sides.
    apothem: f32,
    // Half the height, from the center to the top and bottom corners.
    corner: f32,
    // The most pixel rows a side and a slanted edge cross.
    side_rows: usize,
    corner_rows: usize,
    // Whether a slanted edge may cross more than two pixel columns in one row.
    wide: bool,
}

impl Hexagon {
    fn new(apothem: f32) -> Self {
        let (a, c) = (apothem, apothem * 2.0 / SQRT_3);
        Self {
            apothem: a,
            corner: c,
            side_rows: c.ceil() as usize + 1,
            corner_rows: (c / 2.0).ceil() as usize + 1,
            // With a margin for rounding.
            wide: SQRT_3 * (c / 2.0).min(1.0) > 0.99,
        }
    }

    // The vertical sides of the hexagon centered at (x, y). Each covers the rest of its pixel
    // column and all of the next.
    fn add_sides(&self, cells: &mut [f32], stride: usize, x: f32, y: f32) {
        let (a, c) = (self.apothem, self.corner);
        let (top, bottom) = (y - c / 2.0, y + c / 2.0);
        // Truncation is the floor, as all coordinates are >= 0 but for rounding.
        let (left, right) = ((x - a) as i32, (x + a) as i32);
        let rest_left = left as f32 + 1.0 - (x - a);
        let rest_right = right as f32 + 1.0 - (x + a);
        let (left, right) = (left as usize, right as usize);
        let first = top as i32;
        let (mut row, mut index) = (first as f32, first as usize * stride);
        for _ in 0..self.side_rows {
            let height = height(row, top, bottom);
            if let Some([here, next]) = cells.get_mut(index + left..index + left + 2) {
                *here += height * rest_left;
                *next += height * (1.0 - rest_left);
            }
            if let Some([here, next]) = cells.get_mut(index + right..index + right + 2) {
                *here -= height * rest_right;
                *next -= height * (1.0 - rest_right);
            }
            row += 1.0;
            index += stride;
        }
    }

    // The slanted edges at a corner of the hexagon centered at x: the right one runs down from
    // (x + dx, top) with `slope`, the change in x per unit down, and the left one mirrors it.
    fn add_corner(&self, cells: &mut [f32], stride: usize, x: f32, top: f32, dx: f32, slope: f32) {
        let bottom = top + self.corner / 2.0;
        let first = top as i32;
        let (mut row, mut index) = (first as f32, first as usize * stride);
        for _ in 0..self.corner_rows {
            let height = height(row, top, bottom);
            let xa = dx + (max(row, top) - top) * slope;
            let xb = xa + height * slope;
            let (near, far) = (min(xa, xb), max(xa, xb));
            add_slant(cells, index, x - far, x - near, height, 1.0, self.wide);
            add_slant(cells, index, x + near, x + far, height, -1.0, self.wide);
            row += 1.0;
            index += stride;
        }
    }
}

// A kernel pixel at (dx, dy) from the kernel's top-left corner, with its coverage.
struct Tap {
    dx: u8,
    dy: u8,
    weight: u16,
}

impl Tap {
    // Offset from the kernel's top-left corner when the kernel lies inside one tile.
    #[inline]
    fn offset(&self) -> usize {
        (usize::from(self.dy) << TILE_BITS) | usize::from(self.dx)
    }
}

// Coverage of a dot for each 1/16-pixel center position, scaled to the exact dot area, so the
// spiral's changing sub-pixel alignment cannot turn coverage errors into a pattern.
struct Kernels {
    radius: f32,
    span: usize,
    // The nonzero taps of kernel k are taps[starts[k]..starts[k + 1]].
    starts: Vec<usize>,
    taps: Vec<Tap>,
}

impl Kernels {
    // The table grows with the radius squared, so huge dots are computed per pixel instead.
    fn new(radius: f32) -> Option<Self> {
        if radius.is_nan() || radius >= KERNEL_RADIUS {
            return None;
        }
        let reach = radius.max(0.5) + 0.5;
        // Pixels whose center is within `reach` of a center inside the anchor pixel.
        let half = (reach + 0.5).ceil() as usize - 1;
        let span = 2 * half + 1;
        let mut starts = vec![0];
        let mut taps = Vec::new();
        let mut coverage = vec![0.0f32; span * span];
        for k in 0..SUBPIXELS * SUBPIXELS {
            let fx = ((k % SUBPIXELS) as f32 + 0.5) / SUBPIXELS as f32;
            let fy = ((k / SUBPIXELS) as f32 + 0.5) / SUBPIXELS as f32;
            for (i, c) in coverage.iter_mut().enumerate() {
                let dx = (i % span) as f32 - half as f32 + 0.5 - fx;
                let dy = (i / span) as f32 - half as f32 + 0.5 - fy;
                *c = (reach - (dx * dx + dy * dy).sqrt()).clamp(0.0, 1.0);
            }
            let scale = PI * radius * radius / coverage.iter().sum::<f32>();
            for (i, c) in coverage.iter().enumerate() {
                let weight = ((c * scale).min(1.0) * (1 << WEIGHT_BITS) as f32 + 0.5) as u16;
                if weight != 0 {
                    let (dx, dy) = ((i % span) as u8, (i / span) as u8);
                    taps.push(Tap { dx, dy, weight });
                }
            }
            starts.push(taps.len());
        }
        Some(Self {
            radius,
            span,
            starts,
            taps,
        })
    }

    fn taps(&self, k: usize) -> &[Tap] {
        &self.taps[self.starts[k]..self.starts[k + 1]]
    }
}

// A dot color prepared for integer source-over blending.
struct Paint {
    opaque: u32,
    color: u64,
    alpha: u32,
}

impl Paint {
    fn new(rgba: u32) -> Self {
        let opaque = rgba | 0xFF00_0000;
        Self {
            opaque,
            color: spread(opaque),
            alpha: rgba >> 24,
        }
    }

    // Premultiplied source-over with all four channels in one 64-bit multiply-add.
    #[inline]
    fn blend(&self, pixel: &mut u32, weight: u16) {
        let a = (u32::from(weight) * self.alpha + (1 << (WEIGHT_BITS - 1))) >> WEIGHT_BITS;
        if a >= 255 {
            *pixel = self.opaque;
        } else if a > 0 {
            let a = u64::from(a);
            // Each lane is at most 255 * 255 + 128, then divided by 255 with rounding.
            let sum = self.color * a + spread(*pixel) * (255 - a) + 0x0080_0080_0080_0080;
            *pixel = pack(((sum + ((sum >> 8) & LANES)) >> 8) & LANES);
        }
    }

    // Premultiplied addition, saturating every channel. Shapes that tile without overlap add
    // their partial coverage of a shared edge pixel back to full coverage, where source-over
    // would leave a seam at a quarter transparency.
    #[inline]
    fn add(&self, pixel: &mut u32, weight: u16) {
        let a = (u32::from(weight) * self.alpha + (1 << (WEIGHT_BITS - 1))) >> WEIGHT_BITS;
        if a > 0 {
            let lanes = self.color * u64::from(a.min(255)) + 0x0080_0080_0080_0080;
            let lanes = ((lanes + ((lanes >> 8) & LANES)) >> 8) & LANES;
            // Every lane sum is at most 510; bit 8 of a lane marks an overflow.
            let sum = lanes + spread(*pixel);
            let overflow = ((sum >> 8) & 0x0001_0001_0001_0001) * 0xFF;
            *pixel = pack((sum | overflow) & LANES);
        }
    }
}

// RGBA bytes to 16-bit lanes [R, B, G, A] and back.
#[inline]
fn spread(pixel: u32) -> u64 {
    let pixel = u64::from(pixel);
    (pixel | (pixel << 24)) & LANES
}

#[inline]
fn pack(lanes: u64) -> u32 {
    (lanes | (lanes >> 24)) as u32
}

// The paint for every color key, kept while the palette stays the same. Keys missing from a
// short palette paint nothing.
struct Paints {
    colors: Vec<u32>,
    paints: Vec<Paint>,
}

impl Paints {
    fn new(palette: &[u32]) -> Self {
        let paints = (0..KEYS)
            .map(|key| Paint::new(palette.get(key).copied().unwrap_or(0)))
            .collect();
        Self {
            colors: palette.to_vec(),
            paints,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::colors::{palette, Scheme};

    fn record(x: f32, y: f32, style: u8, divisors: u8) -> [u32; WORDS] {
        [
            x.to_bits(),
            y.to_bits(),
            0,
            u32::from_le_bytes([style, divisors, 0, 0]),
        ]
    }

    fn rgba(raster: &mut Raster) -> Vec<u8> {
        raster.image();
        raster.image.iter().flat_map(|p| p.to_le_bytes()).collect()
    }

    #[test]
    fn dot_coverage_matches_area_at_every_subpixel_offset() {
        for radius in [0.4f32, 0.85, 1.5, 3.0, 6.0, 20.0] {
            for step in 0..16 {
                let offset = step as f32 / 16.0;
                let mut raster = Raster::new(64, 64);
                let dot = record(32.0 + offset, 32.0 + offset * 0.37, 0, 1);
                let points = Points {
                    words: dot.to_vec(),
                };
                raster.draw(
                    &points,
                    0,
                    1,
                    1.0,
                    0.0,
                    0.0,
                    radius,
                    Shape::Dot,
                    false,
                    0,
                    &palette(Scheme::Classic, false, &[]),
                );
                let alpha: f32 = raster.pixels.iter().map(|p| (p >> 24) as f32).sum();
                let ratio = alpha / 255.0 / (PI * radius * radius);
                assert!(
                    (ratio - 1.0).abs() < 0.015,
                    "radius {radius} offset {offset}: {ratio}"
                );
            }
        }
    }

    #[test]
    fn draw_skips_hidden_styles_and_applies_the_dark_theme() {
        // The visible twin prime straddles the boundary between the first two tiles.
        let mut words = record(64.0, 4.0, 2, 1).to_vec();
        words.extend(record(12.0, 4.0, 0, 2));
        let points = Points { words };
        let mut raster = Raster::new(72, 8);
        raster.draw(
            &points,
            0,
            2,
            1.0,
            0.0,
            0.0,
            3.0,
            Shape::Dot,
            false,
            HIDE_COMPOSITE,
            &palette(Scheme::Classic, true, &[]),
        );
        let image = rgba(&mut raster);
        let pixel = |x: usize, y: usize| &image[(y * 72 + x) * 4..(y * 72 + x) * 4 + 4];
        // Classic twin primes are #808000, lightness-inverted for the dark theme.
        assert_eq!(pixel(63, 4), [255, 255, 127, 255]);
        assert_eq!(pixel(64, 4), [255, 255, 127, 255]);
        // Mirror-image edge pixels, up to the 1/16 pixel center quantization.
        assert!(pixel(64, 1)[3].abs_diff(pixel(63, 6)[3]) < 16);
        assert_eq!(pixel(12, 4), [0, 0, 0, 0]);
    }

    #[test]
    fn prime_types_are_visible_when_any_matching_type_is_enabled() {
        let pair = crate::SIX_APART as u8;
        let emirp = crate::EMIRP as u8;
        let mut words = record(8.0, 6.0, pair | emirp, 1).to_vec();
        words.extend(record(20.0, 6.0, pair, 1));
        words.extend(record(32.0, 6.0, 0, 1));
        words.extend(record(44.0, 6.0, 0, 2));
        let points = Points { words };
        let mut raster = Raster::new(48, 12);
        raster.draw(
            &points,
            0,
            4,
            1.0,
            0.0,
            0.0,
            2.0,
            Shape::Dot,
            false,
            u32::from(pair) | HIDE_OTHER_PRIME,
            &palette(Scheme::Classic, false, &[]),
        );
        let image = rgba(&mut raster);
        let alpha = |x: usize| image[(6 * 48 + x) * 4 + 3];
        assert!(alpha(8) > 0, "a checked Emirp type keeps a six-apart emirp");
        assert_eq!(alpha(20), 0, "a prime with no enabled type is hidden");
        assert_eq!(alpha(32), 0, "Other primes controls untyped primes");
        assert!(alpha(44) > 0, "prime filters do not hide composites");
    }

    #[test]
    fn draw_uses_the_palette_color_of_every_style_scheme_and_theme() {
        let schemes = [
            Scheme::Classic,
            Scheme::Categories,
            Scheme::Heat,
            Scheme::Mono,
            Scheme::Neon,
            Scheme::Rainbow,
            Scheme::Viridis,
            Scheme::Ocean,
            Scheme::TypeCount,
        ];
        let styles = (0..=u8::MAX)
            .map(|style| (style, 1))
            .chain((2..12).map(|d| (0, d)));
        for (style, divisors) in styles {
            let points = Points {
                words: record(4.0, 4.0, style, divisors).to_vec(),
            };
            for scheme in schemes {
                for dark in [false, true] {
                    let colors = palette(scheme, dark, &[]);
                    let mut raster = Raster::new(8, 8);
                    raster.draw(
                        &points,
                        0,
                        1,
                        1.0,
                        0.0,
                        0.0,
                        3.0,
                        Shape::Dot,
                        false,
                        0,
                        &colors,
                    );
                    let pixel = raster.pixels[raster.index(4, 4)].to_le_bytes();
                    let [r, g, b, a] = colors[key(style, divisors)].to_le_bytes();
                    let premultiplied =
                        [r, g, b].map(|c| ((u32::from(c) * u32::from(a) + 127) / 255) as u8);
                    for (got, expected) in pixel.iter().zip(premultiplied.iter().chain([&a])) {
                        assert!(
                            got.abs_diff(*expected) <= 1,
                            "{scheme:?} dark {dark} style {style} divisors {divisors}: {pixel:?}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn square_and_hexagon_coverage_matches_area() {
        let colors = palette(Scheme::Classic, false, &[]);
        for radius in [0.3f32, 0.7, 1.4, 4.4, 13.8, 40.0] {
            for step in 0..16 {
                let offset = step as f32 / 16.0;
                for (shape, area) in [
                    (Shape::Square, 4.0 * radius * radius),
                    (Shape::Hexagon, 2.0 * SQRT_3 * radius * radius),
                ] {
                    let mut raster = Raster::new(128, 128);
                    let points = Points {
                        words: record(64.0 + offset, 64.0 + offset * 0.37, 0, 1).to_vec(),
                    };
                    raster.draw(
                        &points, 0, 1, 1.0, 0.0, 0.0, radius, shape, false, 0, &colors,
                    );
                    let alpha: f32 = raster.pixels.iter().map(|p| (p >> 24) as f32).sum();
                    let ratio = alpha / 255.0 / area;
                    assert!(
                        (ratio - 1.0).abs() < 0.02,
                        "{shape:?} radius {radius} offset {offset}: {ratio}"
                    );
                }
            }
        }
    }

    #[test]
    fn tiled_squares_and_hexagons_leave_no_seams() {
        let colors = palette(Scheme::Classic, false, &[]);
        // Also small hexagons, whose slanted edges are narrower than a pixel in a row.
        for spacing in [5.3f32, 1.3] {
            let count = (100.0 / spacing) as i32 + 3;
            let mut squares = Vec::new();
            let mut hexagons = Vec::new();
            for row in -2..count * 2 {
                for column in -2..count {
                    let (q, r) = (column as f32, row as f32);
                    squares.extend(record(q * spacing + 0.4, r * spacing + 0.7, 0, 1));
                    // Odd rows of the hexagon tiling are shifted by half a cell.
                    let x = (q + (row & 1) as f32 / 2.0) * spacing;
                    let y = r * SQRT_3 / 2.0 * spacing;
                    hexagons.extend(record(x + 0.4, y + 0.7, 0, 1));
                }
            }
            for (shape, words) in [(Shape::Square, squares), (Shape::Hexagon, hexagons)] {
                let points = Points { words };
                let count = points.length();
                let mut raster = Raster::new(100, 100);
                let radius = spacing / 2.0;
                raster.draw(
                    &points, 0, count, 1.0, 0.0, 0.0, radius, shape, true, 0, &colors,
                );
                let image = rgba(&mut raster);
                let lowest = image.chunks(4).map(|pixel| pixel[3]).min().unwrap();
                assert!(lowest >= 254, "{shape:?} spacing {spacing}: alpha {lowest}");
                // Source-over leaves the shared edges partly transparent.
                let mut raster = Raster::new(100, 100);
                raster.draw(
                    &points, 0, count, 1.0, 0.0, 0.0, radius, shape, false, 0, &colors,
                );
                let image = rgba(&mut raster);
                assert!(
                    image.chunks(4).any(|pixel| pixel[3] < 230),
                    "{shape:?} spacing {spacing}"
                );
            }
        }
    }

    #[test]
    fn image_unpremultiplies_every_channel_at_every_alpha() {
        let mut raster = Raster::new(256, 256);
        for a in 0..256u32 {
            for c in 0..=a {
                let i = raster.index(c as usize, a as usize);
                raster.pixels[i] = c | (a - c) << 8 | (c / 2) << 16 | a << 24;
            }
        }
        let image = rgba(&mut raster);
        for a in 0..256u32 {
            for c in 0..=a {
                let pixel = &image[(a as usize * 256 + c as usize) * 4..][..4];
                for (&got, premultiplied) in pixel.iter().zip([c, a - c, c / 2]) {
                    let exact = (premultiplied * 255 + a / 2).checked_div(a).unwrap_or(0);
                    assert!(
                        u32::from(got).abs_diff(exact) <= 1,
                        "a {a} c {c}: {pixel:?}"
                    );
                }
                assert_eq!(u32::from(pixel[3]), a);
            }
        }
    }

    #[test]
    fn downsample_averages_premultiplied_pixels() {
        // Wide enough to cross into a third tile, and an odd width that drops the last column.
        let mut raster = Raster::new(133, 2);
        for (x, y) in [(0, 0), (128, 0), (129, 1), (132, 0)] {
            let i = raster.index(x, y);
            raster.pixels[i] = u32::from_le_bytes([255, 0, 0, 255]);
        }
        let mut half = raster.downsample();
        assert_eq!((half.width, half.height), (66, 1));
        let image = rgba(&mut half);
        assert_eq!(image[..4], [255, 0, 0, 64]);
        assert_eq!(image[64 * 4..], [255, 0, 0, 128, 0, 0, 0, 0]);
    }

    // Undo the PNG filters of png_rows, continuing from the row `above`.
    fn unfilter(png: &[u8], width: usize, above: &mut Vec<u8>) -> Vec<Vec<u8>> {
        let stride = RGB * width;
        above.resize(stride, 0);
        let mut filters = Vec::new();
        let rows = png
            .chunks(stride + 1)
            .map(|chunk| {
                filters.push(chunk[0]);
                let mut row = vec![0u8; stride];
                for i in 0..stride {
                    let left = if i >= RGB { row[i - RGB] } else { 0 };
                    let up_left = if i >= RGB { above[i - RGB] } else { 0 };
                    let estimate = i16::from(left) + i16::from(above[i]) - i16::from(up_left);
                    let distance = |value: u8| (estimate - i16::from(value)).abs();
                    let prediction = match chunk[0] {
                        SUB => left,
                        UP => above[i],
                        PAETH
                            if distance(left) <= distance(above[i])
                                && distance(left) <= distance(up_left) =>
                        {
                            left
                        }
                        PAETH if distance(above[i]) <= distance(up_left) => above[i],
                        PAETH => up_left,
                        filter => panic!("unexpected filter {filter}"),
                    };
                    row[i] = chunk[1 + i].wrapping_add(prediction);
                }
                above.clone_from(&row);
                row
            })
            .collect();
        // Rows that repeat the row above, noise and smooth gradients suit different filters.
        assert!(
            filters.contains(&UP) && filters.contains(&SUB) && filters.contains(&PAETH),
            "{filters:?}"
        );
        rows
    }

    #[test]
    fn png_rows_composite_over_the_background_across_bands() {
        let (width, background) = (70, u32::from_le_bytes([15, 17, 21, 255]));
        let mut seed = 7u32;
        let mut random = move || {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            (seed >> 16) as u8
        };
        // Two bands of three rows. Paeth suits a row that continues the stripes above on the left
        // and is flat on the right, Up the copy of that row, and Sub the empty row.
        let stripes = |x: usize| {
            let value = (37 * x) as u8;
            [value, 255 - value, value / 2, 255]
        };
        let mut raster = Raster::new(width, 3);
        let mut expected = Vec::new();
        let mut png = Vec::new();
        for band in 0..2 {
            raster.clear();
            for y in 0..3 {
                let mut row = Vec::new();
                for x in 0..width {
                    let pixel = match (band, y) {
                        (0, 1) => stripes(x),
                        (0, 2) | (1, 0) if x < 35 => stripes(x),
                        (0, 2) | (1, 0) => [200, 100, 50, 255],
                        (1, 1) => [0; 4],
                        _ => {
                            let alpha = random();
                            let channel =
                                |value: u8| (u16::from(value) * u16::from(alpha) / 255) as u8;
                            [
                                channel(random()),
                                channel(random()),
                                channel(random()),
                                alpha,
                            ]
                        }
                    };
                    let i = raster.index(x, y);
                    raster.pixels[i] = u32::from_le_bytes(pixel);
                    let under = |channel: usize| {
                        let color = u32::from(background.to_le_bytes()[channel]);
                        (color * (255 - u32::from(pixel[3])) + 127) / 255
                    };
                    row.extend((0..RGB).map(|c| (u32::from(pixel[c]) + under(c)) as u8));
                }
                expected.push(row);
            }
            let rows = if band == 0 { 3 } else { 2 };
            let pointer = raster.png_rows(rows, background);
            assert_eq!(pointer, raster.png.as_ptr());
            assert_eq!(raster.png.len(), rows * (RGB * width + 1));
            png.extend_from_slice(&raster.png);
        }
        expected.truncate(5);
        assert_eq!(unfilter(&png, width, &mut Vec::new()), expected);
    }

    #[test]
    fn bounds_span_every_dot_center() {
        assert!(Points::new(0).bounds().is_empty());
        let mut words = record(3.0, -2.0, 0, 1).to_vec();
        words.extend(record(-1.5, 8.0, 0, 2));
        words.extend(record(0.0, 0.0, 0, 2));
        assert_eq!(Points { words }.bounds(), [-1.5, -2.0, 3.0, 8.0]);
    }
}
