const CopyWebpackPlugin = require("copy-webpack-plugin");
const path = require("path");

module.exports = (env, argv) => {
  const production = argv.mode !== "development";

  return {
    mode: production ? "production" : "development",
    entry: "./bootstrap.js",
    output: {
      path: path.resolve(__dirname, "dist"),
      filename: "bootstrap.js",
      // Removes chunks and .wasm files left over from earlier builds.
      clean: true,
    },
    devtool: production ? false : "eval-cheap-module-source-map",
    experiments: {
      asyncWebAssembly: true,
    },
    plugins: [new CopyWebpackPlugin({ patterns: ["index.html"] })],
    // The WebAssembly module is larger than webpack's default size budget.
    performance: { hints: false },
  };
};
