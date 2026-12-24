// A stand-in for Figma's API with one file: a pricing screen with a logo, a photo, components and hidden layers.
// Inspa reads it instead of Figma's own with INSPA_FIGMA_API=<url>.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { deflateSync } from "node:zlib";

/** The token it takes. Built here, so no literal looks like a real one. */
export const FIGMA_TOKEN = ["figma", "stand", "in", "token"].join("-");
export const FIGMA_LINK = "https://www.figma.com/design/PlantShop1/Plant-shop?node-id=10-1&t=abc";

const rgb = (hex: string) => ({ r: parseInt(hex.slice(0, 2), 16) / 255, g: parseInt(hex.slice(2, 4), 16) / 255, b: parseInt(hex.slice(4, 6), 16) / 255, a: 1 });
const solid = (hex: string) => [{ type: "SOLID", color: rgb(hex) }];
const at = (x: number, y: number, width: number, height: number) => ({ absoluteBoundingBox: { x: x + 400, y: y + 90, width, height } });
let next = 20;
const text = (characters: string, size: number, weight: number, hex: string, box: object, more: object = {}) => ({
  id: `10:${next++}`,
  name: characters,
  type: "TEXT",
  characters,
  style: { fontFamily: "Inter", fontWeight: weight, fontSize: size, lineHeightPx: Math.round(size * 1.4), textAlignHorizontal: "LEFT" },
  fills: solid(hex),
  ...box,
  ...more,
});
const plan = (x: number, name: string, price: string, points: string[], best = false) => ({
  id: `10:${next++}`,
  name: `Plan ${name}`,
  type: "FRAME",
  layoutMode: "VERTICAL",
  itemSpacing: 16,
  paddingTop: 28,
  paddingRight: 28,
  paddingBottom: 28,
  paddingLeft: 28,
  layoutSizingHorizontal: "FILL",
  cornerRadius: 20,
  fills: solid(best ? "1F3D2B" : "FFFFFF"),
  strokes: solid("DCE5DC"),
  strokeWeight: 1,
  ...at(x, 480, 368, 330),
  children: [
    text(name, 18, 600, best ? "FFFFFF" : "1F3D2B", at(x + 28, 508, 312, 25)),
    text(price, 40, 700, best ? "FFFFFF" : "1F3D2B", at(x + 28, 549, 312, 56)),
    ...points.map((p, i) => text(p, 15, 400, best ? "D6E6DA" : "4C5F52", at(x + 28, 621 + i * 30, 312, 21))),
    {
      id: `10:${next++}`,
      name: "Button",
      type: "INSTANCE",
      componentId: "3:2",
      componentProperties: { Kind: { type: "VARIANT", value: best ? "Secondary" : "Primary" }, "Label#3:9": { type: "TEXT", value: `Choose ${name}` } },
      layoutMode: "HORIZONTAL",
      primaryAxisAlignItems: "CENTER",
      counterAxisAlignItems: "CENTER",
      cornerRadius: 12,
      fills: solid(best ? "F3D98B" : "2F6B45"),
      ...at(x + 28, 738, 312, 44),
      children: [text(`Choose ${name}`, 15, 600, best ? "1F3D2B" : "FFFFFF", at(x + 120, 749, 120, 21))],
    },
  ],
});
const leaf = (id: string) => ({
  id,
  name: "Leaf",
  type: "INSTANCE",
  componentId: "4:1",
  ...at(80, 28, 28, 28),
  children: [{ id: `I${id};4:2`, name: "Vector", type: "VECTOR", fills: solid("2F6B45"), ...at(82, 30, 24, 24) }],
});

export const SCREEN = {
  id: "10:1",
  name: "Plant plans",
  type: "FRAME",
  layoutMode: "NONE",
  fills: solid("F4F7F1"),
  ...at(0, 0, 1280, 860),
  children: [
    {
      id: "10:2",
      name: "Top bar",
      type: "FRAME",
      layoutMode: "HORIZONTAL",
      primaryAxisAlignItems: "SPACE_BETWEEN",
      counterAxisAlignItems: "CENTER",
      paddingLeft: 80,
      paddingRight: 80,
      fills: solid("FFFFFF"),
      ...at(0, 0, 1280, 84),
      children: [leaf("10:3"), text("Fern & Co", 20, 700, "1F3D2B", at(120, 28, 110, 28))],
    },
    text("A plant for every windowsill", 48, 700, "1F3D2B", at(80, 140, 560, 134), { styles: { fill: "7:1", text: "7:2" } }),
    text("Pick how many arrive each month. Skip or stop whenever you like.", 18, 400, "4C5F52", at(80, 292, 480, 50)),
    {
      id: "10:4",
      name: "Greenhouse photo",
      type: "RECTANGLE",
      cornerRadius: 24,
      fills: [{ type: "IMAGE", scaleMode: "FILL", imageRef: "photo1" }],
      ...at(720, 124, 480, 316),
    },
    {
      id: "10:5",
      name: "Plans",
      type: "FRAME",
      layoutMode: "HORIZONTAL",
      itemSpacing: 8,
      ...at(80, 480, 1120, 330),
      children: [
        plan(80, "Sprout", "$12", ["1 small plant", "Care card"]),
        plan(456, "Grove", "$29", ["3 plants", "Pots included", "Free delivery"], true),
        plan(832, "Jungle", "$54", ["6 plants", "Pots included", "Yearly repotting"]),
      ],
    },
    text("Old headline nobody should see", 30, 700, "FF0000", at(80, 100, 300, 40), { visible: false }),
  ],
};

/** A picture of `w` × `h`, green to gold: big enough to be seen, small enough to make here. */
function png(w: number, h: number): Buffer {
  const crc = (b: Buffer) => {
    let c = ~0;
    for (const v of b) {
      c ^= v;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) raw.set([60 + Math.round((150 * x) / w), 120 + Math.round((60 * y) / h), 70], y * (w * 3 + 1) + 1 + x * 3);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const LEAF = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4 20C4 9 10 4 21 3C21 14 15 20 4 20Z" fill="#2F6B45"/></svg>`;

export interface FakeFigma {
  url: string;
  /** Every request to the API: its path, and the token it came with. */
  asked: Array<{ path: string; token: string | undefined }>;
  close: () => Promise<void>;
}

/** `look`: how the whole screen looks, as PNG; without it a plain picture of its size. */
export async function startFakeFigma(look?: Buffer): Promise<FakeFigma> {
  const asked: FakeFigma["asked"] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const token = req.headers["x-figma-token"] as string | undefined;
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    asked.push({ path: url.pathname, token });
    const send = (type: string, body: Buffer | string) => {
      res.writeHead(200, { "content-type": type });
      res.end(body);
    };
    if (url.pathname === "/made/look.png") return send("image/png", look ?? png(640, 430));
    if (url.pathname === "/made/photo.png") return send("image/png", png(480, 316));
    if (url.pathname === "/made/leaf.svg") return send("image/svg+xml", LEAF);
    if (token !== FIGMA_TOKEN) return json(403, { status: 403, err: "Invalid token" });
    if (url.pathname === "/v1/me")
      return json(403, { status: 403, err: "Invalid scope(s): file_content:read. This endpoint requires the current_user:read scope" });
    const made = `http://127.0.0.1:${(server.address() as AddressInfo).port}/made`;
    const ids = (url.searchParams.get("ids") ?? "").split(",");
    if (url.pathname === "/v1/files/PlantShop1/nodes")
      return json(200, {
        name: "Plant shop",
        nodes: Object.fromEntries(
          ids.map((id) => [
            id,
            id !== "10:1"
              ? null
              : {
                  document: SCREEN,
                  components: { "3:2": { name: "Kind=Primary", componentSetId: "3:1" }, "4:1": { name: "Icon/Leaf" } },
                  componentSets: { "3:1": { name: "Button" } },
                  styles: { "7:1": { name: "Ink/Strong" }, "7:2": { name: "Display" } },
                },
          ]),
        ),
      });
    if (url.pathname === "/v1/images/PlantShop1")
      return json(200, {
        err: null,
        images: Object.fromEntries(ids.map((id) => [id, url.searchParams.get("format") === "svg" ? `${made}/leaf.svg` : `${made}/look.png`])),
      });
    if (url.pathname === "/v1/files/PlantShop1/images") return json(200, { error: false, status: 200, meta: { images: { photo1: `${made}/photo.png` } } });
    return json(404, { status: 404, err: "Not found" });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    asked,
    close: () => new Promise((done) => (server.closeAllConnections(), server.close(() => done()))),
  };
}
