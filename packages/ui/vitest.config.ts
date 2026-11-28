import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { protocolAlias } from "./protocolAlias.js";

export default defineConfig({
  plugins: [react()],
  resolve: { alias: protocolAlias },
  test: {
    name: "ui",
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    // The App.*.test.tsx suites render the whole app in jsdom and click through multi-step flows.
    // Alone the slowest take ~1-5s, but local CI shares the machine with other agents' suites
    // (load ~20 on 4 cores) and they crossed vitest's 5s default (#315). 30s matches the packages
    // project: far above their worst case under load and still catches a real hang.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Raises Testing Library's findBy*/waitFor budget from 1s (see the file for why).
    setupFiles: ["./src/test-setup.ts"],
    // Reuse one jsdom window per worker instead of building one per test file: building it (plus re-importing
    // React and the app) was ~60% of this project's time; `npx vitest run --project ui` went from 151s to 69s
    // on the shared 4-core CI box (#401). test-setup.ts resets the DOM, storage and stubbed globals per file.
    isolate: false,
  },
});
