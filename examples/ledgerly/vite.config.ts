import react from "@vitejs/plugin-react";
import inspa from "@inspa/vite-plugin";
import { defineConfig, type Connect, type Plugin } from "vite";
import { invoices } from "./src/data/invoices.js";

/**
 * `GET /api/invoices` (#307): the fixtures as JSON, so the page loads them with fetch. Served by
 * the dev and preview servers, and written into builds as a static file for static hosts.
 */
function invoicesApi(): Plugin {
  const serve: Connect.NextHandleFunction = (req, res, next) => {
    if (req.method !== "GET" || (req.url ?? "").split("?")[0] !== "/api/invoices") return next();
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify(invoices));
  };
  return {
    name: "invoices-api",
    configureServer: (server) => void server.middlewares.use(serve),
    configurePreviewServer: (server) => void server.middlewares.use(serve),
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "api/invoices", source: JSON.stringify(invoices) });
    },
  };
}

export default defineConfig({
  // Data states (#291): `?state=empty|error` renders the Invoices page's empty / error states
  // (see src/billing/InvoicesPage.tsx); the Inspector's Data row switches between them.
  plugins: [react(), inspa({ dataStates: { query: "state", values: ["empty", "error"] } }), invoicesApi()],
});
