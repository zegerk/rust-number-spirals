use crate::RES;
use std::f64::consts::TAU;
use wasm_bindgen::prelude::*;

// Every layout spans this fraction of the view, as the Sacks spiral always has.
const SPAN: f64 = RES / 1.1;
// The golden angle in turns, 1 - 1/φ.
const GOLDEN_TURNS: f64 = 0.381_966_011_250_105_1;
// Axial hex directions, counterclockwise on screen from the right, and the hex ring corner each
// side starts from, for a ring of radius 1.
const HEX_STEPS: [[i64; 2]; 6] = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
const HEX_CORNERS: [[i64; 2]; 6] = [[-1, 1], [0, 1], [1, 0], [1, -1], [0, -1], [-1, 0]];

#[wasm_bindgen]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Layout {
    Sacks,
    Ulam,
    Sunflower,
    Polar,
    Klauber,
    Hexagon,
    Grid6,
    Grid30,
}

// What every number is drawn as. Its radius is half its width: the circle's radius, half the
// square's side, or the hexagon's apothem. Hexagons are pointy-top, with vertical sides.
#[wasm_bindgen]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Shape {
    Dot,
    Square,
    Hexagon,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum LayoutParameter {
    Sacks(f64),
    Sunflower(f64),
    Polar(f64),
    Grid(usize),
    Fixed,
}

impl LayoutParameter {
    pub(crate) fn new(layout: Layout, n: usize, value: f64) -> Self {
        assert!(value.is_finite(), "layout parameter must be finite");
        match layout {
            Layout::Sacks => {
                assert!(
                    (0.05..=4.0).contains(&value),
                    "Sacks turn rate must be in 0.05–4"
                );
                Self::Sacks(value)
            }
            Layout::Sunflower => {
                assert!(
                    (0.0..=0.5).contains(&value),
                    "Sunflower angle must be 0–180 degrees"
                );
                Self::Sunflower(value)
            }
            Layout::Polar => {
                assert!(
                    (0.001..=std::f64::consts::PI).contains(&value),
                    "Polar angle step must be in 0.001–π"
                );
                Self::Polar(value)
            }
            Layout::Grid6 | Layout::Grid30 => {
                if value == 0.0 {
                    Self::Grid(default_grid_width(layout, n))
                } else {
                    let modulus = grid_modulus(layout);
                    assert!(
                        value >= modulus as f64
                            && value <= u32::MAX as f64
                            && value.fract() == 0.0
                            && (value as usize).is_multiple_of(modulus),
                        "grid width must be a positive multiple of its modulus"
                    );
                    Self::Grid(value as usize)
                }
            }
            _ => {
                assert_eq!(value, 0.0, "this layout has no parameter");
                Self::Fixed
            }
        }
    }

    pub(crate) fn default_value(layout: Layout) -> f64 {
        match layout {
            Layout::Sacks | Layout::Polar => 1.0,
            Layout::Sunflower => GOLDEN_TURNS,
            Layout::Grid6 | Layout::Grid30 | Layout::Ulam | Layout::Klauber | Layout::Hexagon => {
                0.0
            }
        }
    }

    pub(crate) fn effective_value(layout: Layout, n: usize, value: f64) -> f64 {
        match Self::new(layout, n, value) {
            Self::Grid(width) => width as f64,
            Self::Sacks(value) | Self::Sunflower(value) | Self::Polar(value) => value,
            Self::Fixed => 0.0,
        }
    }
}

#[wasm_bindgen]
pub fn default_layout_parameter(layout: Layout) -> f64 {
    LayoutParameter::default_value(layout)
}

#[wasm_bindgen]
pub fn effective_layout_parameter(layout: Layout, n: u32, value: f64) -> f64 {
    LayoutParameter::effective_value(layout, n as usize, value)
}

fn grid_modulus(layout: Layout) -> usize {
    match layout {
        Layout::Grid6 => 6,
        Layout::Grid30 => 30,
        _ => unreachable!("only grid layouts have a modulus"),
    }
}

fn default_grid_width(layout: Layout, n: usize) -> usize {
    let modulus = grid_modulus(layout);
    modulus * (((n.max(1) as f64).sqrt() / modulus as f64).round() as usize).max(1)
}

// The shape of a layout's cells, or dots where numbers have no cells.
#[wasm_bindgen]
pub fn auto_shape(layout: Layout) -> Shape {
    match layout {
        Layout::Ulam | Layout::Klauber | Layout::Grid6 | Layout::Grid30 => Shape::Square,
        Layout::Hexagon => Shape::Hexagon,
        Layout::Sacks | Layout::Sunflower | Layout::Polar => Shape::Dot,
    }
}

// Whether full-size shapes fill the layout's cells edge to edge without overlapping.
#[wasm_bindgen]
pub fn fills_cells(layout: Layout, shape: Shape) -> bool {
    shape != Shape::Dot && shape == auto_shape(layout)
}

// Where a layout puts each number, in view units with y pointing down.
pub(crate) struct Geometry {
    layout: Layout,
    parameter: LayoutParameter,
    // Row width of the grid layouts.
    width: usize,
    // View position = origin + layout position * scale.
    scale: f64,
    origin: [f64; 2],
    pub(crate) radius: f64,
}

impl Geometry {
    // Fit the numbers up to n into the view.
    #[cfg(test)]
    pub(crate) fn new(layout: Layout, n: usize) -> Self {
        Self::with_parameter(
            layout,
            n,
            LayoutParameter::new(layout, n, LayoutParameter::default_value(layout)),
        )
    }

    pub(crate) fn with_parameter(layout: Layout, n: usize, parameter: LayoutParameter) -> Self {
        let n = n.max(1);
        let root = (n as f64).sqrt();
        // Cell layouts get dots that touch their neighbors.
        let cells = |count: usize| SPAN / count as f64;
        let (scale, center, width) = match layout {
            Layout::Sacks | Layout::Sunflower => ((RES / 2.2) / (root + 1.0), [0.0; 2], 0),
            Layout::Polar => ((RES / 2.2) / n as f64, [0.0; 2], 0),
            Layout::Ulam => (cells(2 * ulam_ring(n) + 1), [0.0; 2], 0),
            Layout::Klauber => {
                let last_row = isqrt(n - 1);
                (cells(2 * last_row + 1), [0.0, last_row as f64 / 2.0], 0)
            }
            Layout::Hexagon => (cells(2 * hex_ring(n) + 1), [0.0; 2], 0),
            Layout::Grid6 | Layout::Grid30 => {
                // A multiple of the modulus keeps every column to one remainder, and close to the
                // square root keeps the grid square.
                let LayoutParameter::Grid(width) = parameter else {
                    unreachable!("grid layouts require a grid-width parameter")
                };
                let rows = n / width + 1;
                let center = [(width - 1) as f64 / 2.0, (rows - 1) as f64 / 2.0];
                (cells(width.max(rows)), center, width)
            }
        };
        let radius = match layout {
            Layout::Sacks | Layout::Sunflower => (RES.powi(2) / n as f64).sqrt() / 2.0,
            // Dots thin out away from the center, so they stay a fixed size, sized as if spread
            // over the view.
            Layout::Polar => (RES.powi(2) / n as f64).sqrt() / 4.0,
            _ => scale / 2.0,
        };
        Self {
            layout,
            parameter,
            width,
            scale,
            origin: [RES / 2.0 - center[0] * scale, RES / 2.0 - center[1] * scale],
            radius,
        }
    }

    pub(crate) fn position(&self, i: usize) -> [f64; 2] {
        let [x, y] = self.place(i);
        [
            x * self.scale + self.origin[0],
            y * self.scale + self.origin[1],
        ]
    }

    fn place(&self, i: usize) -> [f64; 2] {
        match self.layout {
            // Square numbers line up on the positive x axis.
            Layout::Sacks => {
                let r = (i as f64).sqrt();
                let LayoutParameter::Sacks(turns_per_root) = self.parameter else {
                    unreachable!()
                };
                around(r, r * turns_per_root)
            }
            Layout::Sunflower => {
                let LayoutParameter::Sunflower(turns_per_number) = self.parameter else {
                    unreachable!()
                };
                around((i as f64).sqrt(), (i as f64 * turns_per_number).fract())
            }
            Layout::Polar => {
                let LayoutParameter::Polar(radians_per_number) = self.parameter else {
                    unreachable!()
                };
                around(i as f64, i as f64 * radians_per_number / TAU)
            }
            Layout::Ulam => ulam(i),
            // Row r holds r² + 1 to (r + 1)², centered, so r² + r + 1 is in the middle column.
            Layout::Klauber => {
                let row = isqrt(i - 1);
                [(i - row * row - 1) as f64 - row as f64, row as f64]
            }
            Layout::Hexagon => hexagon(i),
            Layout::Grid6 | Layout::Grid30 => [(i % self.width) as f64, (i / self.width) as f64],
        }
    }
}

// The point at a distance and angle counterclockwise from the positive x axis.
fn around(distance: f64, turns: f64) -> [f64; 2] {
    let (sin, cos) = turn_sin_cos(turns);
    [cos * distance, -sin * distance]
}

// sin and cos of an angle given in turns, at least 0. Reducing to within 1/8 turn first lets
// libm skip its general argument reduction, which was a large part of placing a million dots.
fn turn_sin_cos(turns: f64) -> (f64, f64) {
    // floor is one WASM instruction, round is a libm call.
    let quarters = (turns * 4.0 + 0.5).floor();
    let (sin, cos) = ((turns - quarters / 4.0) * TAU).sin_cos();
    match quarters as i64 & 3 {
        0 => (sin, cos),
        1 => (cos, -sin),
        2 => (-sin, -cos),
        _ => (-cos, sin),
    }
}

// Exact for every number below 2^52, far above the largest u32 the page accepts.
fn isqrt(i: usize) -> usize {
    (i as f64).sqrt() as usize
}

// The square ring around 1 that holds i: ring k ends with (2k + 1)².
fn ulam_ring(i: usize) -> usize {
    isqrt(i - 1).div_ceil(2)
}

// 1 in the middle, 2 to its right, then counterclockwise.
fn ulam(i: usize) -> [f64; 2] {
    let k = ulam_ring(i) as i64;
    if k == 0 {
        return [0.0; 2];
    }
    let side = 2 * k;
    // Walk back from the ring's last number in its bottom right corner.
    let back = (side + 1) * (side + 1) - i as i64;
    let [x, y] = if back <= side {
        [k - back, k]
    } else if back <= 2 * side {
        [-k, k - (back - side)]
    } else if back <= 3 * side {
        [-k + (back - 2 * side), -k]
    } else {
        [k, -k + (back - 3 * side)]
    };
    [x as f64, y as f64]
}

// The hex ring around 1 that holds i: ring k holds 6k numbers and ends with 3k(k + 1) + 1.
fn hex_ring(i: usize) -> usize {
    // u64, as 12i overflows a 32-bit usize.
    let i = i as u64;
    let mut k = (((12 * i).saturating_sub(3) as f64).sqrt() / 6.0 - 0.5)
        .ceil()
        .max(0.0) as u64;
    while 3 * k * (k + 1) + 1 < i {
        k += 1;
    }
    while k > 0 && 3 * k * (k - 1) + 1 >= i {
        k -= 1;
    }
    k as usize
}

// Like ulam on a hex grid: ring k starts next to the end of ring k - 1, one step past the
// corner it ends on.
fn hexagon(i: usize) -> [f64; 2] {
    let k = hex_ring(i) as i64;
    if k == 0 {
        return [0.0; 2];
    }
    let step = (i as i64 - 3 * k * (k - 1) - 1) % (6 * k);
    let (side, offset) = ((step / k) as usize, step % k);
    let [q, r] = [0, 1].map(|axis| HEX_CORNERS[side][axis] * k + HEX_STEPS[side][axis] * offset);
    [q as f64 + r as f64 / 2.0, r as f64 * 3f64.sqrt() / 2.0]
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAYOUTS: [Layout; 8] = [
        Layout::Sacks,
        Layout::Ulam,
        Layout::Sunflower,
        Layout::Polar,
        Layout::Klauber,
        Layout::Hexagon,
        Layout::Grid6,
        Layout::Grid30,
    ];
    const CELL_LAYOUTS: [Layout; 5] = [
        Layout::Ulam,
        Layout::Klauber,
        Layout::Hexagon,
        Layout::Grid6,
        Layout::Grid30,
    ];

    #[test]
    fn turn_sin_cos_matches_sin_cos_in_every_quadrant() {
        let samples = (0..=4000).map(|i| f64::from(i) / 1000.0);
        for turns in samples.chain([999_999.0f64.sqrt(), 4_000_000_000.0f64.sqrt()]) {
            let (sin, cos) = turn_sin_cos(turns);
            let (expected_sin, expected_cos) = (turns * TAU).sin_cos();
            assert!((sin - expected_sin).abs() < 1e-9, "sin {turns}");
            assert!((cos - expected_cos).abs() < 1e-9, "cos {turns}");
        }
    }

    #[test]
    fn isqrt_rounds_down_around_squares() {
        for root in (0..70_000usize).chain([65_535, 65_536, 92_681]) {
            let square = root * root;
            assert_eq!(isqrt(square), root);
            assert_eq!(isqrt(square + 2 * root), root, "below {}²", root + 1);
        }
    }

    #[test]
    fn every_layout_fits_in_the_view() {
        for layout in LAYOUTS {
            // Round layouts size dots for many numbers, so a handful of huge dots spill over.
            let sizes: &[usize] = if CELL_LAYOUTS.contains(&layout) {
                &[2, 3, 10, 99, 1000, 10_007]
            } else {
                &[99, 1000, 10_007]
            };
            for &n in sizes {
                let geometry = Geometry::new(layout, n);
                for i in 2..=n {
                    for coordinate in geometry.position(i) {
                        assert!(
                            coordinate - geometry.radius >= 0.0
                                && coordinate + geometry.radius <= RES,
                            "{layout:?} n={n} i={i}: {coordinate}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn parameterized_layouts_fit_at_their_supported_extremes() {
        for n in [99, 1000, 10_007] {
            for (layout, values) in [
                (Layout::Sacks, &[0.05, 0.5, 1.0, 4.0][..]),
                (Layout::Sunflower, &[0.0, GOLDEN_TURNS, 0.5][..]),
                (Layout::Polar, &[0.001, 1.0, std::f64::consts::PI][..]),
            ] {
                for &value in values {
                    let geometry =
                        Geometry::with_parameter(layout, n, LayoutParameter::new(layout, n, value));
                    for i in 2..=n {
                        for coordinate in geometry.position(i) {
                            assert!(
                                coordinate - geometry.radius >= 0.0
                                    && coordinate + geometry.radius <= RES,
                                "{layout:?} n={n} parameter={value} i={i}: {coordinate}"
                            );
                        }
                    }
                }
            }
        }
        for (layout, modulus) in [(Layout::Grid6, 6), (Layout::Grid30, 30)] {
            for n in [99, 1000, 10_007] {
                let max_width =
                    modulus * (4.0 * (n as f64).sqrt() / modulus as f64).ceil() as usize;
                let widths = [
                    modulus,
                    modulus * ((n as f64).sqrt() / modulus as f64).round() as usize,
                    max_width,
                ];
                for width in widths {
                    let geometry = Geometry::with_parameter(
                        layout,
                        n,
                        LayoutParameter::new(layout, n, width as f64),
                    );
                    for i in 2..=n {
                        for coordinate in geometry.position(i) {
                            assert!(
                                coordinate - geometry.radius >= 0.0
                                    && coordinate + geometry.radius <= RES,
                                "{layout:?} n={n} width={width} i={i}: {coordinate}"
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn default_parameters_preserve_legacy_positions() {
        for layout in LAYOUTS {
            let n = 10_007;
            let geometry = Geometry::new(layout, n);
            let legacy_width = match layout {
                Layout::Grid6 => 6 * ((n as f64).sqrt() / 6.0).round() as usize,
                Layout::Grid30 => 30 * ((n as f64).sqrt() / 30.0).round() as usize,
                _ => 0,
            };
            for i in [2, 3, 7, 41, 101, n] {
                let place = match layout {
                    Layout::Sacks => {
                        let r = (i as f64).sqrt();
                        around(r, r)
                    }
                    Layout::Sunflower => {
                        around((i as f64).sqrt(), (i as f64 * GOLDEN_TURNS).fract())
                    }
                    Layout::Polar => around(i as f64, i as f64 / TAU),
                    Layout::Ulam => ulam(i),
                    Layout::Klauber => {
                        let row = isqrt(i - 1);
                        [(i - row * row - 1) as f64 - row as f64, row as f64]
                    }
                    Layout::Hexagon => hexagon(i),
                    Layout::Grid6 | Layout::Grid30 => {
                        [(i % legacy_width) as f64, (i / legacy_width) as f64]
                    }
                };
                let (scale, center) = match layout {
                    Layout::Sacks | Layout::Sunflower => {
                        ((RES / 2.2) / ((n as f64).sqrt() + 1.0), [0.0; 2])
                    }
                    Layout::Polar => ((RES / 2.2) / n as f64, [0.0; 2]),
                    Layout::Ulam => (SPAN / (2 * ulam_ring(n) + 1) as f64, [0.0; 2]),
                    Layout::Klauber => {
                        let row = isqrt(n - 1);
                        (SPAN / (2 * row + 1) as f64, [0.0, row as f64 / 2.0])
                    }
                    Layout::Hexagon => (SPAN / (2 * hex_ring(n) + 1) as f64, [0.0; 2]),
                    Layout::Grid6 | Layout::Grid30 => {
                        let rows = n / legacy_width + 1;
                        (
                            SPAN / legacy_width.max(rows) as f64,
                            [(legacy_width - 1) as f64 / 2.0, (rows - 1) as f64 / 2.0],
                        )
                    }
                };
                let origin = [RES / 2.0 - center[0] * scale, RES / 2.0 - center[1] * scale];
                assert_eq!(
                    geometry.position(i),
                    [place[0] * scale + origin[0], place[1] * scale + origin[1]],
                    "{layout:?} i={i}"
                );
            }
        }
    }

    #[test]
    fn cell_layouts_give_every_number_its_own_cell() {
        for layout in CELL_LAYOUTS {
            let geometry = Geometry::new(layout, 5000);
            let mut cells: Vec<_> = (2..=5000)
                .map(|i| geometry.place(i).map(|c| (c * 2.0).round() as i64))
                .collect();
            cells.sort_unstable();
            cells.dedup();
            assert_eq!(cells.len(), 4999, "{layout:?}");
        }
    }

    #[test]
    fn square_and_hex_spirals_step_to_a_neighboring_cell() {
        for layout in [Layout::Ulam, Layout::Hexagon] {
            let geometry = Geometry::new(layout, 5000);
            for i in 1..5000 {
                let [a, b] = [geometry.place(i), geometry.place(i + 1)];
                let distance = (a[0] - b[0]).hypot(a[1] - b[1]);
                assert!((distance - 1.0).abs() < 1e-9, "{layout:?} {i}: {distance}");
            }
        }
    }

    #[test]
    fn ulam_starts_right_then_turns_counterclockwise() {
        let geometry = Geometry::new(Layout::Ulam, 10);
        let cells: Vec<_> = (1..=10).map(|i| geometry.place(i)).collect();
        assert_eq!(
            cells,
            [
                [0.0, 0.0],
                [1.0, 0.0],
                [1.0, -1.0],
                [0.0, -1.0],
                [-1.0, -1.0],
                [-1.0, 0.0],
                [-1.0, 1.0],
                [0.0, 1.0],
                [1.0, 1.0],
                [2.0, 1.0],
            ]
        );
    }

    #[test]
    fn klauber_rows_end_in_squares_around_a_middle_column() {
        let geometry = Geometry::new(Layout::Klauber, 10_000);
        for row in 1..100usize {
            let square = (row + 1) * (row + 1);
            assert_eq!(geometry.place(square), [row as f64, row as f64]);
            assert_eq!(geometry.place(square - row), [0.0, row as f64]);
        }
    }

    #[test]
    fn grid_columns_hold_one_remainder_each() {
        for (layout, modulus) in [(Layout::Grid6, 6), (Layout::Grid30, 30)] {
            for n in [10, 1000, 1_000_000] {
                let geometry = Geometry::new(layout, n);
                assert_eq!(geometry.width % modulus, 0);
                let rows = n / geometry.width + 1;
                assert!(geometry.width.abs_diff(rows) <= modulus, "{layout:?} n={n}");
                for width in [modulus, 2 * modulus, geometry.width] {
                    let custom = Geometry::with_parameter(
                        layout,
                        n,
                        LayoutParameter::new(layout, n, width as f64),
                    );
                    let column = |i| custom.place(i)[0] as usize % modulus;
                    assert!(
                        (2..n.min(5000)).all(|i| column(i) == i % modulus),
                        "{layout:?} n={n} width={width}"
                    );
                }
            }
        }
    }
}
