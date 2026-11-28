import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
// Imported from source so tests don't need @inspa/vite-plugin built first.
import { stampJsx } from "../../packages/vite-plugin/src/transform.js";

const root = path.dirname(fileURLToPath(import.meta.url));

/** Same stamping the real plugin does in dev, so tests can assert data-inspa-* on rendered elements. */
function stampForTests(): Plugin {
  return {
    name: "inspa-stamp-test",
    enforce: "pre",
    transform(code, id) {
      const file = id.split("?")[0]!;
      if (!file.endsWith(".tsx") || file.includes("node_modules") || file.endsWith(".test.tsx")) return null;
      const rel = path.relative(root, file).replace(/\\/g, "/");
      const result = stampJsx(code, rel, path.basename(file, ".tsx"), { sourceFile: file });
      return result ? { code: result.code, map: result.map } : null;
    },
  };
}

export default defineConfig({
  plugins: [stampForTests(), react()],
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts"],
  },
});
