/**
 * The prototypes of the open design (`GET /api/prototypes`, fed by the host) and which one is being played, added, or
 * looked at. A prototype is steps (pages of the app, or its own screens) and the links between them (`PrototypeDoc`);
 * its steps are frames on the canvas, named by `stepFrameId`.
 */
import type { LayerNode, MarkBox, PrototypeDoc, PrototypeLink, PrototypePart, PrototypeStep } from "@inspa/protocol";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

export interface Prototype {
  slug: string;
  takes?: string[];
  picked?: string;
  doc: PrototypeDoc;
}

/** What can be done with a prototype. Each rejects with a sentence. */
export interface PrototypeCommands {
  save(slug: string, doc: PrototypeDoc): Promise<void>;
  plan(slug: string): Promise<{ parts: PrototypePart[]; pretend: PrototypeDoc["pretend"]; byAgent: boolean }>;
  add(slug: string): Promise<{ parts: PrototypePart[]; files: string[]; pages: { route: string; name: string }[] }>;
  /** Two more versions, to pick from three. */
  versions(slug: string): Promise<void>;
}

export interface PrototypesState {
  list: readonly Prototype[];
  /** The host has read them once. */
  loaded: boolean;
  playing: string | null;
  adding: string | null;
  /** Open in Pages, with its steps. */
  open: string | null;
  /** The link picked on the canvas: its place in the prototype's links. */
  link: { slug: string; at: number } | null;
  /** "How an idea gets into your app". */
  stages: boolean;
}

export const NO_PROTOTYPES: PrototypesState = { list: [], loaded: false, playing: null, adding: null, open: null, link: null, stages: false };

/** One per window, like the toasts: the chat, the canvas and the panels all read it. */
export const prototypes = createStore<PrototypesState>(() => NO_PROTOTYPES);
export const usePrototypes = <U>(selector: (s: PrototypesState) => U): U => useStore(prototypes, selector);

export const stepFrameId = (slug: string, step: string) => `proto:${slug}~step-${step}`;

/** The prototype and step a canvas frame shows, or null for any other frame. */
export function stepOfFrame(list: readonly Prototype[], frameId: string | null | undefined): { proto: Prototype; step: PrototypeStep; n: number } | null {
  const m = /^proto:(.+)~step-(.+)$/.exec(frameId ?? "");
  const proto = m && list.find((p) => p.slug === m[1]);
  const at = proto ? proto.doc.steps.findIndex((s) => s.id === m[2]) : -1;
  return proto && at >= 0 ? { proto, step: proto.doc.steps[at]!, n: at + 1 } : null;
}

/** The prototype a chat keeps changing: the newest one made in it. */
export const prototypeOfChat = (list: readonly Prototype[], chat: string | null): Prototype | undefined =>
  chat ? list.filter((p) => p.doc.chat === chat).at(-1) : undefined;

/** The prototype whose files a message wrote. */
export function prototypeOfFiles(list: readonly Prototype[], files: readonly string[]): Prototype | undefined {
  const slugs = new Set(files.flatMap((f) => /(?:^|\/)inspa\/drafts\/([^/]+)\//.exec(f)?.[1] ?? []));
  return list.find((p) => slugs.has(p.slug) || p.doc.steps.some((s) => s.screen && slugs.has(s.screen)));
}

export const KEY_WORD: Readonly<Record<string, string>> = {
  Enter: "Enter",
  Escape: "Esc",
  " ": "Space",
  ArrowRight: "→",
  ArrowLeft: "←",
  ArrowUp: "↑",
  ArrowDown: "↓",
};

/** What a link's pill says. */
export const linkWord = (l: Pick<PrototypeLink, "when" | "key">): string =>
  l.when === "click" ? "Click" : l.when === "hover" ? "Hover" : l.key ? (KEY_WORD[l.key] ?? l.key.toUpperCase()) : "Key";

/** What to do to follow a link, for Play and the steps. */
export function linkHint(l: PrototypeLink): string {
  if (l.when === "key") return `Press ${linkWord(l)}`;
  const verb = l.when === "hover" ? "Point at" : "Click";
  return l.src ? `${verb} ${l.text ?? "the outlined part"}` : "Go on with the arrow";
}

const plain = (loc: string | undefined) => (loc ?? "").split("#")[0]!.replace(/\\/g, "/");
/** `file:line` of a location; the column moves with formatting. */
const lineOf = (loc: string | undefined) => /^(.*?:\d+)(?::\d+)?$/.exec(plain(loc))?.[1] ?? "";
export const sameLine = (a: string | undefined, b: string | undefined): boolean => !!lineOf(a) && lineOf(a) === lineOf(b);
export const plainSrc = plain;

/** The tree's node for a box, then everything it is in. The tree has the rows that are scrolled out of sight too. */
function pathOf(box: MarkBox, tree: readonly LayerNode[]): LayerNode[] {
  let left = box.copy ?? 0;
  const find = (nodes: readonly LayerNode[]): LayerNode[] | null => {
    for (const n of nodes) {
      if (plain(n.src) === plain(box.src) && left-- === 0) return [n];
      const inside = find(n.children);
      if (inside) return [...inside, n];
    }
    return null;
  };
  return find(tree) ?? [];
}

/** What a cell says: its first line, when it is written as several ("Stark" over "INV-1047"). */
function firstLine(cell: LayerNode): string | undefined {
  const [first, second] = cell.children;
  return first?.text && second?.text && cell.text?.startsWith(first.text + second.text.slice(0, 1)) ? firstLine(first) : cell.text?.trim();
}

/**
 * What the row a link starts from says, by its columns' names (`{ Customer: "Stark" }`): the prototype screen it opens is
 * about that row. Empty when the element isn't in a row, or nothing names its columns.
 */
export function rowOf(box: MarkBox | undefined, tree: readonly LayerNode[]): Record<string, string> {
  const path = box ? pathOf(box, tree) : [];
  const at = path.findIndex(
    (n, i) => n.children.length > 1 && (n.tag === "tr" || (path[i + 1]?.children.filter((c) => sameLine(c.src, n.src)).length ?? 0) > 1),
  );
  const row = path[at];
  if (!row) return {};
  const names = (nodes: readonly LayerNode[]): LayerNode | undefined => {
    for (const n of nodes) {
      if (!sameLine(n.src, row.src) && n.children.length === row.children.length && n.children.every((c) => !c.children.some((d) => d.children.length)))
        return n;
      const inside = sameLine(n.src, row.src) ? undefined : names(n.children);
      if (inside) return inside;
    }
    return undefined;
  };
  // The nearest thing round the row that has a line of names in it: its table.
  for (const round of path.slice(at + 1)) {
    const head = names(round.children);
    if (!head) continue;
    return Object.fromEntries(
      row.children.flatMap((c, i) => {
        const [name, value] = [firstLine(head.children[i]!), firstLine(c)];
        return name && value ? [[name, value]] : [];
      }),
    );
  }
  return {};
}

/** The boxes on a page that a link starts from: the one row it names, or every one written there with its words. */
export function linkBoxes(link: Pick<PrototypeLink, "src" | "nth" | "text">, boxes: readonly MarkBox[], tree: readonly LayerNode[] = []): MarkBox[] {
  if (!link.src) return [];
  const here = boxes.filter((b) => sameLine(b.src, link.src) || sameLine(b.usage, link.src));
  if (link.nth !== undefined) return here[link.nth] ? [here[link.nth]!] : [];
  const want = link.text?.trim().toLowerCase();
  if (!want || here.length < 2) return here;
  const named = here.filter((b) => pathOf(b, tree)[0]?.text?.trim().toLowerCase() === want);
  return named.length ? named : here;
}
