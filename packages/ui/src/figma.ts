/**
 * Build from a Figma frame (#738): a figma.com design link pasted into the prompt goes to the
 * agent as a reference (the server finds it in the prompt; see core's figma.ts). The composer
 * shows it as an attached "Figma frame" chip. Mirrors core's `findFigmaUrl`.
 */
export interface FigmaLink {
  url: string;
  fileKey: string;
  /** The frame's node id (`12:34`), when the link points at one. */
  nodeId?: string;
}

const KINDS = new Set(["design", "file", "proto", "board", "make"]);

/** The first figma.com design link in the prompt, or null. */
export function findFigmaLink(text: string): FigmaLink | null {
  const m = /https?:\/\/(?:www\.)?figma\.com\/[^\s<>"')]+/i.exec(text);
  if (!m) return null;
  let u: URL;
  try {
    u = new URL(m[0].replace(/[.,;:!?]+$/, ""));
  } catch {
    return null;
  }
  const [kind, fileKey] = u.pathname.split("/").filter(Boolean);
  if (!kind || !KINDS.has(kind) || !fileKey || !/^[A-Za-z0-9]+$/.test(fileKey)) return null;
  const node = u.searchParams.get("node-id");
  const nodeId = node && /^\d+[-:]\d+$/.test(node) ? node.replace("-", ":") : undefined;
  return { url: u.toString(), fileKey, ...(nodeId ? { nodeId } : {}) };
}
