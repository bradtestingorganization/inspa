#!/usr/bin/env node
// Draw the app's icons and the installers' pictures from the logo files in brand/.
//
//   node apps/desktop/scripts/brand-images.mjs
//
// Run it after a change to brand/ and commit what it writes: the builds only read the results.
//
//   src-tauri/icons/       the PNGs, icon.ico (Windows) and icon.icns (macOS)
//   src-tauri/installer/   nsis-header.bmp and nsis-sidebar.bmp (the Windows installer's pages),
//                          dmg-background.png and dmg-background@2x.png (the window of the Mac disk image)
//
// 32 px and under use brand/favicon.svg, the small cut (brand/README.md). On macOS the tile keeps Apple's margin,
// 824 of 1024, so it is the size of its neighbours in the Dock; on Windows it fills the picture.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");
const BRAND = join(DESKTOP, "..", "..", "brand");
const ICONS = join(DESKTOP, "src-tauri", "icons");
const INSTALLER = join(DESKTOP, "src-tauri", "installer");
const MAC_TILE = 824 / 1024;

/** Where the two icons sit in the disk image's window, in points. installer/dmg.DS_Store holds the same numbers. */
export const DMG = { width: 660, height: 400, icon: 112, app: [180, 210], applications: [480, 210] };

/** An .ico holding each picture as a PNG: [[size, png], …]. */
export function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(([size, png], i) => {
    const at = 6 + 16 * i;
    head[at] = head[at + 1] = size === 256 ? 0 : size;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map(([, png]) => png)]);
}

/** One colour channel, packed the way the old .icns types want it: a run is (length + 125), a literal (length - 1). */
export function packChannel(bytes) {
  const out = [];
  const runAt = (i) => {
    let n = 1;
    while (n < 130 && i + n < bytes.length && bytes[i + n] === bytes[i]) n++;
    return n;
  };
  let i = 0;
  while (i < bytes.length) {
    const run = runAt(i);
    if (run >= 3) {
      out.push(run + 125, bytes[i]);
      i += run;
      continue;
    }
    const start = i;
    while (i < bytes.length && i - start < 128 && runAt(i) < 3) i++;
    out.push(i - start - 1, ...bytes.subarray(start, i));
  }
  return Buffer.from(out);
}

/** An .icns: [[type, data], …]. */
export function icns(entries) {
  const parts = entries.map(([type, data]) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, "latin1");
    head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  });
  const head = Buffer.alloc(8);
  head.write("icns", 0, "latin1");
  head.writeUInt32BE(8 + parts.reduce((n, p) => n + p.length, 0), 4);
  return Buffer.concat([head, ...parts]);
}

/** A 24-bit .bmp, which is what NSIS reads. */
export function bmp({ width, height, rgba }) {
  const stride = Math.ceil((width * 3) / 4) * 4;
  const out = Buffer.alloc(54 + stride * height);
  out.write("BM", 0, "latin1");
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(stride * height, 34);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4;
      const to = 54 + (height - 1 - y) * stride + x * 3;
      out[to] = rgba[from + 2];
      out[to + 1] = rgba[from + 1];
      out[to + 2] = rgba[from];
    }
  }
  return out;
}

const svg = (name) => readFileSync(join(BRAND, name), "utf8").trim();
const uri = (name) => `data:image/svg+xml;base64,${Buffer.from(svg(name)).toString("base64")}`;

/** The canvas's dots, on the grid `step` apart. */
const dots = (color, step) => `radial-gradient(circle at center, ${color} 1px, transparent 1.2px) 0 0 / ${step}px ${step}px`;

function dmgBackground() {
  const [x1, y] = DMG.app;
  const x2 = DMG.applications[0];
  const [from, to] = [x1 + 88, x2 - 84];
  return `<body style="margin:0;width:${DMG.width}px;height:${DMG.height}px;position:relative;background:${dots("#dcd8cc", 20)},#fbfaf6">
    <img src="${uri("inspa-logo.svg")}" style="position:absolute;left:${(DMG.width - 150) / 2}px;top:44px;width:150px">
    <svg width="${DMG.width}" height="${DMG.height}" style="position:absolute;inset:0" fill="none" stroke="#1c1b18" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
      <path d="M${from} ${y}H${to}M${to - 11} ${y - 11}L${to} ${y}L${to - 11} ${y + 11}"/>
    </svg></body>`;
}

const sidebar = () => `<body style="margin:0;width:164px;height:314px;display:grid;place-items:center;background:${dots("#38362f", 16)},#1c1b18">
    <img src="${uri("inspa-logo-stacked-on-dark.svg")}" style="width:100px"></body>`;

const header = () => `<body style="margin:0;width:150px;height:57px;display:grid;place-items:center;background:#fff">
    <img src="${uri("inspa-logo.svg")}" style="width:112px"></body>`;

async function main() {
  const { chromium } = createRequire(import.meta.url)("@playwright/test");
  const browser = await chromium.launch();
  try {
    /** A page's picture as a PNG and as its pixels. */
    const shoot = async (html, width, height, scale = 1) => {
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
      await page.setContent(`<!doctype html>${html}`);
      await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
      const png = await page.screenshot({ omitBackground: true });
      const pixels = await page.evaluate(async (b64) => {
        const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d");
        ctx.drawImage(img, 0, 0);
        return [...ctx.getImageData(0, 0, img.width, img.height).data];
      }, png.toString("base64"));
      await page.close();
      return { png, width: width * scale, height: height * scale, rgba: Uint8Array.from(pixels) };
    };
    const icon = (size, tile = 1) => {
      const art = uri(size <= 32 ? "favicon.svg" : "app-icon.svg");
      return shoot(
        `<body style="margin:0;height:100vh;display:grid;place-items:center"><img src="${art}" style="width:${size * tile}px;height:${size * tile}px">`,
        size,
        size,
      );
    };

    mkdirSync(ICONS, { recursive: true });
    mkdirSync(INSTALLER, { recursive: true });
    const write = (dir, name, data) => writeFileSync(join(dir, name), data);

    for (const [name, size] of [
      ["32x32.png", 32],
      ["128x128.png", 128],
      ["128x128@2x.png", 256],
      ["icon.png", 512],
    ])
      write(ICONS, name, (await icon(size)).png);

    const win = [];
    for (const size of [16, 24, 32, 48, 64, 256]) win.push([size, (await icon(size)).png]);
    write(ICONS, "icon.ico", ico(win));

    const mac = {};
    for (const size of [16, 32, 64, 128, 256, 512, 1024]) mac[size] = await icon(size, MAC_TILE);
    const channel = ({ rgba }, c) => Uint8Array.from({ length: rgba.length / 4 }, (_, i) => rgba[i * 4 + c]);
    const colour = (s) => Buffer.concat([0, 1, 2].map((c) => packChannel(channel(s, c))));
    const mask = (s) => Buffer.from(channel(s, 3));
    write(
      ICONS,
      "icon.icns",
      icns([
        ["is32", colour(mac[16])],
        ["s8mk", mask(mac[16])],
        ["il32", colour(mac[32])],
        ["l8mk", mask(mac[32])],
        ["ic11", mac[32].png],
        ["ic12", mac[64].png],
        ["ic07", mac[128].png],
        ["ic13", mac[256].png],
        ["ic08", mac[256].png],
        ["ic14", mac[512].png],
        ["ic09", mac[512].png],
        ["ic10", mac[1024].png],
      ]),
    );

    write(INSTALLER, "nsis-header.bmp", bmp(await shoot(header(), 150, 57)));
    write(INSTALLER, "nsis-sidebar.bmp", bmp(await shoot(sidebar(), 164, 314)));
    write(INSTALLER, "dmg-background.png", (await shoot(dmgBackground(), DMG.width, DMG.height)).png);
    write(INSTALLER, "dmg-background@2x.png", (await shoot(dmgBackground(), DMG.width, DMG.height, 2)).png);
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
