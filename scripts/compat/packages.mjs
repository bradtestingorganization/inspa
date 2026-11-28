// The workspace packages the compat matrix packs and installs into each fixture app, the way a project would get them.
export const PACKAGES = [
  { name: "@inspa/core", dir: "packages/core", required: ["package.json", "LICENSE", "dist/index.js", "dist/index.d.ts"] },
  { name: "@inspa/vite-plugin", dir: "packages/vite-plugin", required: ["package.json", "LICENSE", "dist/index.js", "dist/overlay/client.js"] },
  {
    name: "@inspa/next",
    dir: "packages/next",
    required: ["package.json", "LICENSE", "dist/index.js", "dist/index.d.ts", "dist/loader.js", "dist/loader.d.ts", "dist/overlay-client.js", "dist/overlay-client.d.ts"],
    install: false,
  },
  { name: "@inspa/ui", dir: "packages/ui", required: ["package.json", "LICENSE", "dist/index.html", "dist/THIRD-PARTY-NOTICES.md"] },
  { name: "inspa", dir: "packages/cli", required: ["package.json", "LICENSE", "bin/inspa.js", "dist/index.js"] },
];
