/**
 * Home (master doc › v2 screens › C02 Home): a Full sheet (SF-1) from the mark menu's Home (⌘⇧H). The islands stay
 * above it. A left nav holds search (⌘P), Folders (the + beside the heading makes one and puts it into rename; rename;
 * drop a design or draft on one to file it; and Unfiled), Projects (one per repo, with their designs) and Drafts (not linked to a repo); the body shows Recent
 * (Cards or List, last opened first), Start something new and Add context.
 *
 * Folders only group things (Decisions, 29 Nov): they never hold context and never show a context count. Context
 * belongs to a project (its inspa/context/) or a draft, and a project shows Context · N. Moving things between folders
 * never changes code.
 *
 * Every change goes out as a command (stores.tsx): the folder calls mirror `/api/home/folders` from #595 one to one.
 * No git words here (Terms).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileDrop, useFileUploads } from "./FileDrop.js";
import { useFrameCommands } from "../frames/facts.js";
import { Sheet } from "../sheets/Sheet.js";
import { Logo } from "../Logo.js";
import { confirm } from "../surfaces/Overlays.js";
import { toast } from "../surfaces/toasts.js";
import { addDraftBeside, canAddDraft } from "../scene/canvasMenu.js";
import { deleteFolderAsk, nextFolderName } from "./folderName.js";
import {
  useCommands,
  useDocApi,
  useSession,
  useViewApi,
  type AddedContext,
  type ContextInput,
  type HomeContextEntry,
  type HomeFolderListing,
  type HomeInfo,
  type HomeItem,
  type StartKind,
} from "../stores.js";

/** What Home shows of one design or draft. */
interface Entry {
  key: string;
  item: HomeItem;
  name: string;
  kind: "Design" | "Draft";
  source: string;
  lastOpened?: string;
  folder: string | null;
  /** The context of the project or draft that holds it (#1242), for search. */
  context: HomeContextEntry[];
}

/** What the nav has picked: everything, a folder, Unfiled, a project or the drafts. */
type Pick =
  | { kind: "all" }
  | { kind: "folder"; id: string }
  | { kind: "unfiled" }
  | { kind: "project"; id: string }
  | { kind: "drafts" };

/**
 * Start something new's cards. "explore" (P0-12; master doc › PF-Explore, flow step 01) is Home's own: it expands in
 * place and starts an explore project in the open project, never through the host's `startNew`.
 */
type StartCard = StartKind | "explore";

const START: Array<{ kind: StartCard; title: string; detail: string }> = [
  {
    kind: "blank",
    title: "Blank draft",
    detail: "An empty frame; drag components in, get on-system code",
  },
  {
    kind: "prompt",
    title: "From a prompt",
    detail: "Your agent writes the first screens as drafts, not routes",
  },
  {
    kind: "import",
    title: "Import an AI-built app",
    detail: "v0, Lovable, Bolt, Replit or Figma Make, into a real project",
  },
  {
    kind: "open",
    title: "Open your app",
    detail: "Running on localhost, a folder, or a preview URL",
  },
  {
    kind: "explore",
    title: "Explore from your design system",
    detail: "Loose ideas from your own components, before any screen exists",
  },
];

type ExploreStart = {
  source: "repo" | "starter";
  components: number;
  tokens: number;
};

/** What an explore project starts from, in plain words (the same line as the empty canvas's card). */
function exploreFrom(ds: ExploreStart): string {
  if (ds.source === "starter")
    return "The inspa starter kit: a Button, a Card, and its colours and spacing";
  const n = (k: number, one: string) => `${k} ${k === 1 ? one : `${one}s`}`;
  return `${n(ds.components, "component")} and ${n(ds.tokens, "token")} from your design system`;
}

const NOT_YET = "Not wired in this editor yet (#586)";

export function itemKey(item: HomeItem): string {
  return item.kind === "design"
    ? `design:${item.project}:${item.design}`
    : `draft:${item.project}:${item.draft}`;
}

/** Which folder holds each item, from the listing. */
function folderOf(listing: HomeFolderListing): Map<string, string> {
  const out = new Map<string, string>();
  for (const [folder, items] of Object.entries(listing.items))
    for (const item of items) out.set(itemKey(item), folder);
  return out;
}

/** Every design and draft Home knows, last opened first. Unfiled is whatever no folder holds. */
export function homeEntries(info: HomeInfo): Entry[] {
  const filed = folderOf(info);
  const out: Entry[] = [];
  for (const p of info.projects) {
    for (const d of p.designs) {
      const item: HomeItem = { kind: "design", project: p.id, design: d.id };
      const key = itemKey(item);
      out.push({
        key,
        item,
        name: d.name,
        kind: "Design",
        source: d.detail ? `${p.name} · ${d.detail}` : p.name,
        lastOpened: d.lastOpened,
        folder: filed.get(key) ?? null,
        context: p.contextEntries ?? [],
      });
    }
  }
  for (const d of info.drafts) {
    const item: HomeItem = { kind: "draft", project: d.project, draft: d.id };
    const key = itemKey(item);
    out.push({
      key,
      item,
      name: d.name,
      kind: "Draft",
      source: d.detail ?? "Not linked to a project",
      lastOpened: d.lastOpened,
      folder: filed.get(key) ?? null,
      context: d.contextEntries ?? [],
    });
  }
  return out.sort((a, b) =>
    (b.lastOpened ?? "").localeCompare(a.lastOpened ?? ""),
  );
}

/** A context entry's name as Home says it: a slugged name (`kickoff-call`) reads "Kickoff call". */
export function contextLabel(e: { title: string }): string {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(e.title)) return e.title;
  const words = e.title.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Home's search (C02 "Search designs, projects, context"; #1242): a design or draft matches on its name and where it
 * lives, or on its project's or draft's context (a context name or a transcript's or doc's excerpt). Answers false for
 * no match, true for a plain match, or the context entry that matched, for the card's "Context: <name>" line.
 */
export function searchHit(
  e: { name: string; source: string; context: HomeContextEntry[] },
  query: string,
): boolean | HomeContextEntry {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (`${e.name} ${e.source}`.toLowerCase().includes(q)) return true;
  return (
    e.context.find((c) =>
      `${c.title} ${contextLabel(c)} ${c.name} ${c.excerpt ?? ""}`
        .toLowerCase()
        .includes(q),
    ) ?? false
  );
}

/** Where Add context saves: the open project, or a draft (its own inspa/context/). Never a folder (Decisions › Context). */
export type ContextTarget =
  | { kind: "project"; id: string; name: string }
  | { kind: "draft"; id: string; name: string };

const targetKey = (t: ContextTarget) => `${t.kind}:${t.id}`;

/** Every place Add context can save to: projects it can reach (the open one) and every draft. */
export function contextTargets(info: HomeInfo): ContextTarget[] {
  return [
    ...info.projects
      .filter((p) => p.canAddContext)
      .map((p): ContextTarget => ({ kind: "project", id: p.id, name: p.name })),
    ...info.drafts.map(
      (d): ContextTarget => ({ kind: "draft", id: d.id, name: d.name }),
    ),
  ];
}

/**
 * The target Add context saves to (#1242): in a project's view, that project (none when it can't take context yet).
 * Anywhere else (Recent, a folder, Unfiled, Drafts), the one the person chose; when only one place exists, that one.
 * Never silently the first project.
 */
export function contextTarget(
  pick: { kind: string; id?: string },
  targets: ContextTarget[],
  chosen: string | null,
): ContextTarget | null {
  if (pick.kind === "project")
    return (
      targets.find((t) => t.kind === "project" && t.id === pick.id) ?? null
    );
  const picked = chosen
    ? targets.find((t) => targetKey(t) === chosen)
    : undefined;
  if (picked) return picked;
  return targets.length === 1 ? (targets[0] ?? null) : null;
}

/** "2 hours ago", "yesterday", "3 days ago", from an ISO time. */
export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const min = Math.round((now - t) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return min === 1 ? "1 minute ago" : `${min} minutes ago`;
  const h = Math.round(min / 60);
  if (h < 24) return h === 1 ? "1 hour ago" : `${h} hours ago`;
  const d = Math.round(h / 24);
  if (d === 1) return "yesterday";
  if (d < 7) return `${d} days ago`;
  return d < 14 ? "last week" : `${Math.round(d / 7)} weeks ago`;
}

export function HomeSheet({
  onClose,
  closing,
}: {
  onClose: () => void;
  closing?: boolean;
}) {
  const c = useCommands();
  const [info, setInfo] = useState<HomeInfo | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [pick, setPick] = useState<Pick>({ kind: "all" });
  const [query, setQuery] = useState("");
  // Add context's "Save to" choice outside a project's view (#1242), as `project:<id>` or `draft:<id>`.
  const [chosenTarget, setChosenTarget] = useState<string | null>(null);
  const [layout, setLayout] = useState<"cards" | "list">("cards");
  const [naming, setNaming] = useState<{ id: string; name: string } | null>(
    null,
  );
  // A draft's card: its menu (Rename, Duplicate, Throw away) and its inline rename (#1258).
  const [menu, setMenu] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{
    id: string;
    name: string;
    was: string;
  } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const dragged = useRef<HomeItem | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const view = useViewApi();
  const blank = useFrameCommands().blank;
  const create = blank?.create;
  const exploreProject = blank?.exploreProject;
  const docApi = useDocApi();
  // Start something new: a prompt, "open" or "explore" expands in place; Import opens its own sheet; a blank draft
  // starts at once.
  const [start, setStart] = useState<StartCard | null>(null);
  const [promptText, setPromptText] = useState("");
  const [starting, setStarting] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  // Explore: what the open project's explore project starts from (`GET /api/explore` through the host), once asked.
  const [explore, setExplore] = useState<ExploreStart | null | "loading">(null);
  useEffect(() => {
    if (start !== "explore" || !exploreProject) return;
    let live = true;
    setExplore("loading");
    exploreProject().then(
      (d) => live && setExplore(d),
      () => live && setExplore(null),
    );
    return () => {
      live = false;
    };
  }, [start, exploreProject]);
  /** A new blank draft to the right of every frame, selected and flown to, so it is never off screen or under another. */
  const newDraft = () => {
    if (!create) return;
    const right = Math.max(
      0,
      ...docApi.getState().frames.map((f) => f.x + f.w),
    );
    const at = { x: right + 80 + 640, y: 400 };
    void create(at).then((id) => {
      if (!id) return;
      view.getState().select(id);
      setTimeout(
        () =>
          document.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "f",
              code: "KeyF",
              bubbles: true,
            }),
          ),
        50,
      );
    });
  };
  const begin = (kind: StartCard) => {
    if (kind === "import") return view.getState().openSheet("import");
    // A blank draft in an open project lands on this canvas, beside the screens, on the project's own components and
    // tokens (#1932, PF-Explore › P0-7); no new project, no second server.
    if (kind === "blank" && openProject && canAddDraft()) {
      onClose();
      if (addDraftBeside()) {
        // The canvas has the keys next (⌘Z takes the draft back), not the control focus returns to as Home closes.
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const a = document.activeElement;
            if (a instanceof HTMLElement && a.closest(".ed-isl")) a.blur();
          }),
        );
      }
      return;
    }
    // A blank start with no project open, or a prompt, makes a NEW project: the launcher's New project asks where to save it.
    if ((kind === "blank" || kind === "prompt") && c.startNew) {
      onClose();
      return c.startNew(kind);
    }
    if (kind === "blank") {
      onClose();
      return view.getState().setDraw("rect");
    }
    if (kind === "prompt" || kind === "open" || kind === "explore")
      return setStart(start === kind ? null : kind);
    c.startNew?.(kind);
  };
  const startExploring = () => {
    onClose();
    newDraft();
  };
  const sendPrompt = async () => {
    const text = promptText.trim();
    if (!text || !c.startFromPrompt) return;
    setStarting("prompt");
    setStartError(null);
    try {
      await c.startFromPrompt(text);
      setPromptText("");
      onClose();
    } catch (e) {
      setStartError(e instanceof Error ? e.message : "That couldn't start");
    } finally {
      setStarting(null);
    }
  };

  // Home lists the open project and its design from the session mirror: opened before the session reports them (right
  // after a load), it loads again when they arrive, so the project never goes missing.
  const openProject = useSession((s) => s.project);
  const openSession = useSession((s) => s.session);
  useEffect(() => {
    let live = true;
    if (!c.loadHome) return;
    c.loadHome().then(
      (next) => live && setInfo(next),
      (e: unknown) =>
        live &&
        setFailed(e instanceof Error ? e.message : "Home couldn't load"),
    );
    return () => {
      live = false;
    };
  }, [c, openProject, openSession]);

  useEffect(() => {
    // ⌘P searches Home while it is open (the canvas's Go to a screen waits behind the sheet).
    const onKey = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.code === "KeyP"
      ) {
        e.preventDefault();
        e.stopPropagation();
        search.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

  /** A folder call answered with the listing: keep the projects and drafts, take its folders and items. */
  const take = useCallback(
    (listing: HomeFolderListing) =>
      setInfo((s) =>
        s ? { ...s, folders: listing.folders, items: listing.items } : s,
      ),
    [],
  );

  const entries = useMemo(() => (info ? homeEntries(info) : []), [info]);
  const shown = useMemo(() => {
    const out: Array<Entry & { hit?: HomeContextEntry }> = [];
    for (const e of entries) {
      const hit = searchHit(e, query);
      if (hit === false) continue;
      if (pick.kind === "folder" && e.folder !== pick.id) continue;
      if (pick.kind === "unfiled" && e.folder !== null) continue;
      if (
        pick.kind === "project" &&
        !(e.item.kind === "design" && e.item.project === pick.id)
      )
        continue;
      if (pick.kind === "drafts" && e.item.kind !== "draft") continue;
      out.push(hit === true ? e : { ...e, hit });
    }
    return out;
  }, [entries, pick, query]);

  const unfiled = entries.filter((e) => e.folder === null).length;
  const project =
    pick.kind === "project"
      ? info?.projects.find((p) => p.id === pick.id)
      : undefined;
  const targets = useMemo(() => (info ? contextTargets(info) : []), [info]);
  const target = contextTarget(pick, targets, chosenTarget);
  const folderName = (id: string | null) =>
    id ? (info?.folders.find((f) => f.id === id)?.name ?? "") : "Unfiled";

  /** A folder call: its listing, or its refusal shown as it is (a plain sentence from the route). */
  const folderCall = async (
    run: () => Promise<HomeFolderListing>,
  ): Promise<HomeFolderListing | null> => {
    try {
      const listing = await run();
      setFailed(null);
      take(listing);
      return listing;
    } catch (e) {
      setFailed(
        e instanceof Error ? e.message : "That folder change couldn't be saved",
      );
      return null;
    }
  };

  const saveName = async () => {
    if (!naming) return;
    const name = naming.name.trim();
    const { id } = naming;
    setNaming(null);
    // An empty name, or the name it already has, keeps the folder as it is (Esc does the same).
    if (!name || name === info?.folders.find((f) => f.id === id)?.name) return;
    const { renameFolder } = c;
    if (renameFolder) await folderCall(() => renameFolder(id, name));
  };

  /** A draft change (#1258): saved through the host, then Home loads again so the drafts, folders and counts agree. */
  const draftCall = async (
    run: () => Promise<void>,
    failure: string,
  ): Promise<boolean> => {
    try {
      await run();
      setFailed(null);
      if (c.loadHome) setInfo(await c.loadHome());
      return true;
    } catch (e) {
      setFailed(e instanceof Error ? e.message : failure);
      return false;
    }
  };

  const saveDraftName = async () => {
    if (!renaming) return;
    const { id, was } = renaming;
    const name = renaming.name.trim();
    setRenaming(null);
    // An empty name, or the one it has, keeps the draft as it is (Esc does the same).
    const { renameDraft } = c;
    if (!name || name === was || !renameDraft) return;
    await draftCall(() => renameDraft(id, name), "That name couldn't be saved");
  };

  const duplicate = async (id: string) => {
    const { duplicateDraft } = c;
    if (duplicateDraft)
      await draftCall(
        () => duplicateDraft(id),
        "That draft couldn't be duplicated",
      );
  };

  /** Throw a draft away: it waits in Recently thrown away for 30 days, with an Undo now. Nothing else is touched. */
  const throwAway = async (id: string, name: string) => {
    const { throwAwayDraft, restoreDraft } = c;
    if (!throwAwayDraft) return;
    if (
      !(await draftCall(
        () => throwAwayDraft(id),
        "That draft couldn't be thrown away",
      ))
    )
      return;
    toast(
      `Threw away ${name}. It stays in Recently thrown away for 30 days.`,
      restoreDraft
        ? {
            undo: () =>
              void draftCall(
                () => restoreDraft(id),
                "That draft couldn't be restored",
              ),
          }
        : undefined,
    );
  };

  const restore = async (id: string) => {
    const { restoreDraft } = c;
    if (restoreDraft)
      await draftCall(
        () => restoreDraft(id),
        "That draft couldn't be restored",
      );
  };

  // A draft's menu closes on a click anywhere else.
  useEffect(() => {
    if (!menu) return;
    const away = (e: PointerEvent) => {
      if (
        !(e.target instanceof Element) ||
        !e.target.closest(".ed-home-menu, .ed-home-more")
      )
        setMenu(null);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [menu]);

  /** The x on a folder: only the grouping goes (its projects return to Unfiled). A full folder asks first; an empty one goes with an Undo. */
  const removeFolder = async (id: string) => {
    const { deleteFolder, createFolder } = c;
    const f = info?.folders.find((x) => x.id === id);
    if (!deleteFolder || !f) return;
    const ask = deleteFolderAsk(f.name, info?.items[id]?.length ?? f.count);
    if (
      ask &&
      !(await confirm({ ...ask, action: "Delete folder", danger: true }))
    )
      return;
    if (!(await folderCall(() => deleteFolder(id)))) return;
    if (pick.kind === "folder" && pick.id === id) setPick({ kind: "all" });
    if (!ask)
      toast(
        `Deleted ${f.name}`,
        createFolder
          ? { undo: () => void folderCall(() => createFolder(f.name)) }
          : undefined,
      );
  };

  /** The + beside Folders (C02): makes a folder at once, opens it and puts its name into rename. */
  const making = useRef(false);
  const newFolder = async () => {
    const { createFolder } = c;
    if (!createFolder || making.current) return;
    making.current = true;
    try {
      const before = new Set(info?.folders.map((f) => f.id));
      const listing = await folderCall(() =>
        createFolder(nextFolderName(info?.folders.map((f) => f.name) ?? [])),
      );
      const made = listing?.folders.find((f) => !before.has(f.id));
      if (!made) return;
      setPick({ kind: "folder", id: made.id });
      setNaming({ id: made.id, name: made.name });
    } finally {
      making.current = false;
    }
  };

  const drop = async (folder: string | null) => {
    setOver(null);
    const item = dragged.current;
    dragged.current = null;
    const { fileItem } = c;
    if (!item || !fileItem) return;
    await folderCall(() => fileItem(item, folder));
  };

  const dropTarget = (id: string | null) => ({
    "data-over": over === (id ?? "") ? "" : undefined,
    onDragOver: (e: React.DragEvent) => {
      if (!dragged.current || !c.fileItem) return;
      e.preventDefault();
      setOver(id ?? "");
    },
    onDragLeave: () => setOver((o) => (o === (id ?? "") ? null : o)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      void drop(id);
    },
  });

  const heading =
    pick.kind === "folder"
      ? { t: folderName(pick.id), d: "Folder" }
      : pick.kind === "unfiled"
        ? { t: "Unfiled", d: "In no folder" }
        : pick.kind === "project"
          ? { t: project?.name ?? "", d: project?.detail ?? "Project" }
          : pick.kind === "drafts"
            ? { t: "Drafts", d: "Not linked to a project" }
            : { t: "Recent", d: "Across all folders" };

  return (
    <Sheet
      size="full"
      title="Home"
      subtitle="Your projects, designs and drafts"
      onClose={onClose}
      closing={closing}
      testId="sheet-home"
    >
      <div className="ed-home">
        <nav className="ed-home-nav" aria-label="Home">
          {/* The brand (C01 Welcome, Overview): the outlined logo (brand/inspa-logo.svg), with the doc's line. Only this header is branded. */}
          <div className="ed-home-brand" data-testid="editor-home-brand">
            <Logo className="ed-home-logo" />
            <span className="ed-home-tag">
              Design on the <em>real</em> product
            </span>
          </div>
          <label className="ed-home-search">
            <input
              ref={search}
              type="search"
              placeholder="Search designs, projects, context"
              aria-label="Search Home"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              data-testid="editor-home-search"
            />
            <span className="ed-kbd">⌘P</span>
          </label>
          <button
            type="button"
            className="ed-home-row ed-press"
            aria-current={pick.kind === "all" ? "page" : undefined}
            onClick={() => setPick({ kind: "all" })}
          >
            <span className="ed-home-row-t">Recent</span>
          </button>

          <div className="ed-home-gh">
            <h3 className="ed-home-h">Folders</h3>
            <button
              type="button"
              className="v-ib ed-home-add"
              aria-label="New folder"
              aria-disabled={!c.createFolder || undefined}
              title={c.createFolder ? "New folder" : NOT_YET}
              onClick={() => void newFolder()}
              data-testid="editor-home-new-folder"
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M8 3v10M3 8h10" />
              </svg>
            </button>
          </div>
          <div className="ed-home-list" data-testid="editor-home-folders">
            {info?.folders.map((f) =>
              naming?.id === f.id ? (
                <NameField
                  key={f.id}
                  value={naming.name}
                  onChange={(name) => setNaming({ id: f.id, name })}
                  onDone={saveName}
                  onCancel={() => setNaming(null)}
                />
              ) : (
                <div
                  key={f.id}
                  className="ed-home-folder"
                  {...dropTarget(f.id)}
                  data-testid={`editor-home-folder-${f.id}`}
                >
                  <button
                    type="button"
                    className="ed-home-row ed-press"
                    aria-current={
                      pick.kind === "folder" && pick.id === f.id
                        ? "page"
                        : undefined
                    }
                    onClick={() => setPick({ kind: "folder", id: f.id })}
                    onDoubleClick={() =>
                      c.renameFolder && setNaming({ id: f.id, name: f.name })
                    }
                  >
                    <span className="ed-home-row-t">{f.name}</span>
                    <span className="ed-home-n ed-mono">{f.count}</span>
                  </button>
                  {c.deleteFolder ? (
                    <button
                      type="button"
                      className="ed-home-del"
                      aria-label={`Delete folder ${f.name}`}
                      title="Delete folder (its projects move back to Home)"
                      onClick={() => void removeFolder(f.id)}
                      data-testid={`editor-home-folder-delete-${f.id}`}
                    >
                      <svg
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        aria-hidden="true"
                      >
                        <path d="M4 4l8 8M12 4l-8 8" />
                      </svg>
                    </button>
                  ) : null}
                </div>
              ),
            )}
            <div
              className="ed-home-folder"
              {...dropTarget(null)}
              data-testid="editor-home-folder-unfiled"
            >
              <button
                type="button"
                className="ed-home-row ed-press"
                aria-current={pick.kind === "unfiled" ? "page" : undefined}
                onClick={() => setPick({ kind: "unfiled" })}
              >
                <span className="ed-home-row-t">Unfiled</span>
                <span className="ed-home-n ed-mono">{unfiled}</span>
              </button>
            </div>
          </div>

          <h3 className="ed-home-h">
            Projects <span className="ed-home-hd">one per repo</span>
          </h3>
          <div className="ed-home-list" data-testid="editor-home-projects">
            {info?.projects.map((p) => (
              <button
                key={p.id}
                type="button"
                className="ed-home-row ed-press"
                aria-current={
                  pick.kind === "project" && pick.id === p.id
                    ? "page"
                    : undefined
                }
                onClick={() => setPick({ kind: "project", id: p.id })}
                data-testid={`editor-home-project-${p.id}`}
              >
                <span className="ed-home-row-t">{p.name}</span>
                <span className="ed-home-n">
                  {p.designs.length === 1
                    ? "1 design"
                    : `${p.designs.length} designs`}
                </span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className="ed-home-row ed-press"
            aria-current={pick.kind === "drafts" ? "page" : undefined}
            onClick={() => setPick({ kind: "drafts" })}
            data-testid="editor-home-drafts"
          >
            <span className="ed-home-row-t">Drafts</span>
            <span className="ed-home-n">
              {info ? `${info.drafts.length} · not linked` : ""}
            </span>
          </button>
        </nav>

        <div className="ed-home-body">
          {!c.loadHome ? <p className="ed-home-empty">{NOT_YET}</p> : null}
          {failed ? (
            <p className="ed-home-empty" role="alert">
              {failed}
            </p>
          ) : null}

          <section
            className="ed-home-sec"
            aria-label={heading.t}
            data-testid="editor-home-recent"
          >
            <header className="ed-home-sec-h">
              <div>
                <h3>{heading.t}</h3>
                <span className="ed-home-hd">{heading.d}</span>
              </div>
              {pick.kind === "project" && project ? (
                <span
                  className="ed-home-ctx"
                  data-testid="editor-home-context-count"
                >
                  Context · {project.context}
                </span>
              ) : null}
              <div
                className="ed-home-seg"
                role="radiogroup"
                aria-label="Layout"
              >
                {(["cards", "list"] as const).map((l) => (
                  <button
                    key={l}
                    type="button"
                    role="radio"
                    aria-checked={layout === l}
                    className="ed-press"
                    onClick={() => setLayout(l)}
                  >
                    {l === "cards" ? "Cards" : "List"}
                  </button>
                ))}
              </div>
            </header>
            {info && shown.length === 0 ? (
              <p className="ed-home-empty">
                {query ? "Nothing matches" : "Nothing here yet"}
              </p>
            ) : null}
            <div
              className={layout === "cards" ? "ed-home-cards" : "ed-home-rows"}
              data-testid="editor-home-items"
            >
              {shown.map((e) => {
                const draftId = e.item.kind === "draft" ? e.item.draft : null;
                const editing = draftId !== null && renaming?.id === draftId;
                const canManage =
                  draftId !== null &&
                  !!(c.renameDraft || c.duplicateDraft || c.throwAwayDraft);
                return (
                  <div
                    key={e.key}
                    className="ed-home-item"
                    data-menu-open={menu === e.key ? "" : undefined}
                  >
                    {editing ? (
                      <div
                        className={
                          layout === "cards" ? "ed-home-card" : "ed-home-line"
                        }
                        data-testid={`editor-home-item-${e.key}`}
                      >
                        <span className="ed-home-card-t">
                          <DraftNameField
                            value={renaming.name}
                            onChange={(name) =>
                              setRenaming((r) => (r ? { ...r, name } : r))
                            }
                            onDone={() => void saveDraftName()}
                            onCancel={() => setRenaming(null)}
                          />
                        </span>
                        <span className="ed-home-card-d">{e.source}</span>
                        {layout === "list" ? (
                          <span className="ed-home-card-d">
                            {folderName(e.folder)}
                          </span>
                        ) : null}
                        <span className="ed-home-card-d">
                          {ago(e.lastOpened)}
                        </span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        draggable
                        className={
                          layout === "cards"
                            ? "ed-home-card ed-press"
                            : "ed-home-line ed-press"
                        }
                        onDragStart={(ev) => {
                          dragged.current = e.item;
                          ev.dataTransfer?.setData("text/plain", e.name);
                        }}
                        onDragEnd={() => {
                          dragged.current = null;
                          setOver(null);
                        }}
                        // The project that is open is still loaded behind Home (camera, selection, panels, runs): opening
                        // it again just closes Home and the person is back where they were. Another project is switched to.
                        onClick={() =>
                          e.item.project === openProject
                            ? onClose()
                            : c.openItem?.(e.item)
                        }
                        data-testid={`editor-home-item-${e.key}`}
                        data-open={
                          e.item.project === openProject ? "" : undefined
                        }
                      >
                        <span className="ed-home-card-t">
                          <b>{e.name}</b>{" "}
                          <span className="ed-home-kind">{e.kind}</span>
                          {e.item.project === openProject && (
                            <span
                              className="ed-home-open"
                              data-testid="editor-home-open"
                            >
                              Open
                            </span>
                          )}
                        </span>
                        <span className="ed-home-card-d">{e.source}</span>
                        {e.hit ? (
                          <span
                            className="ed-home-card-d"
                            data-testid="editor-home-context-hit"
                          >
                            Context: {contextLabel(e.hit)}
                          </span>
                        ) : null}
                        {layout === "list" ? (
                          <span className="ed-home-card-d">
                            {folderName(e.folder)}
                          </span>
                        ) : null}
                        <span className="ed-home-card-d">
                          {ago(e.lastOpened)}
                        </span>
                      </button>
                    )}
                    {canManage && !editing ? (
                      <button
                        type="button"
                        className="ed-home-more ed-press"
                        aria-label={`More for ${e.name}`}
                        aria-haspopup="menu"
                        aria-expanded={menu === e.key}
                        onClick={() => setMenu(menu === e.key ? null : e.key)}
                        data-testid={`editor-home-more-${draftId}`}
                      >
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 14 14"
                          aria-hidden="true"
                        >
                          <circle cx="3" cy="7" r="1.25" fill="currentColor" />
                          <circle cx="7" cy="7" r="1.25" fill="currentColor" />
                          <circle cx="11" cy="7" r="1.25" fill="currentColor" />
                        </svg>
                      </button>
                    ) : null}
                    {menu === e.key && draftId !== null ? (
                      <div
                        className="ed-home-menu"
                        role="menu"
                        aria-label={`${e.name} actions`}
                        data-keeps-esc=""
                        onKeyDown={(k) => {
                          if (k.key === "Escape") {
                            k.preventDefault();
                            setMenu(null);
                          }
                        }}
                        data-testid={`editor-home-menu-${draftId}`}
                      >
                        {c.renameDraft ? (
                          <button
                            type="button"
                            role="menuitem"
                            autoFocus
                            onClick={() => {
                              setMenu(null);
                              setRenaming({
                                id: draftId,
                                name: e.name,
                                was: e.name,
                              });
                            }}
                            data-testid="editor-home-draft-rename"
                          >
                            Rename
                          </button>
                        ) : null}
                        {c.duplicateDraft ? (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMenu(null);
                              void duplicate(draftId);
                            }}
                            data-testid="editor-home-draft-duplicate"
                          >
                            Duplicate
                          </button>
                        ) : null}
                        {c.throwAwayDraft ? (
                          <button
                            type="button"
                            role="menuitem"
                            className="ed-home-menu-danger"
                            onClick={() => {
                              setMenu(null);
                              void throwAway(draftId, e.name);
                            }}
                            data-testid="editor-home-draft-throw-away"
                          >
                            Throw away
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>

          {info?.thrownAway?.length &&
          (pick.kind === "all" || pick.kind === "drafts") ? (
            <section
              className="ed-home-sec"
              aria-label="Recently thrown away"
              data-testid="editor-home-thrown-away"
            >
              <header className="ed-home-sec-h">
                <div>
                  <h3>Recently thrown away</h3>
                  <span className="ed-home-hd">
                    Drafts stay here for 30 days, then they are gone
                  </span>
                </div>
              </header>
              <div className="ed-home-rows">
                {info.thrownAway.map((d) => (
                  <div
                    key={d.id}
                    className="ed-home-gone"
                    data-testid={`editor-home-gone-${d.id}`}
                  >
                    <b>{d.name}</b>
                    <span className="ed-home-card-d">{d.detail}</span>
                    <span className="ed-home-card-d">
                      {leftFor(d.expiresAt)}
                    </span>
                    <button
                      type="button"
                      className="ed-home-chip ed-press"
                      disabled={!c.restoreDraft}
                      onClick={() => void restore(d.id)}
                      data-testid={`editor-home-restore-${d.id}`}
                    >
                      Restore
                    </button>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          <section className="ed-home-sec" aria-label="Start something new">
            <h3>Start something new</h3>
            <div className="ed-home-start">
              {START.map((s) => (
                <button
                  key={s.kind}
                  type="button"
                  className="ed-home-card ed-press"
                  aria-pressed={start === s.kind || undefined}
                  onClick={() => begin(s.kind)}
                  data-testid={`editor-home-start-${s.kind}`}
                >
                  <b>{s.title}</b>
                  <span className="ed-home-card-d">{s.detail}</span>
                </button>
              ))}
            </div>
            {start === "prompt" ? (
              <form
                className="ed-home-form ed-home-form--doc"
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendPrompt();
                }}
              >
                <textarea
                  aria-label="What to design"
                  rows={3}
                  placeholder="A billing page with a table of invoices and a status filter"
                  value={promptText}
                  onChange={(e) => setPromptText(e.target.value)}
                  data-testid="editor-home-prompt"
                />
                <button
                  type="submit"
                  className="ed-home-chip ed-press"
                  disabled={
                    !promptText.trim() ||
                    !c.startFromPrompt ||
                    starting !== null
                  }
                  title={c.startFromPrompt ? undefined : "Needs an agent"}
                  data-testid="editor-home-prompt-go"
                >
                  {starting === "prompt" ? "Starting…" : "Draft it"}
                </button>
              </form>
            ) : null}
            {start === "open" ? (
              <div className="ed-home-modes" data-testid="editor-home-open">
                <button
                  type="button"
                  className="ed-home-chip ed-press"
                  onClick={() => c.startNew?.("open")}
                  data-testid="editor-home-open-app"
                >
                  Open a running app or folder
                </button>
                <button
                  type="button"
                  className="ed-home-chip ed-press"
                  onClick={() => view.getState().openSheet("route")}
                  data-testid="editor-home-open-route"
                >
                  Point at a route
                </button>
                <button
                  type="button"
                  className="ed-home-chip ed-press"
                  onClick={() => view.getState().openSheet("preview")}
                  data-testid="editor-home-open-preview"
                >
                  Add a preview URL
                </button>
              </div>
            ) : null}
            {start === "explore" ? (
              <div
                className="ed-home-modes"
                data-testid="editor-home-explore"
                aria-live="polite"
              >
                <span
                  className="ed-home-card-d ed-home-explore-from"
                  data-testid="editor-home-explore-from"
                >
                  {explore === "loading"
                    ? "Reading your design system…"
                    : explore
                      ? `${openProject ? `In ${openProject}: ` : ""}${exploreFrom(explore)}. Nothing in your project changes until you choose Make it real.`
                      : "Open your app first: an explore project starts from its design system."}
                </span>
                <button
                  type="button"
                  className="ed-home-chip ed-press"
                  disabled={!explore || explore === "loading" || !create}
                  onClick={startExploring}
                  data-testid="editor-home-explore-start"
                >
                  Start exploring
                </button>
                {!explore ? (
                  <button
                    type="button"
                    className="ed-home-chip ed-press"
                    onClick={() => setStart("open")}
                    data-testid="editor-home-explore-open"
                  >
                    Open your app
                  </button>
                ) : null}
              </div>
            ) : null}
            {startError ? (
              <p className="ed-home-err" role="alert">
                {startError}
              </p>
            ) : null}
          </section>

          {targets.length > 0 && (pick.kind !== "project" || target) ? (
            <AddContext
              target={target}
              // Outside a project's view the person says where it goes (#1242): a project or a draft, never a folder.
              choices={pick.kind === "project" ? undefined : targets}
              onChoose={setChosenTarget}
              onAdd={
                c.addContext && target
                  ? async (input) => {
                      const { addContext, loadHome } = c;
                      const added =
                        target.kind === "draft"
                          ? await addContext!(target.id, {
                              ...input,
                              draft: target.id,
                            })
                          : await addContext!(target.id, input);
                      // The listing again: counts, a draft's "Context · N" and what search can find.
                      if (loadHome) setInfo(await loadHome());
                      return added?.entry;
                    }
                  : undefined
              }
            />
          ) : null}
        </div>
      </div>
    </Sheet>
  );
}

/** "Gone in 12 days", "Gone tomorrow", "Gone today": how long a thrown-away draft stays restorable. */
export function leftFor(expiresAt: string, now = Date.now()): string {
  const t = Date.parse(expiresAt);
  if (Number.isNaN(t)) return "";
  const days = Math.ceil((t - now) / 86_400_000);
  if (days <= 0) return "Gone today";
  return days === 1 ? "Gone tomorrow" : `Gone in ${days} days`;
}

/** A draft's name, renamed in place on its card or row: Enter saves, Esc cancels, clicking away saves. */
function DraftNameField({
  value,
  onChange,
  onDone,
  onCancel,
}: {
  value: string;
  onChange: (v: string) => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  // One answer per rename: Enter or Esc settles it, and the blur that follows changes nothing.
  const settled = useRef(false);
  const settle = (fn: () => void) => {
    if (settled.current) return;
    settled.current = true;
    fn();
  };
  return (
    <input
      className="ed-home-name"
      aria-label="Draft name"
      autoFocus
      maxLength={80}
      value={value}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => settle(onDone)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          settle(onDone);
        } else if (e.key === "Escape") {
          e.preventDefault();
          settle(onCancel);
        }
      }}
      data-keeps-esc=""
      data-testid="editor-home-draft-name"
    />
  );
}

function NameField({
  value,
  onChange,
  onDone,
  onCancel,
}: {
  value: string;
  onChange: (v: string) => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  return (
    <input
      className="ed-home-name"
      aria-label="Folder name"
      autoFocus
      maxLength={80}
      value={value}
      // The whole name is selected, so typing replaces it (a new folder's "New folder" too).
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onDone}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onDone();
        } else if (e.key === "Escape") {
          // Esc leaves the name, not the sheet (data-keeps-esc).
          e.preventDefault();
          onCancel();
        }
      }}
      data-keeps-esc=""
      data-testid="editor-home-folder-name"
    />
  );
}

type ContextMode = "file" | "link" | "transcript" | "doc";

const MODES: Array<{ id: ContextMode; label: string }> = [
  { id: "file", label: "Upload a file" },
  { id: "link", label: "Paste a link" },
  { id: "transcript", label: "Meeting transcript" },
  { id: "doc", label: "Doc" },
];

/** A name for a pasted link: its host and path, as a file name. */
export function linkName(url: string): string {
  try {
    const u = new URL(url);
    return (
      `${u.hostname}${u.pathname}`
        .replace(/[^a-zA-Z0-9.-]+/g, "-")
        .replace(/-+$/, "") || "link"
    );
  } catch {
    return "link";
  }
}

function AddContext({
  target,
  choices,
  onChoose,
  onAdd,
}: {
  target: ContextTarget | null;
  choices?: ContextTarget[];
  onChoose: (key: string | null) => void;
  onAdd?: (input: ContextInput) => Promise<AddedContext | undefined>;
}) {
  const [mode, setMode] = useState<ContextMode | null>(null);
  // The link just added (#1216): its page's title, or the plain sentence when the page couldn't be read.
  const [added, setAdded] = useState<AddedContext | null>(null);
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (input: ContextInput) => {
    if (!onAdd) return;
    setBusy(true);
    setError(null);
    setAdded(null);
    try {
      const entry = await onAdd(input);
      if (input.kind === "link" && entry) setAdded(entry);
      setMode(null);
      setText("");
      setName("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "That couldn't be saved");
    } finally {
      setBusy(false);
    }
  };

  // Files: one row each (uploading, added, or the error with a Retry). Dropped anywhere over Home, they land here.
  const uploads = useFileUploads(async (name, contentBase64) => {
    if (!onAdd) throw new Error(NOT_YET);
    await onAdd({ kind: "file", name, contentBase64 });
  });
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!onAdd) return;
    let depth = 0;
    const hasFiles = (e: DragEvent) =>
      !!e.dataTransfer?.types.includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setOver(false);
    };
    const overIt = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) {
        setMode("file");
        uploads.add(files);
      }
    };
    document.addEventListener("dragenter", enter);
    document.addEventListener("dragleave", leave);
    document.addEventListener("dragover", overIt);
    document.addEventListener("drop", drop);
    return () => {
      document.removeEventListener("dragenter", enter);
      document.removeEventListener("dragleave", leave);
      document.removeEventListener("dragover", overIt);
      document.removeEventListener("drop", drop);
    };
  }, [onAdd]);

  return (
    <section
      className="ed-home-sec ed-home-drop"
      aria-label="Add context"
      data-testid="editor-home-add-context"
      data-over={over ? "" : undefined}
    >
      <h3>Add context or drop files here</h3>
      <span className="ed-home-hd" data-testid="editor-home-context-target">
        {target
          ? `Saved to ${target.name}. Every agent run on it can read it.`
          : "Choose the project or draft it belongs to."}
      </span>
      {choices && choices.length > 1 ? (
        <div className="ed-home-form">
          <select
            aria-label="Save to"
            value={target ? targetKey(target) : ""}
            onChange={(e) => onChoose(e.target.value || null)}
            data-testid="editor-home-context-choose"
          >
            <option value="">Save to…</option>
            {choices.map((t) => (
              <option key={targetKey(t)} value={targetKey(t)}>
                {t.kind === "draft" ? `${t.name} (draft)` : t.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="ed-home-modes">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            className="ed-home-chip ed-press"
            aria-pressed={mode === m.id}
            aria-disabled={!onAdd || undefined}
            title={
              onAdd
                ? undefined
                : target
                  ? NOT_YET
                  : "Choose where it goes first"
            }
            onClick={() => onAdd && setMode(mode === m.id ? null : m.id)}
            data-testid={`editor-home-context-${m.id}`}
          >
            {m.label}
          </button>
        ))}
      </div>
      {mode === "file" ? (
        <FileDrop
          over={over}
          disabled={!onAdd}
          rows={uploads.rows}
          onFiles={uploads.add}
          onRetry={uploads.retry}
          onClear={uploads.clear}
        />
      ) : mode === "link" ? (
        <form
          className="ed-home-form"
          onSubmit={(e) => {
            e.preventDefault();
            const url = text.trim();
            if (url) void send({ kind: "link", name: linkName(url), url });
          }}
        >
          <input
            type="url"
            aria-label="Link"
            placeholder="https://"
            value={text}
            onChange={(e) => setText(e.target.value)}
            data-testid="editor-home-context-url"
          />
          <button
            type="submit"
            className="ed-home-chip ed-press"
            disabled={busy || !text.trim()}
            data-testid="editor-home-context-add"
          >
            Add
          </button>
        </form>
      ) : mode ? (
        <form
          className="ed-home-form ed-home-form--doc"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim())
              void send({
                kind: mode,
                name: name.trim() || (mode === "doc" ? "doc" : "transcript"),
                content: text,
              });
          }}
        >
          <input
            aria-label="Name"
            placeholder="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <textarea
            aria-label={mode === "doc" ? "Doc" : "Meeting transcript"}
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button
            type="submit"
            className="ed-home-chip ed-press"
            disabled={busy || !text.trim()}
          >
            Add
          </button>
        </form>
      ) : null}
      {added ? (
        <div
          className="ed-home-ctxrow"
          data-testid="editor-home-context-row"
          data-unread={added.note ? "" : undefined}
        >
          <span className="ed-home-ctxrow-title">{added.title}</span>
          <span className="ed-home-ctxrow-note" role="status">
            {added.note ?? "Added. The agent can read this page."}
          </span>
        </div>
      ) : null}
      {error ? (
        <p className="ed-home-err" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
