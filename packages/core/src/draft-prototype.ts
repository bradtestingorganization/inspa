/**
 * A prototype's steps and links (`inspa/drafts/<slug>/prototype.json`, shape: `PrototypeDocSchema` in @inspa/protocol),
 * and adding it to the app: each of its screens becomes a page with its route (`makeDraftPage`), and each link a real one
 * on the element it starts from (`linkElement`). No agent: what was drawn is what lands.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PrototypeDocSchema, type PrototypeDoc, type PrototypeLink, type PrototypePart, type PrototypeStep } from "@inspa/protocol";
import { resolveInsideRoot } from "./context.js";
import { DRAFTS_PATH, isDraftName } from "./design-workspace.js";
import { draftPick } from "./draft-takes.js";
import { linkElement } from "./edit/link.js";
import { promotionTarget, proposedRoute, makeDraftPage, DraftPageError, prototypeHref, routeFileOf } from "./prototypes.js";
import { labelFromPath } from "./routes.js";
import { makeSelectionToken, sourceMark } from "./source-resolve.js";

const docFile = (slug: string) => `${DRAFTS_PATH}/${slug}/prototype.json`;

/** Where the element `src` is now: its own place when the source there still starts as `mark` says, else the one place that does. */
export function locateElement(root: string, src: string, mark?: string): { src: string; mark: string } | null {
  const m = /^(.+?):(\d+)(?::(\d+))?$/.exec(src);
  if (!m) return null;
  let text: string;
  try {
    text = readFileSync(resolveInsideRoot(root, m[1]!), "utf8");
  } catch {
    return null;
  }
  const file = m[1]!.replace(/\\/g, "/");
  const lines = text.split("\n");
  const at = (line: number, column: number) => {
    const found = sourceMark(text, line, column)?.text;
    return found && (!mark || found === mark) ? { src: `${file}:${line}:${column}`, mark: found } : null;
  };
  const line = Number(m[2]);
  const here = at(line, m[3] ? Number(m[3]) : (lines[line - 1] ?? "").search(/<[A-Za-z_$]/) + 1);
  if (here || !mark) return here;
  const all = lines.flatMap((l, i) => [...l.matchAll(/<[A-Za-z_$]/g)].flatMap((c) => at(i + 1, c.index + 1) ?? []));
  return all.length === 1 ? all[0]! : null;
}

/** The links with the element of each where it is now. One whose element is gone keeps its words and loses its place. */
function located(root: string, links: readonly PrototypeLink[]): PrototypeLink[] {
  return links.map((l) => {
    if (!l.src) return l;
    const { src: _src, mark: _mark, ...rest } = l;
    return { ...rest, ...locateElement(root, l.src, l.mark) };
  });
}

/** A document as someone wrote it, made to hold together: links between steps that are there, screens that are on disk. */
export function parsePrototypeDoc(root: string, value: unknown): PrototypeDoc | null {
  const parsed = PrototypeDocSchema.safeParse(value);
  if (!parsed.success) return null;
  const steps = parsed.data.steps.filter(
    (s, i, all) => all.findIndex((x) => x.id === s.id) === i && (!s.screen || existsSync(path.join(root, DRAFTS_PATH, s.screen, "A.tsx"))),
  );
  if (!steps.length) return null;
  const ids = new Set(steps.map((s) => s.id));
  return {
    ...parsed.data,
    steps,
    links: located(
      root,
      parsed.data.links.filter((l) => l.from !== l.to && ids.has(l.from) && ids.has(l.to)),
    ),
  };
}

export function readPrototypeDoc(root: string, slug: string): PrototypeDoc | null {
  if (!isDraftName(slug)) return null;
  try {
    return parsePrototypeDoc(root, JSON.parse(readFileSync(path.join(root, docFile(slug)), "utf8")));
  } catch {
    return null;
  }
}

export function writePrototypeDoc(root: string, slug: string, doc: PrototypeDoc): string {
  writeFileSync(path.join(root, docFile(slug)), `${JSON.stringify(doc, null, 2)}\n`);
  return docFile(slug);
}

/**
 * After a run on prototype `slug`: what the agent wrote, or, when it wrote none that holds together, the page it was asked
 * on and then its screen. The chat it belongs to is ours to say, not the agent's.
 */
export function settlePrototypeDoc(
  root: string,
  slug: string,
  from: { title: string; chat?: string; over?: string },
  before?: PrototypeDoc | null,
): PrototypeDoc {
  const over = from.over && from.over.startsWith("/") ? from.over : undefined;
  const read = readPrototypeDoc(root, slug) ?? before;
  const chat = before?.chat ?? from.chat;
  const doc: PrototypeDoc = {
    ...(read ?? {
      title: from.title,
      steps: [...(over ? [{ id: "start", name: labelFromPath(over), route: over }] : []), { id: "screen", name: from.title, screen: slug }],
      links: over ? [{ from: "start", to: "screen", when: "click", motion: "none", ms: 220, feel: "soft" }] : [],
      pretend: [],
    }),
    ...(chat ? { chat } : {}),
  };
  writePrototypeDoc(root, slug, doc);
  return doc;
}

const WHEN = { click: "Opens from", hover: "Shows on", key: "Opens with a key on" } as const;
const screensOf = (doc: PrototypeDoc) => doc.steps.filter((s): s is PrototypeStep & { screen: string } => !!s.screen);

/** The page whose layout a screen goes in: the one it opens from. Null when the screen draws the app's menu itself. */
function nearPage(root: string, doc: PrototypeDoc, step: PrototypeStep & { screen: string }): string | null | undefined {
  if (/\bfrom\s*["'][^"']*(?:sidebar|layout|shell)[^"'/]*["']/i.test(screenCode(root, step.screen))) return null;
  const opener = doc.steps.find((s) => s.route && doc.links.some((l) => l.from === s.id && l.to === step.id));
  const route = step.over ?? (opener ?? doc.steps.find((s) => s.route))?.route;
  return route ? routeFileOf(root, route) : undefined;
}

/** What is still pretend once it is in the app: a screen that opens from a row keeps its example row there. */
export function pretendOf(root: string, doc: PrototypeDoc): PrototypeDoc["pretend"] {
  const about = screensOf(doc).filter((s) => /\brow\s*=\s*\{/.test(screenCode(root, s.screen)));
  return [...doc.pretend, ...about.map((s) => ({ what: `${s.name} always shows the same example row`, why: "It needs to load the one that was clicked" }))];
}

/** The code of a screen's picked take. */
function screenCode(root: string, screen: string): string {
  const take = draftPick(root, screen);
  try {
    return readFileSync(path.join(root, DRAFTS_PATH, screen, `${take && /^[A-Z]$/.test(take) ? take : "A"}.tsx`), "utf8");
  } catch {
    return ""; // no code yet
  }
}

/** Where each part would go. Reads only. */
export function planPrototype(root: string, doc: PrototypeDoc): PrototypePart[] {
  const name = (id: string) => doc.steps.find((s) => s.id === id)?.name ?? id;
  const pages = screensOf(doc).map((s): PrototypePart => {
    const route = proposedRoute(s.name) || `/${s.screen}`;
    const { file } = promotionTarget(root, route.slice(1), nearPage(root, doc, s));
    const link = doc.links.find((l) => l.to === s.id && l.src);
    const from = link ? `, ${WHEN[link.when].toLowerCase()} ${link.text ?? "a link"} on ${name(link.from)}` : "";
    const taken = existsSync(path.join(root, file));
    return {
      name: s.name,
      where: `A page at ${route}${from}`,
      file,
      isNew: true,
      ...(taken ? { problem: `${file} is there already. Rename this screen first.` } : {}),
    };
  });
  // Links on the app's own pages change that page's file; those inside a screen come with its code.
  const links = doc.links.flatMap((l): PrototypePart[] => {
    const from = doc.steps.find((s) => s.id === l.from);
    const to = doc.steps.find((s) => s.id === l.to);
    if (!from?.route || !to) return [];
    const part = { name: l.text ?? `Link to ${to.name}`, where: `On ${from.name}, goes to ${to.name}`, file: l.src?.split(":")[0] ?? "", isNew: false };
    if (!l.src) return [{ ...part, problem: `Pick what opens ${to.name} first, or it has no way in.` }];
    return [l.when === "click" ? part : { ...part, problem: "Only a click can become a link in your app." }];
  });
  return [...pages, ...links];
}

export interface AddedPrototype {
  parts: PrototypePart[];
  files: string[];
  pages: Array<{ route: string; name: string }>;
}

/**
 * Adds the prototype: its screens' own links first (their code moves next), then its pages, then the links on the app's
 * pages. A part that can't be added says why and the rest still lands; screens that landed leave `inspa/drafts/`.
 */
export async function addPrototype(root: string, slug: string, doc: PrototypeDoc): Promise<AddedPrototype> {
  const parts = planPrototype(root, doc);
  const files = new Set<string>();
  const pages: AddedPrototype["pages"] = [];
  const screens = screensOf(doc);
  const routes = new Map(screens.map((s) => [s.screen, proposedRoute(s.name) || `/${s.screen}`]));
  const hrefOf = (id: string, inDraft: boolean) => {
    const to = doc.steps.find((s) => s.id === id)!;
    return to.route ?? (inDraft ? prototypeHref(to.screen!) : routes.get(to.screen!)!);
  };
  const link = async (l: PrototypeLink, inDraft: boolean) => {
    // Read again each time: a link before it may have moved this one.
    const at = l.src ? locateElement(root, l.src, l.mark) : null;
    const [, file, line, col] = /^(.+):(\d+):(\d+)$/.exec(at?.src ?? "") ?? [];
    if (!file) throw new Error(`${l.text ?? "The element"} isn't in the code where it was. Pick it again.`);
    const text = readFileSync(resolveInsideRoot(root, file), "utf8");
    await linkElement(root, { src: makeSelectionToken(at!.src, text, Number(line), Number(col))!, href: hrefOf(l.to, inDraft), router: true });
    return file;
  };
  const say = (e: unknown) => (e instanceof Error ? e.message : String(e));

  for (const l of doc.links) {
    const from = doc.steps.find((s) => s.id === l.from);
    if (from?.screen && l.src && l.when === "click") await link(l, true).catch(() => undefined);
  }
  const landed = new Set<string>();
  // The developer's list travels in the first page's code, so the pull request shows it.
  let note = doc.pretend.map((p) => `// For a developer: ${`${p.what}${p.why ? ` (${p.why})` : ""}`.replace(/\s+/g, " ")}\n`).join("");
  for (const s of screens) {
    const part = parts.find((p) => p.isNew && p.name === s.name)!;
    if (part.problem) continue;
    const take = draftPick(root, s.screen);
    try {
      const made = makeDraftPage(root, {
        name: s.name,
        route: routes.get(s.screen)!,
        draft: s.screen,
        ...(take && /^[A-Z]$/.test(take) ? { take } : {}),
        routes,
        near: nearPage(root, doc, s),
      });
      made.files.forEach((f) => files.add(f));
      part.file = made.file;
      pages.push({ route: made.route, name: s.name });
      landed.add(s.id);
      if (note) writeFileSync(path.join(root, made.file), note + readFileSync(path.join(root, made.file), "utf8"));
      note = "";
    } catch (e) {
      if (!(e instanceof DraftPageError)) throw e;
      part.problem = e.message;
    }
  }
  for (const l of doc.links) {
    const from = doc.steps.find((s) => s.id === l.from);
    const to = doc.steps.find((s) => s.id === l.to);
    const part = from?.route && to ? parts.find((p) => !p.isNew && p.where === `On ${from.name}, goes to ${to.name}`) : undefined;
    if (!part || part.problem) continue;
    if (to!.screen && !landed.has(to!.id)) part.problem = `${to!.name} wasn't added, so there is nothing to link to.`;
    else
      await link(l, false).then(
        (f) => files.add(f),
        (e) => (part.problem = say(e)),
      );
  }
  if (landed.size === screens.length) {
    for (const s of new Set([slug, ...screens.map((x) => x.screen)])) rmSync(path.join(root, DRAFTS_PATH, s), { recursive: true, force: true });
  }
  return { parts, files: [...files], pages };
}

/** The drafts that are screens of another prototype: they are its steps, not prototypes of their own. */
export const partsOf = (docs: ReadonlyMap<string, PrototypeDoc>): Set<string> =>
  new Set([...docs].flatMap(([slug, doc]) => doc.steps.flatMap((s) => (s.screen && s.screen !== slug ? [s.screen] : []))));
