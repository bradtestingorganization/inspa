// ESLint flat config for the whole monorepo (run from product/: `npm run lint`).
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import inspa from "./scripts/eslint-boundaries.mjs";

// Imports that crossed a package boundary when the boundary rule landed (#5). Each is `{ file, import }`, the import
// exactly as written. Only remove entries: a new crossing import fails lint, and scripts/eslint-boundaries.test.mjs
// fails on an entry whose import is gone. Owners: e2e specs belong to their feature's lane, the rest to engine.
const BOUNDARY_ALLOW = [
  // e2e specs drive the CLI's proxy and MCP selection tool directly; `inspa` exports neither.
  { file: "e2e/proxy-hmr.spec.ts", import: "../packages/cli/src/proxy/index" },
  { file: "e2e/proxy-webpack-hmr.spec.ts", import: "../packages/cli/src/proxy/index" },
  { file: "e2e/runtime-source.spec.ts", import: "../packages/cli/src/proxy/index" },
  { file: "e2e/selection-agent-loop.spec.ts", import: "../packages/cli/src/mcp/tools/selection" },
  { file: "e2e/selection-stale-page.spec.ts", import: "../packages/cli/src/mcp/tools/selection" },
  { file: "e2e/selection-sync.spec.ts", import: "../packages/cli/src/mcp/tools/selection" },
  // The demo app's unit tests stamp JSX from source so they run without a build (`@inspa/vite-plugin/transform`
  // resolves to dist/).
  { file: "examples/invoices/vitest.config.ts", import: "../../packages/vite-plugin/src/transform.js" },
  // Tests from inplace that cross between the proxy (cli) and the overlay's runtime source (vite-plugin), which
  // share code neither package exports. They go away when @inspa/overlay and @inspa/daemon are split out.
  { file: "packages/cli/src/mcp/server.test.ts", import: "../../../vite-plugin/src/transform.js" },
  {
    file: "packages/cli/src/proxy/react19/react19.test.ts",
    import: "../../../../vite-plugin/src/overlay/runtime-source/react19/capture.js",
  },
  {
    file: "packages/cli/src/proxy/webpack-runtime.test.ts",
    import: "../../../vite-plugin/src/overlay/runtime-source/bundled.js",
  },
  {
    file: "packages/cli/src/proxy/webpack-runtime.test.ts",
    import: "../../../vite-plugin/src/overlay/runtime-source/react19/capture.js",
  },
  { file: "packages/cli/test/components-api.integration.test.ts", import: "../../vite-plugin/src/transform.js" },
  { file: "packages/core/src/source-resolve.test.ts", import: "../../vite-plugin/src/overlay/runtime-source/hash.js" },
  {
    file: "packages/vite-plugin/src/overlay/runtime-source/react19/arguments.test.ts",
    import: "../../../../../cli/src/proxy/react19/runtime-uses.js",
  },
  {
    file: "packages/vite-plugin/src/overlay/runtime-source/react19/engines.test.ts",
    import: "../../../../../cli/src/proxy/react19/runtime-uses.js",
  },
  // Checks the plugin's token themes against core's; @inspa/core does not export token-themes.
  { file: "packages/vite-plugin/test/token-themes-parity.test.ts", import: "../../core/src/token-themes.js" },
];

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.inspa/**",
      "**/.worktrees/**",
      "**/test-results/**",
      "**/playwright-report/**",
      "**/test/fixtures/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
    },
  },
  // Packages import only each other's public entry points (#5, scripts/eslint-boundaries.mjs).
  {
    plugins: { inspa },
    rules: { "inspa/package-boundaries": ["error", { allow: BOUNDARY_ALLOW }] },
  },
);
