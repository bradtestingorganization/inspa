/**
 * Groups with kinds (Ink v8, change list B2), on the section model (canvasModel.ts, the Canvas grouping docs page): every
 * section has a kind, and the kind says where its contents live, as in the prototype:
 *
 *  - `pages`: a route area ("Billing"), its screens and their states. The default.
 *  - `system`: components and tokens, from the code.
 *  - `scratch`: notes, drafts, sketches and references: never in the repo (a dashed outline, "Not in repo").
 *  - `options`: a screen's options (dashed; drawn by ./CanvasOptions.tsx).
 *
 * There are no automatic, unsaved groups any more: a box on the canvas is always a real section that holds what is in
 * it. **Group by kind** (`groupByKind`) makes the route areas, System and Scratch sections and lays everything out;
 * a Scratch item added from the tools goes into the Scratch section (`addToScratch`). Pure; unit-tested.
 */
import { gridScreens, routePath, type RouteRef, SECTION_GAP, sectionNameFor, tidyCanvas } from "./canvasAutoLayout.js";
import {
  type Bounds,
  boundsOf,
  componentBox,
  componentsOf,
  type ComponentNode,
  layoutSections,
  type Screen,
  SCREEN_GAP,
  type Section,
  type SectionKind,
  sectionBoxFor,
  SECTION_PAD,
  sectionsOf,
  scratchItemBox,
  TITLE_BAR,
  type WorkspaceDoc,
} from "./canvasModel.js";
import type { IconName } from "./icons.js";
import type { ScratchItem } from "./scratchModel.js";

export const sectionKind = (s: Pick<Section, "kind">): SectionKind => s.kind ?? "pages";

/** What each kind is called, its icon and where its contents live (the prototype's `SEC_KIND`). */
export const KIND_INFO: Record<SectionKind, { name: string; icon: IconName; where: string }> = {
  pages: { name: "Pages", icon: "frame", where: "from your route tree" },
  system: { name: "System", icon: "component", where: "from your code" },
  scratch: { name: "Scratch", icon: "sticky", where: "not in the repo" },
  options: { name: "Options", icon: "options", where: "options for a screen" },
};
/** The order the Screens sidebar lists groups in: route areas, then the system, then options and scratch. */
export const KIND_ORDER: readonly SectionKind[] = ["pages", "system", "options", "scratch"];
export const byKind = (a: Pick<Section, "kind">, b: Pick<Section, "kind">) => KIND_ORDER.indexOf(sectionKind(a)) - KIND_ORDER.indexOf(sectionKind(b));

/** Room kept around Scratch items laid out by Group by kind, in canvas px. */
export const AUTO_PAD = 40;

export interface GroupMembers {
  screens: string[];
  components: string[];
  scratch: string[];
}

/** A Scratch item's box: a draft's or sketch's header sits above it, like a screen's title. */
export const scratchBox = scratchItemBox;

/** What a section holds (that still exists). */
export function sectionMembers(doc: WorkspaceDoc, sec: Section): GroupMembers {
  return {
    screens: sec.screens.filter((id) => doc.screens.some((s) => s.id === id)),
    components: (sec.components ?? []).filter((id) => componentsOf(doc).some((c) => c.id === id)),
    scratch: (sec.scratch ?? []).filter((id) => (doc.scratch ?? []).some((i) => i.id === id)),
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * A group's sub line, counting what is in it by kind, as the prototype's labels do: "3 screens · 2 states",
 * "2 components · from your code", "2 notes · 1 sketch".
 */
export function groupSub(doc: WorkspaceDoc, kind: SectionKind, m: GroupMembers): string {
  const screens = doc.screens.filter((s) => m.screens.includes(s.id));
  const states = screens.reduce((n, s) => n + (s.states?.length ?? 0), 0);
  const items = (doc.scratch ?? []).filter((i) => m.scratch.includes(i.id));
  const count = (k: ScratchItem["kind"]) => items.filter((i) => i.kind === k).length;
  const parts = [
    screens.length ? plural(screens.length, "screen") : "",
    states ? plural(states, "state") : "",
    m.components.length ? plural(m.components.length, "component") : "",
    count("note") ? plural(count("note"), "note") : "",
    count("draft") ? plural(count("draft"), "draft") : "",
    count("sketch") ? plural(count("sketch"), "sketch", "sketches") : "",
    count("image") ? plural(count("image"), "image") : "",
  ].filter(Boolean);
  if (kind === "system") parts.push("from your code");
  return parts.length ? parts.join(" · ") : "empty";
}

/** The group a loose screen goes in: its route's first path segment as a name ("/invoices/new" → "Invoices", "/" → "Home"). */
export const pagesGroupName = (s: Pick<Screen, "route">) => sectionNameFor(routePath(s.route));

/**
 * A Scratch item just added (already in `doc.scratch`, placed beside everything) goes into the Scratch section: to the
 * right of what that holds, top-aligned, and the section grows; with no Scratch section yet, one is made around it,
 * hugging its items.
 */
export function addToScratch(doc: WorkspaceDoc, itemId: string): WorkspaceDoc {
  const item = (doc.scratch ?? []).find((i) => i.id === itemId);
  if (!item || sectionsOf(doc).some((s) => s.scratch?.includes(itemId))) return doc;
  const secs = sectionsOf(doc);
  const sec = secs.find((s) => sectionKind(s) === "scratch");
  if (!sec) {
    const b = scratchItemBox(item);
    const made: Section = { id: newSectionId(secs), name: "Scratch", kind: "scratch", hug: true, x: b.x, y: b.y, w: b.w, h: b.h, screens: [], scratch: [itemId] };
    return layoutSections({ ...doc, sections: [...secs, made] });
  }
  const held = (doc.scratch ?? []).filter((i) => i.id !== itemId && sec.scratch?.includes(i.id)).map(scratchItemBox);
  const right = held.length ? Math.max(...held.map((b) => b.x + b.w)) + SCREEN_GAP / 2 : sec.x + 80;
  const top = held.length ? Math.min(...held.map((b) => b.y)) : sec.y + 80;
  const head = scratchItemBox(item).h - item.h;
  const scratch = (doc.scratch ?? []).map((i) => (i.id === itemId ? { ...i, x: right, y: top + head } : i));
  return layoutSections({ ...doc, scratch, sections: secs.map((s) => (s.id === sec.id ? { ...s, scratch: [...(s.scratch ?? []), itemId] } : s)) });
}

function newSectionId(sections: Section[]): string {
  const ids = new Set(sections.map((s) => s.id));
  let n = ids.size + 1;
  while (ids.has(`sec${n}`)) n++;
  return `sec${n}`;
}

/** Most Scratch items Group by kind puts on one row. */
const SCRATCH_ROW = 6;

/**
 * **Group by kind** (B2): every screen no section covers goes into the route area for its path (an existing section
 * of that name, else a new one of kind `pages`), its screens lined up in route order; component nodes no section
 * covers go into System (a section of kind `system`); then Tidy packs the groups in route order, System after them.
 * Scratch items in no section are laid in rows under everything, in the Scratch section (made when there is none).
 * Screens already in a section that gained nothing keep their places.
 */
export function groupByKind(doc: WorkspaceDoc, routes: RouteRef[]): WorkspaceDoc {
  const sections: Section[] = sectionsOf(doc).map((s) => ({ ...s }));
  const inSection = new Set(sections.flatMap((s) => s.screens));
  const gained = new Set<string>();
  for (const s of doc.screens) {
    if (inSection.has(s.id)) continue;
    const name = pagesGroupName(s);
    let sec = sections.find((x) => sectionKind(x) === "pages" && x.name === name);
    if (!sec) {
      sec = { id: newSectionId(sections), name, x: 0, y: 0, w: 1, h: 1, screens: [], kind: "pages", hug: true };
      sections.push(sec);
    }
    sec.screens = [...sec.screens, s.id];
    gained.add(sec.id);
  }
  // A section that gained screens lines its screens up in route order, where its screens start.
  const index = (s: Screen) => {
    const i = routes.findIndex((r) => routePath(r.path) === routePath(s.route));
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const moved = new Map<string, Screen>();
  for (const sec of sections) {
    if (!gained.has(sec.id)) continue;
    const members = doc.screens.filter((s) => sec.screens.includes(s.id));
    const b = boundsOf(members)!;
    for (const s of gridScreens([...members].sort((a, c) => index(a) - index(c)))) moved.set(s.id, { ...s, x: s.x + b.x, y: s.y + b.y + TITLE_BAR });
    Object.assign(sec, sectionBoxFor(members.map((s) => moved.get(s.id) ?? s))!);
  }
  // Loose component nodes: System, in a row.
  const nodeIn = new Set(sections.flatMap((s) => s.components ?? []));
  const loose = componentsOf(doc).filter((c) => !nodeIn.has(c.id));
  const movedNodes = new Map<string, ComponentNode>();
  if (loose.length) {
    let sys = sections.find((x) => sectionKind(x) === "system");
    if (!sys) {
      sys = { id: newSectionId(sections), name: "System", x: 0, y: 0, w: 1, h: 1, screens: [], kind: "system", hug: true };
      sections.push(sys);
    }
    let x = Math.min(...loose.map((c) => c.x));
    const y = Math.min(...loose.map((c) => c.y));
    for (const c of loose) {
      movedNodes.set(c.id, { ...c, x, y });
      x += c.w + SCREEN_GAP;
    }
    sys.components = [...(sys.components ?? []), ...loose.map((c) => c.id)];
  }
  // A section of nodes only is the system's.
  for (const sec of sections) if (!sec.kind && !sec.screens.length && sec.components?.length) sec.kind = "system";

  const laid = tidyCanvas(
    {
      ...doc,
      screens: doc.screens.map((s) => moved.get(s.id) ?? s),
      sections,
      ...(doc.components ? { components: doc.components.map((c) => movedNodes.get(c.id) ?? c) } : {}),
    },
    routes,
  );

  // Scratch: in rows under everything else, from its left edge.
  const loose2 = (laid.scratch ?? []).filter((i) => !sectionsOf(laid).some((sec) => sec.scratch?.includes(i.id)));
  if (!loose2.length) return laid;
  const rest = [boundsOf(laid.screens), ...sectionsOf(laid), ...componentsOf(laid).map(componentBox)].filter((b): b is Bounds => !!b);
  const x0 = rest.length ? Math.min(...rest.map((b) => b.x)) : Math.min(...loose2.map((i) => i.x));
  let y = rest.length ? Math.max(...rest.map((b) => b.y + b.h)) + SECTION_GAP : Math.min(...loose2.map((i) => scratchBox(i).y));
  const y0 = y;
  const at = new Map<string, { x: number; y: number }>();
  const ordered = [...loose2].sort((a, b) => a.y - b.y || a.x - b.x);
  for (let r = 0; r < ordered.length; r += SCRATCH_ROW) {
    const row = ordered.slice(r, r + SCRATCH_ROW);
    let x = x0 + SECTION_PAD;
    const top = y + SECTION_PAD;
    for (const i of row) {
      const head = scratchBox(i).h - i.h;
      at.set(i.id, { x, y: top + head });
      x += i.w + SCREEN_GAP;
    }
    y = top + Math.max(...row.map((i) => scratchBox(i).h)) + SCREEN_GAP;
  }
  // They go in the Scratch section (made, hugging them, when there is none).
  const ids = loose2.map((i) => i.id);
  const secs = sectionsOf(laid);
  const home = secs.find((s) => sectionKind(s) === "scratch");
  const withScratchSec: Section[] = home
    ? secs.map((s) => (s === home ? { ...s, scratch: [...(s.scratch ?? []), ...ids] } : s))
    : [...secs, { id: newSectionId(secs), name: "Scratch", kind: "scratch", hug: true, x: x0, y: y0, w: 1, h: 1, screens: [], scratch: ids }];
  return layoutSections({ ...laid, sections: withScratchSec, scratch: (laid.scratch ?? []).map((i) => (at.has(i.id) ? { ...i, ...at.get(i.id)! } : i)) });
}
