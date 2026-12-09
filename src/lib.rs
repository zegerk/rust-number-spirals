use wasm_bindgen::prelude::*;

mod colors;
mod export;
mod layout;
mod raster;
use colors::PRIME_STYLES;
pub use colors::{palette, Scheme};
pub use export::svg_shapes;
pub use layout::{auto_shape, fills_cells, Layout, Shape};
use layout::{Geometry, LayoutParameter};
pub use raster::{Points, Raster};

// The WebAssembly memory, for views of Points and Raster::image without a copy.
#[wasm_bindgen]
pub fn wasm_memory() -> JsValue {
    wasm_bindgen::memory()
}

// Count distinct prime factors, except that a pure prime power uses its exponent.
fn factor_counts(limit: usize) -> Vec<u8> {
    let mut counts = vec![0; limit + 1];
    for prime in 2..=limit {
        if counts[prime] != 0 {
            continue;
        }
        for count in counts[prime..].iter_mut().step_by(prime) {
            *count += 1;
        }
        let mut power = prime;
        let mut exponent = 1;
        while let Some(next) = power.checked_mul(prime).filter(|&p| p <= limit) {
            exponent += 1;
            counts[next] = exponent;
            power = next;
        }
    }
    counts
}

const MERSENNE: usize = 1;
const TWIN: usize = 2;
const GERMAIN: usize = 4;
const SAFE: usize = 8;
const COUSIN: usize = 16;
const BALANCED: usize = 32;
const SIX_APART: usize = 64;
const EMIRP: usize = 128;

fn is_emirp(i: usize, counts: &[u8]) -> bool {
    let mut digits = i;
    let mut reversed = 0u64; // A reversed u32 can exceed the WASM address range.
    while digits != 0 {
        reversed = reversed * 10 + (digits % 10) as u64;
        digits /= 10;
    }
    if reversed == i as u64 {
        return false;
    }
    if reversed < counts.len() as u64 {
        return counts[reversed as usize] == 1;
    }
    // The reversal may exceed the sieve, but its possible prime factors up to sqrt(reversed) do not.
    (2..=reversed.isqrt() as usize).all(|p| counts[p] != 1 || !reversed.is_multiple_of(p as u64))
}

fn prime_flags(i: usize, counts: &[u8]) -> usize {
    let mut flags = 0;
    let has_partner =
        |gap: usize| counts.get(i + gap) == Some(&1) || (i >= gap && counts[i - gap] == 1);
    if (i + 1).is_power_of_two() {
        flags |= MERSENNE;
    }
    if has_partner(2) {
        flags |= TWIN;
    }
    if counts[2 * i + 1] == 1 {
        flags |= GERMAIN;
    }
    if counts[(i - 1) / 2] == 1 {
        flags |= SAFE;
    }
    if has_partner(4) {
        flags |= COUSIN;
    }
    if has_partner(6) {
        flags |= SIX_APART;
    }
    if is_emirp(i, counts) {
        flags |= EMIRP;
    }
    let previous_prime = (2..i).rev().find(|&candidate| counts[candidate] == 1);
    let next_prime = (i + 1..counts.len()).find(|&candidate| counts[candidate] == 1);
    if let (Some(previous), Some(next)) = (previous_prime, next_prime) {
        if previous + next == 2 * i {
            flags |= BALANCED;
        }
    }
    flags
}

// Everything after the number in a dot's element is shared by dots with the same properties and
// shape. The fill is the classic light color for standalone SVG; the page recolors dots through
// their color-<key> class. `size` holds the shape's size attributes.
fn dot_suffix(divisors: u8, flags: usize, size: &str) -> String {
    let prime = divisors == 1;
    let mersenne = flags & MERSENNE != 0;
    let twin = flags & TWIN != 0;
    let germain = flags & GERMAIN != 0;
    let safe = flags & SAFE != 0;
    let cousin = flags & COUSIN != 0;
    let balanced = flags & BALANCED != 0;
    let six_apart = flags & SIX_APART != 0;
    let emirp = flags & EMIRP != 0;
    let other_prime = prime && flags == 0;
    let color = u32::from_be_bytes(colors::classic(divisors, flags));
    let kind = if prime { "prime" } else { "composite" };
    let key = format!("color-{}", colors::key(flags as u8, divisors));
    let classes = [
        "spiral-number",
        kind,
        if other_prime { "other-prime" } else { "" },
        if mersenne { "mersenne" } else { "" },
        if twin { "twin" } else { "" },
        if germain { "germain" } else { "" },
        if safe { "safe" } else { "" },
        if cousin { "cousin" } else { "" },
        if balanced { "balanced" } else { "" },
        if six_apart { "six-apart" } else { "" },
        if emirp { "emirp" } else { "" },
        &key,
    ]
    .into_iter()
    .filter(|class| !class.is_empty())
    .collect::<Vec<_>>()
    .join(" ");
    let data = format!(
        r#","divisors":{divisors},"is_prime":{prime},"is_mersenne":{mersenne},"is_twin":{twin},"is_germain":{germain},"is_safe":{safe},"is_cousin":{cousin},"is_balanced":{balanced},"is_six_apart":{six_apart},"is_emirp":{emirp}}}"#
    );
    format!(
        r##"{data}' class="{classes}" fill="#{color:08x}" onclick="handleCircleClick(evt)"{size}/>
</g>"##
    )
}

const ROOT: &str = r#"<svg id="prime-numbers-svg" overflow="auto" viewBox="0 0 4096 4096" xmlns="http://www.w3.org/2000/svg""#;
const RES: f64 = 4096.0;

struct Dot {
    x: f64,
    y: f64,
    number: usize,
    divisors: u8,
    flags: usize,
}

#[wasm_bindgen]
pub struct Spiral {
    counts: Vec<u8>,
    geometry: Geometry,
    shape: Shape,
    // The drawn radius: the layout's radius times the size.
    half: f64,
    // Size attributes of every element, and for hexagons the path after its top corner.
    size_attributes: String,
    hexagon_path: String,
    prime_suffixes: [Option<String>; PRIME_STYLES],
    composite_suffixes: Vec<String>,
    n: usize,
    next: usize,
    primes: bool,
    remaining: usize,
}

#[wasm_bindgen]
impl Spiral {
    // `size` scales the layout's radius; at 1 the shapes of cell layouts touch. `parameter`
    // uses turns for Sacks/Sunflower, radians for Polar, and columns for grids (0 means auto).
    #[wasm_bindgen(constructor)]
    pub fn new(n: u32, layout: Layout, shape: Shape, size: f64, parameter: f64) -> Self {
        let n = n as usize;
        // Germain and next-prime classifications read up to 2*n + 1, inclusive.
        let len = n
            .checked_mul(2)
            .and_then(|v| v.checked_add(2))
            .expect("sieve size overflow");
        let geometry =
            Geometry::with_parameter(layout, n, LayoutParameter::new(layout, n, parameter));
        let half = geometry.radius * size;
        // A pointy-top hexagon's half height is its circumradius, 2 / √3 times the apothem.
        let corner = half * 2.0 / 3f64.sqrt();
        let size_attributes = match shape {
            Shape::Dot => format!(r#" r="{half}""#),
            Shape::Square => format!(r#" width="{}" height="{}""#, 2.0 * half, 2.0 * half),
            Shape::Hexagon => String::new(),
        };
        let edge = corner / 2.0;
        Self {
            counts: factor_counts(len - 1),
            geometry,
            shape,
            half,
            hexagon_path: format!(
                "l{half} {edge}v{corner}l{} {edge}l{} {}v{}z",
                -half, -half, -edge, -corner
            ),
            composite_suffixes: (2..=n.max(1).ilog2() as u8)
                .map(|divisors| dot_suffix(divisors, 0, &size_attributes))
                .collect(),
            size_attributes,
            prime_suffixes: std::array::from_fn(|_| None),
            n,
            next: 2,
            primes: false,
            remaining: n.saturating_sub(1),
        }
    }

    #[wasm_bindgen(getter)]
    pub fn remaining(&self) -> usize {
        self.remaining
    }

    // The layout's radius, before `size`.
    #[wasm_bindgen(getter)]
    pub fn radius(&self) -> f64 {
        self.geometry.radius
    }

    // Append canvas records: f32 x/y, u32 number, [prime flags, divisors, 0, 0].
    // All eight flag bits are available; the divisor count distinguishes primes from composites.
    pub fn next_points(&mut self, points: &mut Points, max_dots: usize) {
        let count = max_dots.min(self.remaining);
        points.words.reserve(count * raster::WORDS);
        for _ in 0..count {
            let dot = self.next_dot();
            points.words.extend_from_slice(&[
                (dot.x as f32).to_bits(),
                (dot.y as f32).to_bits(),
                dot.number as u32,
                u32::from_le_bytes([dot.flags as u8, dot.divisors, 0, 0]),
            ]);
        }
    }

    // Consecutive prime gap segments: x1, y1, flags1, x2, y2, flags2, gap.
    pub fn prime_gaps(&self) -> Vec<f32> {
        let mut gaps = Vec::new();
        let mut previous = None;
        for number in 2..=self.n {
            if self.counts[number] != 1 {
                continue;
            }
            let [x, y] = self.geometry.position(number).map(|value| value as f32);
            let flags = prime_flags(number, &self.counts) as f32;
            if let Some((previous_number, previous_x, previous_y, previous_flags)) = previous {
                gaps.extend_from_slice(&[
                    previous_x,
                    previous_y,
                    previous_flags,
                    x,
                    y,
                    flags,
                    (number - previous_number) as f32,
                ]);
            }
            previous = Some((number, x, y, flags));
        }
        gaps
    }

    pub fn next_batch(&mut self, max_dots: usize) -> String {
        let count = max_dots.min(self.remaining);
        let mut svg = String::with_capacity(count.checked_mul(320).expect("SVG size overflow"));
        self.append_dots(&mut svg, count);
        svg
    }
}

impl Spiral {
    #[cfg(test)]
    fn new_default(n: u32, layout: Layout, shape: Shape, size: f64) -> Self {
        Self::new(
            n,
            layout,
            shape,
            size,
            LayoutParameter::default_value(layout),
        )
    }
}

impl Spiral {
    fn next_dot(&mut self) -> Dot {
        loop {
            // SVG uses document order for stacking: resume with primes after composites.
            if self.next > self.n {
                self.primes = true;
                self.next = 2;
            }
            let i = self.next;
            self.next += 1;
            let divisors = self.counts[i];
            if (divisors == 1) != self.primes {
                continue;
            }
            let [x, y] = self.geometry.position(i);
            self.remaining -= 1;
            return Dot {
                x,
                y,
                number: i,
                divisors,
                flags: if self.primes {
                    prime_flags(i, &self.counts)
                } else {
                    0
                },
            };
        }
    }

    fn append_dots(&mut self, svg: &mut String, count: usize) {
        let mut coord = zmij::Buffer::new();
        let mut number = itoa::Buffer::new();
        let corner = self.half * 2.0 / 3f64.sqrt();
        for _ in 0..count {
            let dot = self.next_dot();
            let suffix = if dot.divisors == 1 {
                self.prime_suffixes[dot.flags]
                    .get_or_insert_with(|| dot_suffix(1, dot.flags, &self.size_attributes))
            } else {
                &self.composite_suffixes[(dot.divisors - 2) as usize]
            };
            match self.shape {
                Shape::Dot => {
                    svg.push_str("\n<g>\n<circle cx=\"");
                    svg.push_str(coord.format_finite(dot.x));
                    svg.push_str("\" cy=\"");
                    svg.push_str(coord.format_finite(dot.y));
                }
                Shape::Square => {
                    svg.push_str("\n<g>\n<rect x=\"");
                    svg.push_str(coord.format_finite(dot.x - self.half));
                    svg.push_str("\" y=\"");
                    svg.push_str(coord.format_finite(dot.y - self.half));
                }
                Shape::Hexagon => {
                    svg.push_str("\n<g>\n<path d=\"M");
                    svg.push_str(coord.format_finite(dot.x));
                    svg.push(' ');
                    svg.push_str(coord.format_finite(dot.y - corner));
                    svg.push_str(&self.hexagon_path);
                }
            }
            svg.push_str("\" number-data='{\"number\":");
            svg.push_str(number.format(dot.number));
            svg.push_str(suffix);
        }
    }
}

#[wasm_bindgen]
pub fn generate_svg(n: u32, layout: Layout, shape: Shape, size: f64) -> String {
    generate_svg_with_parameter(
        n,
        layout,
        shape,
        size,
        LayoutParameter::default_value(layout),
    )
}

#[wasm_bindgen]
pub fn generate_svg_with_parameter(
    n: u32,
    layout: Layout,
    shape: Shape,
    size: f64,
    parameter: f64,
) -> String {
    if n < 2 {
        return format!("{ROOT}/>");
    }
    let mut svg = String::with_capacity((n as usize).checked_mul(320).expect("SVG size overflow"));
    let mut spiral = Spiral::new(n, layout, shape, size, parameter);
    svg.push_str(ROOT);
    svg.push('>');
    spiral.append_dots(&mut svg, spiral.remaining);
    svg.push_str("\n</svg>");
    svg
}

#[cfg(test)]
mod tests {
    use super::*;
    use roxmltree::Document;
    use serde_json::{json, Value};

    #[test]
    fn canvas_points_match_svg_geometry_color_and_metadata_in_draw_order() {
        let svg = generate_svg(32, Layout::Sacks, Shape::Dot, 1.0);
        let doc = Document::parse(&svg).unwrap();
        let mut spiral = Spiral::new_default(32, Layout::Sacks, Shape::Dot, 1.0);
        let mut points = Points::new(0);
        spiral.next_points(&mut points, 12);
        spiral.next_points(&mut points, 32);
        let words = points.words;
        assert_eq!(spiral.remaining(), 0);
        assert_eq!(words.len(), 31 * raster::WORDS);
        let classic = palette(Scheme::Classic, false, &[]);
        for (circle, dot) in doc
            .descendants()
            .filter(|n| n.has_tag_name("circle"))
            .zip(words.as_chunks::<{ raster::WORDS }>().0)
        {
            let data: Value =
                serde_json::from_str(circle.attribute("number-data").unwrap()).unwrap();
            assert_eq!(data["number"], dot[2]);
            assert_eq!(data["divisors"], dot[3] >> 8);
            let style = dot[3] & 255;
            assert_eq!(data["is_prime"], dot[3] >> 8 == 1);
            for (key, bit) in [
                ("is_mersenne", 1),
                ("is_twin", 2),
                ("is_germain", 4),
                ("is_safe", 8),
                ("is_cousin", 16),
                ("is_balanced", 32),
                ("is_six_apart", 64),
                ("is_emirp", 128),
            ] {
                assert_eq!(data[key], style & bit != 0);
            }

            for (attr, bits) in [("cx", dot[0]), ("cy", dot[1])] {
                assert_eq!(
                    circle.attribute(attr).unwrap().parse::<f32>().unwrap(),
                    f32::from_bits(bits)
                );
            }
            let key = colors::key(style as u8, (dot[3] >> 8) as u8);
            let class = format!("color-{key}");
            assert_eq!(
                circle.attribute("class").unwrap().split(' ').next_back(),
                Some(class.as_str())
            );
            let fill = format!("#{:08x}", classic[key].swap_bytes());
            assert_eq!(circle.attribute("fill"), Some(fill.as_str()));
        }
    }

    #[test]
    fn relayout_matches_fresh_points_without_changing_metadata_or_order() {
        for (layout, parameter) in [
            (Layout::Sacks, 2.0),
            (Layout::Sunflower, 0.5),
            (Layout::Polar, std::f64::consts::PI),
            (Layout::Grid6, 42.0),
            (Layout::Grid30, 210.0),
        ] {
            let mut original = Spiral::new_default(2000, layout, Shape::Dot, 1.0);
            let mut points = Points::new(original.remaining());
            original.next_points(&mut points, original.remaining());
            let metadata: Vec<_> = points
                .words
                .as_chunks::<{ raster::WORDS }>()
                .0
                .iter()
                .map(|dot| [dot[2], dot[3]])
                .collect();

            points.relayout(2000, layout, parameter);

            let mut expected = Spiral::new(2000, layout, Shape::Dot, 1.0, parameter);
            let mut expected_points = Points::new(expected.remaining());
            expected.next_points(&mut expected_points, expected.remaining());
            assert_eq!(points.words, expected_points.words, "{layout:?}");
            assert_eq!(
                metadata,
                points
                    .words
                    .as_chunks::<{ raster::WORDS }>()
                    .0
                    .iter()
                    .map(|dot| [dot[2], dot[3]])
                    .collect::<Vec<_>>(),
                "{layout:?}"
            );
        }
    }

    #[test]
    fn relayout_with_default_parameter_keeps_position_bits() {
        for layout in [
            Layout::Sacks,
            Layout::Sunflower,
            Layout::Polar,
            Layout::Grid6,
            Layout::Grid30,
        ] {
            let mut spiral = Spiral::new_default(1000, layout, Shape::Dot, 1.0);
            let mut points = Points::new(spiral.remaining());
            spiral.next_points(&mut points, spiral.remaining());
            let before = points.words.clone();
            points.relayout(1000, layout, LayoutParameter::default_value(layout));
            assert_eq!(before, points.words, "{layout:?}");
        }
    }

    #[test]
    fn prime_gap_segments_join_successive_primes_in_number_order() {
        let spiral = Spiral::new_default(20, Layout::Sacks, Shape::Dot, 1.0);
        let gaps = spiral.prime_gaps();
        let primes = [2, 3, 5, 7, 11, 13, 17, 19];
        assert_eq!(gaps.len(), (primes.len() - 1) * 7);
        for (index, pair) in primes.windows(2).enumerate() {
            let segment = &gaps[index * 7..index * 7 + 7];
            let [x1, y1] = spiral.geometry.position(pair[0]).map(|value| value as f32);
            let [x2, y2] = spiral.geometry.position(pair[1]).map(|value| value as f32);
            assert_eq!(
                segment,
                [
                    x1,
                    y1,
                    prime_flags(pair[0], &spiral.counts) as f32,
                    x2,
                    y2,
                    prime_flags(pair[1], &spiral.counts) as f32,
                    (pair[1] - pair[0]) as f32,
                ]
            );
        }
    }

    #[test]
    fn batches_resume_across_layers_and_stop_at_the_last_dot() {
        let mut spiral = Spiral::new_default(8, Layout::Sacks, Shape::Dot, 1.0);
        let mut svg = format!("{ROOT}>");
        for expected in [5, 3, 1, 0] {
            let before = spiral.remaining();
            let batch = spiral.next_batch(2);
            assert_eq!(batch.matches("<circle ").count(), before - expected);
            svg.push_str(&batch);
            assert_eq!(spiral.remaining(), expected);
        }
        assert!(spiral.next_batch(2).is_empty());
        svg.push_str("\n</svg>");
        assert_eq!(svg, generate_svg(8, Layout::Sacks, Shape::Dot, 1.0));
        assert!(Spiral::new_default(1, Layout::Sacks, Shape::Dot, 1.0)
            .next_batch(2)
            .is_empty());
    }

    #[test]
    fn squares_and_hexagons_are_centered_on_the_canvas_points_at_their_size() {
        for (layout, shape, size) in [
            (Layout::Ulam, Shape::Square, 1.0),
            (Layout::Hexagon, Shape::Hexagon, 0.6),
        ] {
            let doc_text = generate_svg(40, layout, shape, size);
            let doc = Document::parse(&doc_text).unwrap();
            let mut spiral = Spiral::new_default(40, layout, shape, size);
            let half = spiral.radius() * size;
            let mut points = Points::new(0);
            spiral.next_points(&mut points, 40);
            let elements: Vec<_> = doc
                .descendants()
                .filter(|node| node.has_attribute("number-data"))
                .collect();
            assert_eq!(elements.len(), 39);
            for (element, dot) in elements
                .iter()
                .zip(points.words.as_chunks::<{ raster::WORDS }>().0)
            {
                let data: Value =
                    serde_json::from_str(element.attribute("number-data").unwrap()).unwrap();
                assert_eq!(data["number"], dot[2]);
                let value = |attr| element.attribute(attr).unwrap().parse::<f64>().unwrap();
                let center = if shape == Shape::Square {
                    assert_eq!(element.tag_name().name(), "rect");
                    assert!((value("width") - 2.0 * half).abs() < 1e-9);
                    assert!((value("height") - 2.0 * half).abs() < 1e-9);
                    [value("x") + half, value("y") + half]
                } else {
                    // The path starts at the top corner, then runs to the upper right one.
                    assert_eq!(element.tag_name().name(), "path");
                    let d = element.attribute("d").unwrap();
                    let (top, rest) = d[1..].split_once('l').unwrap();
                    assert!(rest.starts_with(&format!("{half} ")), "{d}");
                    let [x, y] = [0, 1].map(|i| top.split(' ').nth(i).unwrap().parse::<f64>());
                    [x.unwrap(), y.unwrap() + half * 2.0 / 3f64.sqrt()]
                };
                for (got, bits) in center.into_iter().zip([dot[0], dot[1]]) {
                    let expected = f64::from(f32::from_bits(bits));
                    assert!((got - expected).abs() < 1e-3, "{shape:?} {}", dot[2]);
                }
            }
        }
    }

    #[test]
    fn prime_powers_use_exponents_but_mixed_factors_count_once() {
        let counts = factor_counts(64);
        for (n, expected) in [(7, 1), (12, 2), (27, 3), (30, 3), (36, 2), (64, 6)] {
            assert_eq!(counts[n], expected, "n={n}");
        }
    }

    #[test]
    fn circles_preserve_stacking_and_click_metadata() {
        let svg = generate_svg(5, Layout::Sacks, Shape::Dot, 1.0);
        let doc = Document::parse(&svg).unwrap();
        let circles: Vec<_> = doc
            .descendants()
            .filter(|n| n.has_tag_name("circle"))
            .collect();
        let data: Vec<Value> = circles
            .iter()
            .map(|circle| serde_json::from_str(circle.attribute("number-data").unwrap()).unwrap())
            .collect();
        let numbers: Vec<_> = data
            .iter()
            .map(|dot| dot["number"].as_u64().unwrap())
            .collect();
        assert_eq!(numbers, [4, 2, 3, 5]);
        assert_eq!(circles[0].attribute("fill"), Some("#8080803f"));
        assert_eq!(circles[3].attribute("fill"), Some("#d0c000ff"));
        assert_eq!(
            circles[3].attribute("onclick"),
            Some("handleCircleClick(evt)")
        );
        assert_eq!(
            circles[0].attribute("class"),
            Some("spiral-number composite color-258")
        );
        assert_eq!(
            circles[3].attribute("class"),
            Some("spiral-number prime twin germain safe balanced six-apart color-110")
        );
        assert_eq!(
            data[3],
            json!({
                "number": 5, "divisors": 1, "is_prime": true, "is_mersenne": false,
                "is_twin": true, "is_germain": true, "is_safe": true, "is_cousin": false,
                "is_balanced": true, "is_six_apart": true, "is_emirp": false
            })
        );
    }

    #[test]
    fn svg_distinguishes_untyped_primes_from_special_prime_types() {
        let svg = generate_svg(1_000, Layout::Sacks, Shape::Dot, 1.0);
        let doc = Document::parse(&svg).unwrap();
        let circles: Vec<_> = doc
            .descendants()
            .filter(|node| node.has_tag_name("circle"))
            .collect();
        let seven = circles
            .iter()
            .find(|circle| {
                let data: Value =
                    serde_json::from_str(circle.attribute("number-data").unwrap()).unwrap();
                data["number"] == 7
            })
            .unwrap();
        assert!(seven
            .attribute("class")
            .unwrap()
            .split(' ')
            .any(|c| c == "mersenne"));
        assert!(!seven
            .attribute("class")
            .unwrap()
            .split(' ')
            .any(|c| c == "other-prime"));

        let other_prime = circles
            .iter()
            .find(|circle| {
                let data: Value =
                    serde_json::from_str(circle.attribute("number-data").unwrap()).unwrap();
                data["is_prime"] == true
                    && [
                        "is_mersenne",
                        "is_twin",
                        "is_germain",
                        "is_safe",
                        "is_cousin",
                        "is_balanced",
                        "is_six_apart",
                        "is_emirp",
                    ]
                    .iter()
                    .all(|key| data[key] == false)
            })
            .unwrap();
        assert!(other_prime
            .attribute("class")
            .unwrap()
            .split(' ')
            .any(|class| class == "other-prime"));
    }

    #[test]
    fn prime_types_include_both_pair_members_and_adjacent_prime_balance() {
        let counts = factor_counts(121);
        for prime in [3, 7, 31] {
            assert_ne!(prime_flags(prime, &counts) & MERSENNE, 0, "p={prime}");
        }
        assert_eq!(prime_flags(5, &counts) & MERSENNE, 0);
        assert_ne!(prime_flags(7, &counts) & TWIN, 0);
        assert_ne!(prime_flags(11, &counts) & TWIN, 0);
        assert_ne!(prime_flags(7, &counts) & COUSIN, 0);
        assert_ne!(prime_flags(11, &counts) & COUSIN, 0);
        assert_eq!(prime_flags(2, &counts) & COUSIN, 0);
        assert_ne!(prime_flags(5, &counts) & BALANCED, 0);
        assert_ne!(prime_flags(53, &counts) & BALANCED, 0);
        assert_eq!(prime_flags(7, &counts) & BALANCED, 0);
    }

    #[test]
    fn six_apart_and_emirp_include_partners_outside_the_displayed_range() {
        for (p, six_apart, emirp) in [
            (2, false, false),
            (5, true, false),  // Only the higher partner (11).
            (29, true, false), // Only the lower partner (23).
            (13, true, true),  // 31 lies beyond even the sieve for n=13.
            (31, true, true),
            (19, true, false),  // 91 is composite and beyond the sieve.
            (101, true, false), // Palindromes aren't emirps.
        ] {
            let flags = prime_flags(p, &factor_counts(2 * p + 1));
            assert_eq!(flags & SIX_APART != 0, six_apart, "p={p}");
            assert_eq!(flags & EMIRP != 0, emirp, "p={p}");
        }
    }
}
