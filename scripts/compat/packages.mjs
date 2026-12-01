// The workspace packages the compat matrix packs and installs into each fixture app, the way a project would get them.
// Listed in build order (a package comes after the ones it depends on). `install: false` packs a package without
// pinning it into the fixture app.
export const PACKAGES = [
  { name: "@inspa/protocol", dir: "packages/protocol", required: ["package.json", "LICENSE", "dist/index.js", "dist/index.d.ts"] },
  { name: "@inspa/agents", dir: "packages/agents", required: ["package.json", "LICENSE", "dist/index.js", "dist/index.d.ts"] },
  { name: "@inspa/core", dir: "packages/core", required: ["package.json", "LICENSE", "dist/index.js", "dist/index.d.ts"] },
  { name: "@inspa/data", dir: "packages/data", required: ["package.json", "LICENSE", "dist/index.js", "dist/index.d.ts"] },
  { name: "@inspa/overlay", dir: "packages/overlay", required: ["package.json", "LICENSE", "dist/client.js", "dist/client.bundle.js"] },
  { name: "@inspa/vite-plugin", dir: "packages/vite-plugin", required: ["package.json", "LICENSE", "dist/index.js", "dist/overlay/client.js"] },
  {
    name: "@inspa/next",
    dir: "packages/next",
    required: [
      "package.json",
      "LICENSE",
      "dist/index.js",
      "dist/index.d.ts",
      "dist/loader.js",
      "dist/loader.d.ts",
      "dist/overlay-client.js",
      "dist/overlay-client.d.ts",
    ],
    install: false,
  },
  { name: "@inspa/ui", dir: "packages/ui", required: ["package.json", "LICENSE", "dist/index.html", "dist/THIRD-PARTY-NOTICES.md"] },
  { name: "inspa", dir: "packages/cli", required: ["package.json", "LICENSE", "bin/inspa.js", "dist/index.js"] },
];

/** The packages a tarball install pins to their packed tarballs (everything not marked `install: false`). */
export const PINNED = PACKAGES.filter((p) => p.install !== false).map((p) => p.name);
