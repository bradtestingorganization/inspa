// A hand-rolled webpack 5 setup as many older apps have one: babel-loader with the React and
// TypeScript presets, React Refresh in development, HtmlWebpackPlugin for the page.
// An ES module config (webpack-cli finds webpack.config.mjs).
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ReactRefreshWebpackPlugin from "@pmmmwh/react-refresh-webpack-plugin";
import HtmlWebpackPlugin from "html-webpack-plugin";

const here = dirname(fileURLToPath(import.meta.url));

export default (_env, argv) => {
  const dev = argv.mode !== "production";
  return {
    entry: "./src/main.tsx",
    output: { path: resolve(here, "dist"), filename: "[name].[contenthash].js", clean: true },
    devtool: dev ? "eval-cheap-module-source-map" : "source-map",
    resolve: { extensions: [".tsx", ".ts", ".js"] },
    module: {
      rules: [
        {
          test: /\.[jt]sx?$/,
          exclude: /node_modules/,
          use: {
            loader: "babel-loader",
            options: {
              presets: [
                ["@babel/preset-env", { targets: "defaults" }],
                ["@babel/preset-react", { runtime: "automatic", development: dev }],
                "@babel/preset-typescript",
              ],
              plugins: dev ? ["react-refresh/babel"] : [],
            },
          },
        },
        { test: /\.css$/, use: ["style-loader", "css-loader"] },
      ],
    },
    plugins: [new HtmlWebpackPlugin({ template: "index.html" }), dev && new ReactRefreshWebpackPlugin()].filter(Boolean),
    devServer: { hot: true, historyApiFallback: true },
  };
};
