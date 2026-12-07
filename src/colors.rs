use crate::{BALANCED, COUSIN, EMIRP, GERMAIN, MERSENNE, SAFE, SIX_APART, TWIN};
use wasm_bindgen::prelude::*;

pub(crate) const PRIME_STYLES: usize = 1 << u8::BITS;
// One color per prime style, then one per composite divisor count; see `key`.
pub(crate) const KEYS: usize = PRIME_STYLES + 256;

#[wasm_bindgen]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scheme {
    Classic,
    Categories,
    Heat,
    Mono,
    Neon,
    Rainbow,
    Viridis,
    Ocean,
    TypeCount,
}

pub(crate) fn key(flags: u8, divisors: u8) -> usize {
    if divisors == 1 {
        usize::from(flags)
    } else {
        PRIME_STYLES + usize::from(divisors)
    }
}

// RGBA for every key as little-endian u32, like ImageData. SVG circles get these colors through
// their color-<key> class and canvas layers through Raster::draw, so both always agree.
//
// `tuned` holds custom colors by the key of the Layers swatch they replace; 0 keeps the scheme
// color. A custom color keeps the scheme's alpha.
#[wasm_bindgen]
pub fn palette(scheme: Scheme, dark: bool, tuned: &[u32]) -> Vec<u32> {
    (0..KEYS)
        .map(|key| {
            let [r, g, b, a] = color(scheme, key, dark);
            let [r, g, b, _] = match tuned.get(swatch(key)) {
                Some(&rgba) if rgba != 0 => rgba.to_le_bytes(),
                _ => [r, g, b, a],
            };
            u32::from_le_bytes([r, g, b, a])
        })
        .collect()
}

// The swatch whose color a key follows: a prime its rarest type, a composite its factor count
// up to the 6-or-more swatch.
fn swatch(key: usize) -> usize {
    if key < PRIME_STYLES {
        rarest(key)
    } else {
        PRIME_STYLES + (key - PRIME_STYLES).clamp(2, 6)
    }
}

const fn rgb(hex: u32) -> [u8; 3] {
    [(hex >> 16) as u8, (hex >> 8) as u8, hex as u8]
}

// Tables are indexed by `dark as usize`, then by `rank` for prime types.
const CATEGORIES: [[[u8; 3]; 9]; 2] = [
    [
        rgb(0x0072b2),
        rgb(0x82552a),
        rgb(0x009e73),
        rgb(0x56b4e9),
        rgb(0xa51c4b),
        rgb(0xe69f00),
        rgb(0xd55e00),
        rgb(0x7b2dff),
        rgb(0xcc79a7),
    ],
    [
        rgb(0x56b4e9),
        rgb(0xe5c494),
        rgb(0x009e73),
        rgb(0x00e5ff),
        rgb(0xff738a),
        rgb(0xf0e442),
        rgb(0xd55e00),
        rgb(0xb388ff),
        rgb(0xcc79a7),
    ],
];
const NEON: [[[u8; 3]; 9]; 2] = [
    [
        rgb(0x0097a7),
        rgb(0x4942c4),
        rgb(0x2e9e00),
        rgb(0x00e5ff),
        rgb(0xc72d22),
        rgb(0xc2009a),
        rgb(0xc77700),
        rgb(0xff4dff),
        rgb(0x111111),
    ],
    [
        rgb(0x00e5ff),
        rgb(0x9592ff),
        rgb(0x39ff14),
        rgb(0x00a8cc),
        rgb(0xff613d),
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
// One hue per factor count, 2 to 6+, in both themes.
const RAINBOW: [[u8; 3]; 5] = [
    rgb(0xd1495b),
    rgb(0xedae49),
    rgb(0x66a182),
    rgb(0x2e86ab),
    rgb(0x8e6bbf),
];
// Viridis for 2 to 6+ factors, like HEAT running from near the background toward contrast.
const VIRIDIS: [[[u8; 3]; 5]; 2] = [
    [
        rgb(0xfde725),
        rgb(0x5ec962),
        rgb(0x21918c),
        rgb(0x3b528b),
        rgb(0x440154),
    ],
    [
        rgb(0x440154),
        rgb(0x3b528b),
        rgb(0x21918c),
        rgb(0x5ec962),
        rgb(0xfde725),
    ],
];
// Viridis has no reds, so red primes stand apart from every composite.
const VIRIDIS_PRIME: [[u8; 3]; 2] = [rgb(0xd62246), rgb(0xff6b81)];
const OCEAN: [[[u8; 3]; 5]; 2] = [
    [
        rgb(0xcfe8f3),
        rgb(0x9ccbe3),
        rgb(0x5fa2c9),
        rgb(0x2f74a8),
        rgb(0x0b4472),
    ],
    [
        rgb(0x123a5a),
        rgb(0x1d5f8a),
        rgb(0x2a86b0),
        rgb(0x49b0cf),
        rgb(0x9ee2f0),
    ],
];
const OCEAN_PRIME: [[u8; 3]; 2] = [rgb(0xe4572e), rgb(0xffb347)];
// Plasma for primes with 0, 1, 2, 3 and 4+ types; the rarest stand out most.
const TYPE_COUNT: [[[u8; 3]; 5]; 2] = [
    [
        rgb(0xfcce25),
        rgb(0xf2844b),
        rgb(0xcc4778),
        rgb(0x8f0da4),
        rgb(0x0d0887),
    ],
    [
        rgb(0x7e03a8),
        rgb(0xbf3984),
        rgb(0xec7853),
        rgb(0xfdb32f),
        rgb(0xf0f921),
    ],
];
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
            Scheme::Rainbow => INK[theme],
            Scheme::Viridis => VIRIDIS_PRIME[theme],
            Scheme::Ocean => OCEAN_PRIME[theme],
            Scheme::TypeCount => TYPE_COUNT[theme][(key.count_ones() as usize).min(4)],
        };
        return [rgb[0], rgb[1], rgb[2], 255];
    }
    // Composites have at least two factors.
    let divisors = (key - PRIME_STYLES).clamp(2, 255) as u8;
    let step = usize::from(divisors.min(6) - 2);
    let (rgb, alpha) = match scheme {
        Scheme::Classic => return themed(classic(divisors, 0), dark),
        Scheme::Categories => (GRAY, ramp(divisors, 16, 128)),
        Scheme::Heat => (HEAT[theme][step], 255),
        Scheme::Mono => (INK[theme], ramp(divisors, 16, 128)),
        Scheme::Neon => (VIOLET, ramp(divisors, 24, 192)),
        Scheme::Rainbow => (RAINBOW[step], 255),
        Scheme::Viridis => (VIRIDIS[theme][step], 255),
        Scheme::Ocean => (OCEAN[theme][step], 255),
        Scheme::TypeCount => (GRAY, ramp(divisors, 12, 60)),
    };
    [rgb[0], rgb[1], rgb[2], alpha]
}

fn ramp(divisors: u8, step: u8, max: u8) -> u8 {
    divisors.saturating_mul(step).min(max)
}

const RAREST_FIRST: [usize; 8] = [
    MERSENNE, BALANCED, SAFE, GERMAIN, EMIRP, COUSIN, TWIN, SIX_APART,
];

// The rarest type of a prime, or 0 for none.
fn rarest(flags: usize) -> usize {
    RAREST_FIRST
        .into_iter()
        .find(|&flag| flags & flag != 0)
        .unwrap_or(0)
}

// Primes with several properties take the color of the rarest type.
fn rank(flags: usize) -> usize {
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
            128 * (flags & TWIN != 0) as u8 + 64 * (flags & SIX_APART != 0) as u8,
            128 * (flags & MERSENNE != 0) as u8 + 64 * (flags & EMIRP != 0) as u8,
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
                let types = [
                    0, SIX_APART, TWIN, COUSIN, EMIRP, GERMAIN, SAFE, BALANCED, MERSENNE,
                ]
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
                    (TWIN | SIX_APART, TWIN),
                    (EMIRP | SIX_APART, EMIRP),
                ] {
                    assert_eq!(color(scheme, flags, dark), color(scheme, wins, dark));
                }
            }
        }
    }

    #[test]
    fn factor_count_schemes_give_each_count_up_to_six_its_own_color() {
        for scheme in [Scheme::Rainbow, Scheme::Viridis, Scheme::Ocean] {
            for dark in [false, true] {
                let mut colors = (2..=6)
                    .map(|divisors| color(scheme, key(0, divisors), dark))
                    .collect::<Vec<_>>();
                assert_eq!(color(scheme, key(0, 19), dark), colors[4]);
                colors.push(color(scheme, key(TWIN as u8, 1), dark));
                for (i, a) in colors.iter().enumerate() {
                    for b in &colors[i + 1..] {
                        assert_ne!(a, b, "{scheme:?} dark {dark}");
                    }
                }
            }
        }
    }

    #[test]
    fn tuned_colors_replace_their_swatch_color_and_keep_its_alpha() {
        let red = u32::from_le_bytes([255, 0, 0, 255]);
        let blue = u32::from_le_bytes([0, 0, 255, 255]);
        let mut tuned = vec![0; key(0, 7)];
        tuned[TWIN] = red;
        tuned[key(0, 6)] = blue;
        for scheme in [Scheme::Classic, Scheme::Categories, Scheme::Neon] {
            for dark in [false, true] {
                let plain = palette(scheme, dark, &[]);
                let custom = palette(scheme, dark, &tuned);
                for flags in [TWIN, TWIN | SIX_APART] {
                    assert_eq!(custom[flags], red, "{scheme:?} dark {dark}");
                }
                for flags in [0, SIX_APART, MERSENNE | TWIN] {
                    assert_eq!(custom[flags], plain[flags], "{scheme:?} dark {dark}");
                }
                for divisors in [6, 19] {
                    let k = key(0, divisors);
                    assert_eq!(custom[k] & 0xFF_FFFF, blue & 0xFF_FFFF);
                    assert_eq!(custom[k] >> 24, plain[k] >> 24);
                }
                assert_eq!(custom[key(0, 5)], plain[key(0, 5)]);
            }
        }
    }

    #[test]
    fn type_count_colors_primes_by_how_many_types_they_have() {
        for dark in [false, true] {
            let shade = |flags| color(Scheme::TypeCount, flags, dark);
            assert_eq!(shade(MERSENNE | EMIRP), shade(TWIN | SIX_APART));
            let levels = [
                0,
                SIX_APART,
                TWIN | SIX_APART,
                TWIN | COUSIN | SIX_APART,
                TWIN | GERMAIN | SAFE | BALANCED,
            ]
            .map(shade);
            for (i, a) in levels.iter().enumerate() {
                for b in &levels[i + 1..] {
                    assert_ne!(a, b, "dark {dark}");
                }
            }
            assert_eq!(
                shade(TWIN | GERMAIN | SAFE | BALANCED | SIX_APART),
                levels[4]
            );
        }
    }
}
