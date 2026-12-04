use crate::{BALANCED, COUSIN, GERMAIN, MERSENNE, SAFE, TWIN};
use wasm_bindgen::prelude::*;

const PRIME_STYLES: usize = 64;
// Prime dots use six flag bits as style; 64 is outside their range and marks composites.
pub(crate) const COMPOSITE: u8 = PRIME_STYLES as u8;
// One color per prime style, then one per composite divisor count; see `key`.
const KEYS: usize = PRIME_STYLES + 256;

#[wasm_bindgen]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scheme {
    Classic,
    Categories,
    Heat,
    Mono,
    Neon,
}

pub(crate) fn key(style: u8, divisors: u8) -> usize {
    if style != COMPOSITE {
        usize::from(style)
    } else {
        PRIME_STYLES + usize::from(divisors)
    }
}

// RGBA for every key as little-endian u32, like ImageData. SVG circles get these colors through
// their color-<key> class and canvas layers through Raster::draw, so both always agree.
#[wasm_bindgen]
pub fn palette(scheme: Scheme, dark: bool) -> Vec<u32> {
    (0..KEYS)
        .map(|key| u32::from_le_bytes(color(scheme, key, dark)))
        .collect()
}

const fn rgb(hex: u32) -> [u8; 3] {
    [(hex >> 16) as u8, (hex >> 8) as u8, hex as u8]
}

// Tables are indexed by `dark as usize`, then by `rank` for prime types.
const CATEGORIES: [[[u8; 3]; 7]; 2] = [
    [
        rgb(0x0072b2),
        rgb(0x009e73),
        rgb(0x56b4e9),
        rgb(0xe69f00),
        rgb(0xd55e00),
        rgb(0x7b2dff),
        rgb(0xcc79a7),
    ],
    [
        rgb(0x56b4e9),
        rgb(0x009e73),
        rgb(0x00e5ff),
        rgb(0xf0e442),
        rgb(0xd55e00),
        rgb(0xb388ff),
        rgb(0xcc79a7),
    ],
];
const NEON: [[[u8; 3]; 7]; 2] = [
    [
        rgb(0x0097a7),
        rgb(0x2e9e00),
        rgb(0x00e5ff),
        rgb(0xc2009a),
        rgb(0xc77700),
        rgb(0xff4dff),
        rgb(0x111111),
    ],
    [
        rgb(0x00e5ff),
        rgb(0x39ff14),
        rgb(0x00a8cc),
        rgb(0xff2bd6),
        rgb(0xffe600),
        rgb(0xff79c6),
        rgb(0xffffff),
    ],
];
// Magma-like ramp for 2, 3, 4, 5 and 6+ factors, from near the background toward the text color.
const HEAT: [[[u8; 3]; 5]; 2] = [
    [
        rgb(0xfdd49e),
        rgb(0xfc8d59),
        rgb(0xd7301f),
        rgb(0x8c2981),
        rgb(0x3b0f70),
    ],
    [
        rgb(0x3b0f70),
        rgb(0x8c2981),
        rgb(0xde4968),
        rgb(0xfe9f6d),
        rgb(0xfcfdbf),
    ],
];
const HEAT_PRIME: [[u8; 3]; 2] = [rgb(0x0077b6), rgb(0x4cc9f0)];
// The page text color, see www/index.html.
const INK: [[u8; 3]; 2] = [rgb(0x000000), rgb(0xe8e8e8)];
const GRAY: [u8; 3] = rgb(0x808080);
const VIOLET: [u8; 3] = rgb(0x7b2dff);

pub(crate) fn color(scheme: Scheme, key: usize, dark: bool) -> [u8; 4] {
    let theme = usize::from(dark);
    if key < PRIME_STYLES {
        let rgb = match scheme {
            Scheme::Classic => return themed(classic(1, key), dark),
            Scheme::Categories => CATEGORIES[theme][rank(key)],
            Scheme::Heat => HEAT_PRIME[theme],
            Scheme::Mono => INK[theme],
            Scheme::Neon => NEON[theme][rank(key)],
        };
        return [rgb[0], rgb[1], rgb[2], 255];
    }
    // Composites have at least two factors.
    let divisors = (key - PRIME_STYLES).clamp(2, 255) as u8;
    let (rgb, alpha) = match scheme {
        Scheme::Classic => return themed(classic(divisors, 0), dark),
        Scheme::Categories => (GRAY, ramp(divisors, 16, 128)),
        Scheme::Heat => (HEAT[theme][usize::from(divisors.min(6) - 2)], 255),
        Scheme::Mono => (INK[theme], ramp(divisors, 16, 128)),
        Scheme::Neon => (VIOLET, ramp(divisors, 24, 192)),
    };
    [rgb[0], rgb[1], rgb[2], alpha]
}

fn ramp(divisors: u8, step: u8, max: u8) -> u8 {
    divisors.saturating_mul(step).min(max)
}

// Primes with several properties take the color of the rarest type.
fn rank(flags: usize) -> usize {
    const RAREST_FIRST: [usize; 6] = [MERSENNE, BALANCED, SAFE, GERMAIN, COUSIN, TWIN];
    RAREST_FIRST
        .iter()
        .position(|&flag| flags & flag != 0)
        .map_or(0, |i| RAREST_FIRST.len() - i)
}

// The original colors, also the fill of standalone SVG circles.
pub(crate) fn classic(divisors: u8, flags: usize) -> [u8; 4] {
    if divisors == 1 {
        [
            128 + 32 * ((flags & GERMAIN != 0) as u8 + (flags & SAFE != 0) as u8)
                + 16 * ((flags & COUSIN != 0) as u8 + (flags & BALANCED != 0) as u8),
            128 * (flags & TWIN != 0) as u8,
            128 * (flags & MERSENNE != 0) as u8,
            255,
        ]
    } else {
        [128, 128, 128, (32 * u32::from(divisors) - 1) as u8]
    }
}

// Dark mode inverts HSL lightness and keeps hue and saturation, so bright and dark dots swap roles
// with the background.
fn themed([r, g, b, a]: [u8; 4], dark: bool) -> [u8; 4] {
    if !dark {
        return [r, g, b, a];
    }
    let shift = 255 - i16::from(r.max(g).max(b)) - i16::from(r.min(g).min(b));
    let [r, g, b] = [r, g, b].map(|c| (i16::from(c) + shift) as u8);
    [r, g, b, a]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prime_types_get_distinct_colors_and_the_rarest_type_wins() {
        for scheme in [Scheme::Categories, Scheme::Neon] {
            for dark in [false, true] {
                let types = [0, TWIN, COUSIN, GERMAIN, SAFE, BALANCED, MERSENNE]
                    .map(|style| color(scheme, style, dark));
                for (i, a) in types.iter().enumerate() {
                    for b in &types[i + 1..] {
                        assert_ne!(a, b, "{scheme:?} dark {dark}");
                    }
                }
                for (flags, wins) in [
                    (MERSENNE | BALANCED | TWIN, MERSENNE),
                    (BALANCED | SAFE | TWIN, BALANCED),
                    (SAFE | GERMAIN | TWIN, SAFE),
                    (GERMAIN | COUSIN | TWIN, GERMAIN),
                    (COUSIN | TWIN, COUSIN),
                ] {
                    assert_eq!(color(scheme, flags, dark), color(scheme, wins, dark));
                }
            }
        }
    }
}
