import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  preview: { port: 4999 },
  server: {
    // port: 1234,
    proxy: { "/api": { target: "http://localhost:8787", port: 1 } },
    port: 5180,
  },
});
