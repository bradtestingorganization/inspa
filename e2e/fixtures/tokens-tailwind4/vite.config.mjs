// No Inspa plugin on purpose: the app is opened through Inspa's zero-config proxy, like most real apps.
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [react(), tailwindcss()] });
