const path = require("path");

module.exports = {
  entry: "./src/index.jsx",
  output: { path: path.resolve(__dirname, "dist") },
  devServer: {
    hot: true,
    port: 9000,
  },
};
