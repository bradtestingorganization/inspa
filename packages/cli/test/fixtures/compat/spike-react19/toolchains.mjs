// The toolchains the spike measures. Each becomes a small app in the work folder:
// the shared sources (shared/) plus the files and package.json below.
const REACT = { react: "19.3.1", "react-dom": "19.3.1" };

const viteFiles = (plugin, call) => ({
  "index.html":
    '<!doctype html><html><head><meta charset="utf-8"><title>spike</title></head>' +
    '<body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>\n',
  "src/main.jsx":
    // StrictMode as in the create-vite template (Next's App Router has it on by default too).
    'import { StrictMode } from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App";\n' +
    'createRoot(document.getElementById("root")).render(\n  <StrictMode>\n    <App />\n  </StrictMode>,\n);\n',
  "vite.config.js":
    `import { defineConfig } from "vite";\nimport react from "${plugin}";\n` +
    `export default defineConfig({ plugins: [${call}], server: { strictPort: true } });\n`,
});

const nextFiles = {
  "app/layout.jsx":
    "export default function RootLayout({ children }) {\n  return (\n    <html lang=\"en\">\n      <body>{children}</body>\n    </html>\n  );\n}\n",
  "app/page.jsx": 'import App from "../src/App";\n\nexport default function Page() {\n  return <App />;\n}\n',
  "next.config.mjs": "export default { devIndicators: false };\n",
};
const nextDev = { typescript: "^5.9.0", "@types/react": "^19.2.0", "@types/node": "^22.0.0" };

export const TOOLCHAINS = [
  {
    name: "vite8-oxc",
    label: "Vite 8.3.8 + plugin-react 6.3.0 (oxc)",
    kind: "vite",
    deps: { ...REACT, vite: "8.3.8", "@vitejs/plugin-react": "6.3.0" },
    files: viteFiles("@vitejs/plugin-react", "react()"),
    dev: (port) => ["vite", "--port", String(port), "--host", "127.0.0.1"],
  },
  {
    name: "vite8-oxc-react19.0",
    label: "Vite 8.3.8 + plugin-react 6.3.0 (oxc), React 19.0.0",
    kind: "vite",
    deps: { react: "19.0.0", "react-dom": "19.0.0", vite: "8.3.8", "@vitejs/plugin-react": "6.3.0" },
    files: viteFiles("@vitejs/plugin-react", "react()"),
    dev: (port) => ["vite", "--port", String(port), "--host", "127.0.0.1"],
  },
  {
    name: "vite7-esbuild",
    label: "Vite 7.3.8 + plugin-react 4.7.0 (default: esbuild compiles the JSX)",
    kind: "vite",
    deps: { ...REACT, vite: "7.3.8", "@vitejs/plugin-react": "4.7.0" },
    files: viteFiles("@vitejs/plugin-react", "react()"),
    dev: (port) => ["vite", "--port", String(port), "--host", "127.0.0.1"],
  },
  {
    name: "vite7-babel",
    label: "Vite 7.3.8 + plugin-react 4.7.0 with a Babel plugin configured (Babel pass, then esbuild)",
    kind: "vite",
    deps: { ...REACT, vite: "7.3.8", "@vitejs/plugin-react": "4.7.0" },
    files: viteFiles("@vitejs/plugin-react", "react({ babel: { plugins: [() => ({ name: \"noop\", visitor: {} })] } })"),
    dev: (port) => ["vite", "--port", String(port), "--host", "127.0.0.1"],
  },
  {
    name: "vite6-esbuild",
    label: "Vite 6 + plugin-react 4.3.4 (esbuild compiles the JSX)",
    kind: "vite",
    deps: { ...REACT, vite: "^6.0.0", "@vitejs/plugin-react": "4.3.4" },
    files: viteFiles("@vitejs/plugin-react", "react()"),
    dev: (port) => ["vite", "--port", String(port), "--host", "127.0.0.1"],
  },
  {
    name: "vite8-swc",
    label: "Vite 8.3.8 + plugin-react-swc 4.3.3",
    kind: "vite",
    deps: { ...REACT, vite: "8.3.8", "@vitejs/plugin-react-swc": "4.3.3" },
    files: viteFiles("@vitejs/plugin-react-swc", "react()"),
    dev: (port) => ["vite", "--port", String(port), "--host", "127.0.0.1"],
  },
  {
    name: "next15.1-webpack",
    label: "Next 15.1.12 (webpack; its own React 19.0 build)",
    kind: "next",
    bundler: "webpack",
    deps: { ...REACT, next: "15.1.12", ...nextDev },
    files: nextFiles,
    dev: (port) => ["next", "dev", "-p", String(port), "-H", "127.0.0.1"],
  },
  {
    name: "next15-webpack",
    label: "Next 15.5.29 (webpack)",
    kind: "next",
    bundler: "webpack",
    deps: { ...REACT, next: "15.5.29", ...nextDev },
    files: nextFiles,
    dev: (port) => ["next", "dev", "-p", String(port), "-H", "127.0.0.1"],
  },
  {
    name: "next15-turbopack",
    label: "Next 15.5.29 (Turbopack)",
    kind: "next",
    bundler: "turbopack",
    deps: { ...REACT, next: "15.5.29", ...nextDev },
    files: nextFiles,
    dev: (port) => ["next", "dev", "--turbopack", "-p", String(port), "-H", "127.0.0.1"],
  },
  {
    name: "next16-webpack",
    label: "Next 16.4.6 (webpack)",
    kind: "next",
    bundler: "webpack",
    deps: { ...REACT, next: "16.4.6", ...nextDev },
    files: nextFiles,
    dev: (port) => ["next", "dev", "--webpack", "-p", String(port), "-H", "127.0.0.1"],
  },
  {
    name: "next16-turbopack",
    label: "Next 16.4.6 (Turbopack)",
    kind: "next",
    bundler: "turbopack",
    deps: { ...REACT, next: "16.4.6", ...nextDev },
    files: nextFiles,
    dev: (port) => ["next", "dev", "-p", String(port), "-H", "127.0.0.1"],
  },
];
