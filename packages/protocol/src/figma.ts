/**
 * A Figma design in a message. Its link is read once (core `figma/read.ts`) and kept on this computer; the message says
 * which one it is in a note after the person's words ({@link figmaNote}), and the run looks up the rest.
 */
export interface FigmaLink {
  fileKey: string;
  /** As Figma's API writes it: `12:34`. Undefined: the link is to a file, not to a part of it. */
  nodeId?: string;
}

/** A design as it was read. */
export interface FigmaDesign {
  id: string;
  /** The frame's name. */
  name: string;
  w: number;
  h: number;
  /** How it looks, base64; undefined when Figma couldn't draw it. */
  picture?: { mediaType: "image/png" | "image/jpeg"; data: string };
  /** What didn't come along, in words for the person. */
  left?: string;
}

const IN_TEXT = /https?:\/\/(?:www\.)?figma\.com\/(?:design|file|proto)\/[^\s<>"')\]]+/i;
const NODE = /^I?\d+[-:]\d+(?:;\d+[-:]\d+)*$/;

/** A link to a design on figma.com; null for anything else, FigJam boards and slides included. */
export function parseFigmaLink(raw: string): FigmaLink | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || !/^(?:www\.)?figma\.com$/i.test(u.hostname)) return null;
  const [kind, file, sub, branch] = u.pathname.split("/").filter(Boolean);
  if (!/^(?:design|file|proto)$/.test(kind ?? "")) return null;
  const fileKey = sub === "branch" && branch ? branch : file;
  if (!fileKey || !/^[A-Za-z0-9]+$/.test(fileKey)) return null;
  const node = u.searchParams.get("node-id");
  return { fileKey, ...(node && NODE.test(node) ? { nodeId: node.replaceAll("-", ":") } : {}) };
}

/** The first Figma link in `text`, and `text` without it. */
export function takeFigmaLink(text: string): { link: string; rest: string } | null {
  const m = IN_TEXT.exec(text);
  const link = m?.[0].replace(/[.,;:!?]+$/, "");
  if (!m || !link || !parseFigmaLink(link)) return null;
  return { link, rest: `${text.slice(0, m.index)}${text.slice(m.index + link.length)}`.replace(/[ \t]{2,}/g, " ").trim() };
}

/** The note a message carries for each design in it. */
export const figmaNote = (d: Pick<FigmaDesign, "id" | "name" | "w" | "h">): string =>
  `\n\nFrom Figma: ${d.name.replace(/\s+/g, " ").trim().slice(0, 80)} (${d.w} × ${d.h}) figma:${d.id}`;

/** The ids of the designs in a message. */
export const figmaIds = (prompt: string): string[] => [
  ...new Set([...prompt.matchAll(/\n\nFrom Figma: [^\n]* figma:([0-9a-f]{16})(?=\n|$)/g)].map((m) => m[1]!)),
];
