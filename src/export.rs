use crate::colors::key;
use crate::layout::Shape;
use crate::raster::{is_hidden, Points, WORDS};
use wasm_bindgen::prelude::*;

// SVG elements for print, one per visible dot start..end. Page position = scale * spiral
// position + offset, as in Raster::draw, and `radius` is in page units too. Dots entirely
// outside `clip`, [left, top, right, bottom], are left out. Each element gets the class k<key>
// of its palette color, and `used` marks those keys, so the caller only has to style them.
// Coordinates are rounded to 1/100 of a unit: 3.5 µm when the unit is a point.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn svg_shapes(
    points: &Points,
    start: usize,
    end: usize,
    scale: f64,
    offset_x: f64,
    offset_y: f64,
    radius: f64,
    shape: Shape,
    hidden: u32,
    clip: &[f64],
    used: &mut [u8],
) -> String {
    let end = end.min(points.length());
    let words = &points.words[start.min(end) * WORDS..end * WORDS];
    let &[left, top, right, bottom] = clip else {
        panic!("clip needs left, top, right and bottom");
    };
    // A pointy-top hexagon's half height is its circumradius, 2 / √3 times the apothem.
    let corner = radius * 2.0 / 3f64.sqrt();
    let reach = if shape == Shape::Hexagon {
        corner
    } else {
        radius
    };
    let mut svg = String::with_capacity(words.len() / WORDS * 64);
    let mut digits = itoa::Buffer::new();
    let mut size = String::new();
    push_fixed(&mut size, &mut digits, radius);
    for dot in words.as_chunks::<WORDS>().0 {
        let x = f64::from(f32::from_bits(dot[0])) * scale + offset_x;
        let y = f64::from(f32::from_bits(dot[1])) * scale + offset_y;
        if x + reach <= left || y + reach <= top || x - reach >= right || y - reach >= bottom {
            continue;
        }
        let [flags, divisors, ..] = dot[3].to_le_bytes();
        if is_hidden(flags, divisors, hidden) {
            continue;
        }
        let key = key(flags, divisors);
        if let Some(mark) = used.get_mut(key) {
            *mark = 1;
        }
        svg.push_str(if shape == Shape::Dot {
            "<circle class=\"k"
        } else {
            "<path class=\"k"
        });
        svg.push_str(digits.format(key));
        // Neighbors round the same shared edges and corners, so tiles meet exactly.
        let mut path = |commands: &[(&str, f64)]| {
            svg.push_str("\" d=\"");
            for &(command, value) in commands {
                svg.push_str(command);
                push_fixed(&mut svg, &mut digits, value);
            }
            svg.push_str("z\"/>\n");
        };
        match shape {
            Shape::Dot => {
                svg.push_str("\" cx=\"");
                push_fixed(&mut svg, &mut digits, x);
                svg.push_str("\" cy=\"");
                push_fixed(&mut svg, &mut digits, y);
                svg.push_str("\" r=\"");
                svg.push_str(&size);
                svg.push_str("\"/>\n");
            }
            Shape::Square => path(&[
                ("M", x - radius),
                (" ", y - radius),
                ("H", x + radius),
                ("V", y + radius),
                ("H", x - radius),
            ]),
            Shape::Hexagon => path(&[
                ("M", x),
                (" ", y - corner),
                ("L", x + radius),
                (" ", y - corner / 2.0),
                ("V", y + corner / 2.0),
                ("L", x),
                (" ", y + corner),
                ("L", x - radius),
                (" ", y + corner / 2.0),
                ("V", y - corner / 2.0),
            ]),
        }
    }
    svg
}

// Fixed point with up to two decimals and no trailing zeros.
fn push_fixed(svg: &mut String, digits: &mut itoa::Buffer, value: f64) {
    let hundredths = (value * 100.0).round() as i64;
    if hundredths < 0 {
        svg.push('-');
    }
    let hundredths = hundredths.unsigned_abs();
    svg.push_str(digits.format(hundredths / 100));
    let (tenths, last) = ((hundredths / 10 % 10) as u8, (hundredths % 10) as u8);
    if tenths != 0 || last != 0 {
        svg.push('.');
        svg.push(char::from(b'0' + tenths));
        if last != 0 {
            svg.push(char::from(b'0' + last));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::colors::KEYS;
    use roxmltree::Document;

    fn points(dots: &[(f32, f32, u8, u8)]) -> Points {
        let mut points = Points::new(dots.len());
        for &(x, y, flags, divisors) in dots {
            points.words.extend_from_slice(&[
                x.to_bits(),
                y.to_bits(),
                0,
                u32::from_le_bytes([flags, divisors, 0, 0]),
            ]);
        }
        points
    }

    fn fixed(value: f64) -> String {
        let mut text = String::new();
        push_fixed(&mut text, &mut itoa::Buffer::new(), value);
        text
    }

    #[test]
    fn fixed_point_rounds_to_hundredths_without_trailing_zeros() {
        let cases = [
            (0.0, "0"),
            (-0.001, "0"),
            (1.5, "1.5"),
            (2.005_1, "2.01"),
            (-3.256, "-3.26"),
            (10.1, "10.1"),
            (1234.999, "1235"),
            (0.04, "0.04"),
        ];
        for (value, text) in cases {
            assert_eq!(fixed(value), text, "{value}");
        }
    }

    #[test]
    fn svg_shapes_keep_visible_dots_inside_the_clip() {
        // A composite, a twin prime, a prime without types and one far outside the clip.
        let points = points(&[
            (10.0, 10.0, 0, 3),
            (20.0, 10.0, 2, 1),
            (30.0, 10.0, 0, 1),
            (500.0, 10.0, 2, 1),
        ]);
        let mut used = vec![0; KEYS];
        let svg = svg_shapes(
            &points,
            0,
            4,
            2.0,
            5.0,
            -10.0,
            1.25,
            Shape::Dot,
            1 << 9,
            &[0.0, 0.0, 100.0, 100.0],
            &mut used,
        );
        let svg = format!("<svg>{svg}</svg>");
        let document = Document::parse(&svg).unwrap();
        let circles: Vec<_> = document
            .root_element()
            .children()
            .filter(|node| node.is_element())
            .map(|node| {
                ["class", "cx", "cy", "r"].map(|name| node.attribute(name).unwrap().to_string())
            })
            .collect();
        assert_eq!(
            circles,
            [["k2", "45", "10", "1.25"], ["k0", "65", "10", "1.25"]]
        );
        let marked: Vec<_> = (0..KEYS).filter(|&key| used[key] == 1).collect();
        assert_eq!(marked, [0, 2]);
    }

    #[test]
    fn svg_squares_and_hexagons_share_their_edges() {
        let points = points(&[(0.0, 0.0, 0, 1), (2.0, 0.0, 0, 1)]);
        let clip = [-10.0, -10.0, 10.0, 10.0];
        let square = svg_shapes(
            &points,
            0,
            2,
            1.0,
            0.0,
            0.0,
            1.0,
            Shape::Square,
            0,
            &clip,
            &mut [],
        );
        assert_eq!(
            square,
            "<path class=\"k0\" d=\"M-1 -1H1V1H-1z\"/>\n<path class=\"k0\" d=\"M1 -1H3V1H1z\"/>\n"
        );
        let hexagon = svg_shapes(
            &points,
            0,
            1,
            1.0,
            0.0,
            0.0,
            1.0,
            Shape::Hexagon,
            0,
            &clip,
            &mut [],
        );
        // Apothem 1, so the corners lie 2 / √3 = 1.1547 above and below the center.
        assert_eq!(
            hexagon,
            "<path class=\"k0\" d=\"M0 -1.15L1 -0.58V0.58L0 1.15L-1 0.58V-0.58z\"/>\n"
        );
        // The right side of the first hexagon is the left side of the next one.
        let next = svg_shapes(
            &points,
            1,
            2,
            1.0,
            0.0,
            0.0,
            1.0,
            Shape::Hexagon,
            0,
            &clip,
            &mut [],
        );
        assert!(next.contains("L1 0.58V-0.58z"), "{next}");
    }
}
