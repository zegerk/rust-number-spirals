const CopyWebpackPlugin = require("copy-webpack-plugin");
const HtmlWebpackPlugin = require("html-webpack-plugin");
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const repository = "https://github.com/zegerk/rust-number-spirals";

const git = (...args) => {
  try {
    return execFileSync("git", args, {
      cwd: __dirname,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
};

// The version shown in the page footer: the crate version from Cargo.toml and
// the commit it was built from. The commit date rather than the build time
// keeps builds of the same commit byte-identical.
const buildVersion = () => {
  const cargo = fs.readFileSync(path.join(__dirname, "../Cargo.toml"), "utf8");
  const number = cargo.match(/^\[package\][^[]*?^version\s*=\s*"([^"]+)"/m)[1];
  const sha = git("rev-parse", "HEAD") || process.env.GITHUB_SHA || "";
  const dirty = git("status", "--porcelain", "--untracked-files=no") !== "";
  const short = sha ? sha.slice(0, 7) : "unknown";
  const commit = short + (sha && dirty ? "-dirty" : "");
  const date = git("log", "-1", "--format=%cs") || "";
  return {
    number,
    commit,
    date,
    url: sha ? `${repository}/commit/${sha}` : repository,
    title: `Version ${number}, built from commit ${short}${dirty ? " with local changes" : ""}`,
  };
};

module.exports = (env, argv) => {
  const production = argv.mode !== "development";
  // Content hashes give every changed file a new URL, so the hashed files can be
  // cached forever (see _headers) and only index.html has to be revalidated.
  const hash = production ? ".[contenthash]" : "";

  return {
    mode: production ? "production" : "development",
    entry: { bootstrap: "./bootstrap.js" },
    output: {
      path: path.resolve(__dirname, "dist"),
      filename: `assets/[name]${hash}.js`,
      chunkFilename: `assets/[id]${hash}.js`,
      webassemblyModuleFilename: "assets/[hash].module.wasm",
      // Absolute, so the scripts also load when the SPA fallback serves
      // index.html for a deeper path.
      publicPath: "/",
      // Removes chunks and .wasm files left over from earlier builds.
      clean: true,
    },
    devtool: production ? false : "eval-cheap-module-source-map",
    experiments: {
      asyncWebAssembly: true,
    },
    plugins: [
      new HtmlWebpackPlugin({
        template: "index.html",
        templateParameters: { version: buildVersion() },
        // webpack's own HTML minimizer also minifies the inline CSS and JS.
        minify: false,
      }),
      new CopyWebpackPlugin({ patterns: ["_headers"] }),
    ],
    // The WebAssembly module is larger than webpack's default size budget.
    performance: { hints: false },
  };
};
