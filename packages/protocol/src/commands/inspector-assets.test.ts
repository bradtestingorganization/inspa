import { describe, expect, it } from "vitest";
import { findCommand } from "./index.js";

/**
 * The answers below are shaped as cli `edit-routes/assets.ts`, `icons-api.ts`, `replace-image-api.ts`
 * and `export-image-api.ts` build them.
 */
const file = "src/App.tsx";
const src = `${file}:4:10`;
const diff = { file, status: "modified", diff: "@@ -4 +4 @@", added: 1, removed: 1, line: 4 };
const edit = { ok: true, file, src, files: [file], diffs: [diff], message: "Swapped icon HelpIcon → InfoIcon", step: 1 };
const png = (s: string) => btoa(s);

const cmd = (method: "GET" | "POST", path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

describe("inspector asset commands", () => {
  it("are found by method and path", () => {
    const names: Array<["GET" | "POST", string, string]> = [
      ["GET", "/api/assets", "edit.assetsFolder"],
      ["POST", "/api/assets", "edit.addAsset"],
      ["GET", "/api/fonts", "tokens.searchFonts"],
      ["POST", "/api/fonts", "tokens.addFont"],
      ["GET", "/api/icons", "edit.icons"],
      ["GET", "/api/icons/at", "edit.iconAt"],
      ["GET", "/api/icons/preview", "edit.iconPreview"],
      ["POST", "/api/icons/swap", "edit.swapIcon"],
      ["GET", "/api/replace-image", "edit.imageSource"],
      ["POST", "/api/replace-image", "edit.replaceImage"],
      ["GET", "/api/replace-image/assets", "edit.imageAssets"],
      ["GET", "/api/replace-image/file", "edit.imageFile"],
      ["POST", "/api/export-image", "handoff.exportImage"],
    ];
    for (const [method, path, name] of names) expect(findCommand(method, path)?.name, `${method} ${path}`).toBe(name);
    // Each of these answers 405 to the other method.
    expect(findCommand("POST", "/api/icons")).toBeUndefined();
    expect(findCommand("GET", "/api/icons/swap")).toBeUndefined();
    expect(findCommand("POST", "/api/replace-image/assets")).toBeUndefined();
    expect(findCommand("GET", "/api/export-image")).toBeUndefined();
    expect(findCommand("GET", "/api/icons/nope")).toBeUndefined();
  });

  it("check the assets folder and Asset drop", () => {
    const folder = cmd("GET", "/api/assets");
    expect(folder.response.safeParse({ folder: "src/assets", source: "default", kind: "bundled" }).success).toBe(true);
    expect(folder.response.safeParse({ folder: "public/icons", source: "config", kind: "public" }).success).toBe(true);
    expect(folder.response.safeParse({ folder: "src/assets", source: "guessed", kind: "bundled" }).success).toBe(false);

    const add = cmd("POST", "/api/assets");
    expect(add.request.safeParse({ name: "My Logo.svg", mediaType: "image/svg+xml", data: png("<svg></svg>") }).success).toBe(true);
    expect(add.request.safeParse({ mediaType: "image/png", data: png("x") }).success).toBe(true);
    expect(add.request.safeParse({ name: "a.gif", mediaType: "image/gif", data: png("x") }).success).toBe(false);
    expect(add.request.safeParse({ name: "a.png", mediaType: "image/png", data: "not base64!" }).success).toBe(false);
    expect(add.request.safeParse({ name: "a.png", mediaType: "image/png", data: "A".repeat(3 * 1024 * 1024) }).success, "over 2 MB").toBe(false);
    const added = { ok: true, path: "src/assets/my-logo.svg", folder: { folder: "src/assets", source: "default", kind: "bundled" } };
    expect(add.response.safeParse(added).success).toBe(true);
    expect(add.response.safeParse({ ...added, folder: "src/assets" }).success, "folder is the whole AssetsFolder").toBe(false);
  });

  it("check the font library: search and add", () => {
    const search = cmd("GET", "/api/fonts");
    expect(search.request.safeParse({}).success).toBe(true);
    expect(search.request.safeParse({ q: "play" }).success).toBe(true);
    expect(search.response.safeParse({ fonts: [{ family: "Playfair Display", category: "serif" }] }).success).toBe(true);
    expect(search.response.safeParse({ fonts: [{ family: "Playfair Display", category: "fancy" }] }).success).toBe(false);

    const add = cmd("POST", "/api/fonts");
    expect(add.request.safeParse({ source: "google", family: "Inter" }).success).toBe(true);
    expect(add.request.safeParse({ source: "google", family: " Playfair Display ", category: "serif", route: "/invoices" }).success).toBe(true);
    expect(add.request.safeParse({ source: "local", family: "Brand Sans", mediaType: "font/woff2", data: png("wOF2") }).success).toBe(true);
    expect(add.request.safeParse({ source: "local", family: "Brand Sans", mediaType: "font/eot", data: png("x") }).success).toBe(false);
    expect(add.request.safeParse({ source: "local", family: "Brand Sans", mediaType: "font/woff2" }).success, "local needs data").toBe(false);
    expect(
      add.request.safeParse({ source: "local", family: "Brand Sans", mediaType: "font/ttf", data: "A".repeat(7 * 1024 * 1024) }).success,
      "over 5 MB",
    ).toBe(false);
    expect(add.request.safeParse({ source: "adobe", family: "Inter" }).success).toBe(false);
    for (const family of ["", "  ", "<script>", "A".repeat(61), "-Inter"]) {
      expect(add.request.safeParse({ source: "google", family }).success, family).toBe(false);
    }
    const done = {
      ok: true,
      family: "Inter",
      token: "--font-inter",
      value: '"Inter", ui-sans-serif, system-ui, sans-serif',
      tokensFile: "src/tokens.css",
      files: ["src/tokens.css"],
      message: 'Design system: added font "Inter" as --font-inter',
      step: 2,
    };
    expect(add.response.safeParse(done).success).toBe(true);
    expect(add.response.safeParse({ ...done, step: undefined, files: ["src/tokens.css", "src/fonts/brand-sans.woff2"] }).success).toBe(true);
    expect(add.response.safeParse({ ...done, message: undefined }).success).toBe(false);
  });

  it("check the icon picker: catalog, the icon at an element, its preview and a swap", () => {
    const list = cmd("GET", "/api/icons");
    const help = { name: "HelpIcon", from: "src/components/icons/HelpIcon.tsx", source: "local", preview: true };
    const download = { name: "Download", from: "lucide-react", source: "lucide-react" };
    const catalog = {
      sources: [
        { kind: "local", label: "src/components/icons", count: 2 },
        { kind: "lucide-react", label: "lucide-react", count: 35, partial: true },
      ],
      icons: [help, download, { name: "Logo", from: "src/logo.svg", source: "svg", default: true }],
    };
    expect(list.response.safeParse(catalog).success).toBe(true);
    expect(list.response.safeParse({ ...catalog, icons: [{ ...download, source: "feather" }] }).success).toBe(false);

    const at = cmd("GET", "/api/icons/at");
    expect(at.request.safeParse({ target: src }).success).toBe(true);
    expect(at.request.safeParse({ target: "" }).success).toBe(false);
    expect(at.request.safeParse({}).success).toBe(false);
    const found = { name: "HelpIcon", from: "./components/icons/HelpIcon", line: 4, column: 18, wrapped: true, src: "src/App.tsx:4:18" };
    expect(at.response.safeParse(found).success).toBe(true);
    expect(at.response.safeParse({ ...found, src: undefined }).success).toBe(false);

    const preview = cmd("GET", "/api/icons/preview");
    expect(preview.request.safeParse({ name: "InfoIcon", from: "src/components/icons/InfoIcon.tsx" }).success).toBe(true);
    expect(preview.request.safeParse({ name: "InfoIcon" }).success).toBe(false);
    expect(preview.response.safeParse(new TextEncoder().encode("<svg/>")).success).toBe(true);
    expect(preview.response.safeParse("<svg/>").success, "an image body, not JSON").toBe(false);

    const swap = cmd("POST", "/api/icons/swap");
    const info = { name: "InfoIcon", from: "src/components/icons/InfoIcon.tsx" };
    expect(swap.request.safeParse({ target: src, icon: info }).success).toBe(true);
    expect(swap.request.safeParse({ target: src, icon: info, route: "/" }).success).toBe(true);
    expect(swap.request.safeParse({ target: src, icon: { name: "InfoIcon", from: "" } }).success).toBe(false);
    expect(swap.request.safeParse({ target: src, icon: info, route: "//evil.example" }).success).toBe(false);
    expect(swap.request.safeParse({ target: " ", icon: info }).success).toBe(false);
    const swapped = { ...edit, from: { ...found, src: undefined }, to: { ...info, source: "local", preview: true } };
    expect(swap.response.safeParse(swapped).success).toBe(true);
    expect(
      swap.response.safeParse({ ...swapped, importAdded: 'import { InfoIcon } from "./components/icons/InfoIcon"', importRemoved: "HelpIcon" }).success,
    ).toBe(true);
    expect(swap.response.safeParse({ ...swapped, to: info }).success, "to is a RepoIcon").toBe(false);
  });

  it("check Replace image: the source, the picker, a file and the write", () => {
    const source = cmd("GET", "/api/replace-image");
    expect(source.request.safeParse({ target: src }).success).toBe(true);
    expect(source.response.safeParse({ kind: "literal", value: "/logo.svg", tag: "img", alt: "Ledgerly" }).success).toBe(true);
    expect(source.response.safeParse({ kind: "import", value: "./assets/logo.svg", binding: "logoUrl", shared: false, tag: "img" }).success).toBe(true);
    expect(source.response.safeParse({ kind: "computed", value: "x", tag: "img" }).success).toBe(false);

    const assets = cmd("GET", "/api/replace-image/assets");
    const listed = { folder: "src/assets", kind: "bundled", assets: [{ path: "src/assets/logo.svg", name: "logo.svg", bytes: 412 }], truncated: false };
    expect(assets.response.safeParse(listed).success).toBe(true);
    expect(assets.response.safeParse({ ...listed, truncated: undefined }).success).toBe(false);

    const one = cmd("GET", "/api/replace-image/file");
    expect(one.request.safeParse({ path: "src/assets/logo.svg" }).success).toBe(true);
    expect(one.request.safeParse({ path: "src/assets/photo.JPEG" }).success).toBe(true);
    expect(one.request.safeParse({ path: "src/main.tsx" }).success).toBe(false);
    for (const path of ["../x.png", "src/../../x.png", "/etc/x.png", "C:/x.png", "src\\..\\..\\x.png"]) {
      expect(one.request.safeParse({ path }).success, path).toBe(false);
    }
    expect(one.request.safeParse({ path: "src/assets/..logo.png" }).success, "dots in a name").toBe(true);
    expect(one.request.safeParse({}).success).toBe(false);
    expect(one.response.safeParse(new Uint8Array([0x89, 0x50])).success).toBe(true);

    const replace = cmd("POST", "/api/replace-image");
    const upload = { name: "new-logo.png", mediaType: "image/png", data: png("x") };
    expect(replace.request.safeParse({ target: src, asset: "src/assets/logo-2.svg" }).success).toBe(true);
    expect(replace.request.safeParse({ target: src, upload, route: "/invoices" }).success).toBe(true);
    expect(replace.request.safeParse({ target: src }).success, "neither").toBe(false);
    expect(replace.request.safeParse({ target: src, asset: "src/assets/logo-2.svg", upload }).success, "both").toBe(false);
    expect(replace.request.safeParse({ target: src, asset: "src/App.tsx" }).success).toBe(false);
    expect(replace.request.safeParse({ target: src, asset: "../shared/logo.svg" }).success).toBe(false);
    expect(replace.request.safeParse({ target: src, upload: { ...upload, mediaType: "image/gif" } }).success).toBe(false);
    const replaced = {
      ...edit,
      files: [file, "src/assets/new-logo.png"],
      message: "Replaced image logo.svg → new-logo.png",
      asset: "src/assets/new-logo.png",
      added: true,
      from: { kind: "literal", value: "/logo.svg", tag: "img" },
      to: "newLogoUrl",
      importAdded: 'import newLogoUrl from "./assets/new-logo.png"',
    };
    expect(replace.response.safeParse(replaced).success).toBe(true);
    expect(replace.response.safeParse({ ...replaced, added: undefined }).success).toBe(false);
  });

  it("check Export as PNG", () => {
    const shot = cmd("POST", "/api/export-image");
    expect(shot.request.safeParse({ scale: 2 }).success).toBe(true);
    expect(shot.request.safeParse({ scale: 1, route: "/invoices", src, width: 1440, height: 900 }).success).toBe(true);
    expect(shot.request.safeParse({ scale: 3, usage: src, src: null, width: null, height: null }).success).toBe(true);
    for (const bad of [
      {},
      { scale: 4 },
      { scale: "2" },
      { scale: 2, width: 49 },
      { scale: 2, height: 4001 },
      { scale: 2, src: "a\nb" },
      { scale: 2, src: "  " },
    ]) {
      expect(shot.request.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(shot.response.safeParse(new Uint8Array([0x89, 0x50, 0x4e, 0x47])).success).toBe(true);
    expect(shot.response.safeParse({ ok: true }).success).toBe(false);
  });
});
