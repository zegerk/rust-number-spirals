# rust-number-spirals

Create SVG [prime number spirals](https://en.wikipedia.org/wiki/Ulam_spiral), ported the code from Python to Rust using chatGPT.

Demo: https://number-spirals.zeger.app/

## Build

You need [rustup](https://rustup.rs) (it installs the Rust version pinned in
`rust-toolchain.toml`), [wasm-pack](https://github.com/wasm-bindgen/wasm-pack)
and Node.js 22.15 or later. From `www`:

```sh
npm run build:wasm   # Rust to WebAssembly in ../pkg (release, locked)
npm ci
npm run build        # bundles the site into www/dist
npm start            # development server
```

CI runs these too, after `cargo fmt --check`,
`cargo clippy --locked --all-targets -- -D warnings` and
`cargo test --locked --release`.

The build writes `index.html` plus content-hashed scripts and WebAssembly under
`www/dist/assets/`, so a changed file always gets a new URL. `www/_headers`
lets browsers cache `/assets/*` for a year (`immutable`); `index.html` keeps the
Pages default of revalidating on every visit, so visitors pick up a new deploy
straight away.

The sidebar footer shows the version the page was built from: the `version` in
`Cargo.toml`, the short commit hash (with `-dirty` when tracked files had
uncommitted changes) and the commit date. To release a new version, bump
`version` in `Cargo.toml` and run `cargo check` so `Cargo.lock` follows (CI
builds with `--locked`).

## Compile

The Rust renderer sieves factor counts once and writes circles directly to the
SVG string. Composites are emitted before primes so primes stay visible where
dots overlap. Run `cargo test` to check the factor counts, SVG output, and
canvas rasterizer.

The browser builds the spiral in batches. The progress bar shows the percentage
of dots prepared, then switches to “Displaying spiral” while the view is fitted.
At 10,000 numbers and above, the viewer pans and zooms cached canvas layers
instead of moving one SVG element per dot. Prefiltered mip levels reduce
aliasing while zoomed out; after zooming in, it redraws visible dots at screen
resolution. Rust rasterizes these dots itself (`src/raster.rs`): exact-area
coverage tables per subpixel offset, a tiled premultiplied pixel buffer, and
box-filtered mip levels. Doing this in Rust instead of with canvas drawing
calls avoids GPU backends that overcover sub-pixel circles. Dot records and
finished pixels stay in WebAssembly memory; JavaScript reads them through
views, without copies, for painting, filters, and click details. Long work runs
in short tasks, so the page stays responsive.

The sidebar holds every control. Type a limit and press Enter or Generate, or
pick a 10k, 100k or 1M preset. The buttons at the bottom right zoom in, zoom
out and fit the spiral. Clicking a dot opens a details card with its divisor
count and prime types.
The Layers controls are independent: a prime with several types stays visible
while any matching type is enabled. **Other primes** controls only primes that
have none of the listed types.

The Layout menu places the numbers in different patterns. Changing it rebuilds
the picture, and the choice is remembered in local storage. A short note under
the menu says what to look for. `src/layout.rs` holds the position formulas:

- **Sacks spiral** (default): n at distance √n, turned √n full turns, so the
  squares line up on one ray.
- **Ulam square spiral**: 1 in the middle, winding outward on a square grid.
  Primes cluster on diagonals.
- **Sunflower**: n at distance √n, each number a golden angle further round.
- **Polar plot**: n at distance n and angle n radians. Primes form spiral arms
  near the middle and straight rays farther out.
- **Klauber triangle**: rows of 1, 3, 5, … numbers, each row ending on a
  square. Formulas such as n² + n + 41 run down vertical lines.
- **Hexagonal spiral**: the Ulam spiral on a hex grid.
- **Grid, mod 6** and **Grid, mod 30**: plain rows. The width is a multiple of
  6 or 30 close to √n, so the grid stays roughly square and each column holds
  one remainder. Primes above 3 (or 5) fill only the columns coprime to 6 (or
  30).

The page opens in dark mode by default; the sun/moon switch in the sidebar
header stores the choice in local storage. The Color scheme menu picks the dot
palette and is remembered too:

- **Classic**: the original blended colors. Dark mode inverts their lightness
  while keeping the hue, so primes stay bright against the dark background.
- **Prime types**: one color-blind-safe color per prime type. A prime that has
  several types shows the rarest: Mersenne, balanced, safe, Germain, cousin,
  then twin. Cousin primes have another prime 4 away; a balanced prime is the
  average of its nearest prime neighbors.
- **Divisor heatmap**: composites colored by factor count (2 to 6+), primes in
  one contrasting color.
- **Mono**: one ink color; composites are fainter with fewer factors.
- **Neon**: saturated prime colors over faint violet composites.

Every scheme except Classic has its own light and dark colors. `src/colors.rs`
holds the single palette: the canvas rasterizer reads it directly, and SVG
circles carry a `color-<key>` class styled from the same palette, so switching
recolors without regenerating. The swatches next to the layer toggles show the
current colors.

## Deploy

The site is the Cloudflare Pages project `number-spirals` (Direct Upload) in
the zeger.nl Cloudflare account. The workflow in
`.github/workflows/deploy.yml` builds and checks every pull request and push.
On `main` it then uploads `www/dist` with `scripts/deploy-pages.sh`, using the
`CLOUDFLARE_API_TOKEN` secret of the `production` environment. Last,
`scripts/smoke-test.sh` checks that the live site serves exactly the built
files, with immutable caching for `/assets/*` and none for the page itself.

To deploy by hand, create an API token limited to Account › Cloudflare Pages ›
Edit on the zeger.nl account, and put it in a `.env` file in the repository
root. Git ignores this file.

```sh
CLOUDFLARE_API_TOKEN=<token>
```

Then build and run `scripts/deploy-pages.sh`. The script refuses to run without
a token or with another account ID, so Wrangler never falls back to a global
login for a different account. Branches other than `main` become preview
deployments. To roll back, choose an earlier deployment in the Pages dashboard
and select Rollback.

# Reference

https://www.dcs.gla.ac.uk/~jhw/spirals/
https://numberspiral.com/index.html



![AI-AS Logo](https://github.com/pondevelopment/ai-as/raw/main/ai-as.svg)
[Co-authored with AI assistance.](https://github.com/pondevelopment/ai-as/blob/main/README.md)
