/**
 * Component proposals on the canvas (Ink's Scratch rule; core's proposals.ts): Make component puts a
 * proposal in `inspa/drafts/<kebab>/<Name>.tsx` (#28), and its sheet sits in Scratch as a `proposal` item.
 *
 * - `CanvasProposals`: each sheet, drawn in canvas coordinates: a 2px component-colour ring
 *   (`.ip-proposal`), a dither "Proposal" badge, and a live render of its variants (the app's dev
 *   server serves `/__inspa/proposal/<Name>`). Click selects it; drag moves it like any Scratch item.
 * - `ProposalPanel`: the right panel's Design for the selected sheet: the name (editable), the props
 *   it would take, its variants and Add variant (chips, or prompt the proposal: an agent edit of its
 *   file), Promote (with the other spots of the same markup to confirm) and Discard.
 */
import { type FormEvent, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { ProposalInfo, ProposalSpot } from "./api/proposals.js";
import { Icon } from "./Icon.js";
import { draftImportNotice, useDepth } from "./modes/index.js";
import { prototypeSlugOf } from "./PrototypeLink.js";
import { PROPOSAL_NAME, type ScratchItem } from "./scratchModel.js";

/** What the canvas can do with a proposal (Home wires each to the API and refreshes the list). */
export interface ProposalActions {
  rename(name: string, to: string): Promise<void>;
  discard(name: string): Promise<void>;
  matches(name: string): Promise<ProposalSpot[]>;
  promote(name: string, also: string[]): Promise<void>;
  /** Prompt the proposal: an agent edit of its file (Add variant, or anything else). */
  prompt(name: string, text: string): Promise<void>;
}

/** Add variant, as Ink words it: a chip is a prompt for the proposal. */
export const VARIANT_CHIPS: ReadonlyArray<{ label: string; prompt: string }> = [
  { label: "Sample data", prompt: "Fill the Default variant with realistic sample props, so the sheet renders it the way the app does." },
  { label: "Hover", prompt: "Add a Hover variant: how it looks when pointed at." },
  { label: "Disabled", prompt: "Add a Disabled variant." },
  { label: "Empty", prompt: "Add an Empty variant: no data to show." },
  { label: "Long text", prompt: "Add a Long text variant: content much longer than usual." },
];

/** The agent's instructions for prompting a proposal: change only its file, and keep `proposalVariants` the sheet's source of truth. */
export function proposalPrompt(p: Pick<ProposalInfo, "name" | "proposalFile">, ask: string): string {
  return [
    `This is a component proposal, ${p.name}, in ${p.proposalFile}: it is not in the app yet. ${ask.trim()}`,
    "",
    "Rules for this file:",
    `- Change only ${p.proposalFile}. Keep the component exported as ${p.name}.`,
    '- Each variant is an entry of the `proposalVariants` export: its name, and the sample props it renders with. Add a prop to the component when a variant needs one (a union value such as `tone: "danger"`), with a default so existing uses keep working.',
    "- Use the app's own components and design tokens (relative imports from this file into the app's source).",
  ].join("\n");
}

export interface CanvasProposalsProps {
  items: readonly ScratchItem[];
  proposals: readonly ProposalInfo[];
  appUrl: string | null;
  zoom: number;
  selected: string | null;
  reloadKey?: number | undefined;
  onSelect: (name: string | null) => void;
  onDrag: (id: string, dx: number, dy: number) => void;
  onDragEnd: () => void;
  onDrop: (id: string, dx: number, dy: number) => void;
}

function sheetUrl(appUrl: string | null, route: string): string | null {
  if (!appUrl) return null;
  try {
    return new URL(route, appUrl).toString();
  } catch {
    return null;
  }
}

export function CanvasProposals({ items, proposals, appUrl, zoom, selected, reloadKey, onSelect, onDrag, onDragEnd, onDrop }: CanvasProposalsProps) {
  const grab = useRef<{ id: string; sx: number; sy: number; dx: number; dy: number } | null>(null);
  const down = (id: string, name: string) => (e: ReactPointerEvent) => {
    if ((e.target as HTMLElement).closest("button, input")) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    grab.current = { id, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0 };
    onSelect(name);
  };
  const move = (e: ReactPointerEvent) => {
    const g = grab.current;
    if (!g) return;
    g.dx = (e.clientX - g.sx) / zoom;
    g.dy = (e.clientY - g.sy) / zoom;
    onDrag(g.id, g.dx, g.dy);
  };
  const up = () => {
    const g = grab.current;
    grab.current = null;
    if (g && (Math.round(g.dx) || Math.round(g.dy))) onDrop(g.id, g.dx, g.dy);
    else onDragEnd();
  };
  const byName = new Map(proposals.map((p) => [p.name, p]));
  return (
    <>
      {items.map((i) => {
        const p = i.kind === "proposal" ? byName.get(i.name ?? "") : undefined;
        if (!p) return null;
        const url = sheetUrl(appUrl, p.route);
        return (
          <div
            key={i.id}
            className="ip-proposal"
            data-testid="proposal-sheet"
            data-proposal={p.name}
            data-scratch={i.id}
            data-selected={selected === p.name ? "" : undefined}
            style={{ left: i.x, top: i.y, width: i.w, height: i.h }}
          >
            <div
              className="ip-proposal-head"
              style={{ transform: `scale(${1 / Math.max(zoom, 0.25)})` }}
              onPointerDown={down(i.id, p.name)}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
            >
              <span className="ip-kind-badge ip-badge--scratch">Proposal</span>
              <b className="ip-proposal-name">{p.name}</b>
              <span className="ip-scratch-meta">
                {p.variants.length} {p.variants.length === 1 ? "variant" : "variants"} · not in repo
              </span>
            </div>
            <div className="ip-proposal-body" onPointerDown={down(i.id, p.name)} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
              {url ? (
                <iframe key={reloadKey ?? 0} className="ip-proposal-frame" title={`Proposal ${p.name}`} src={url} tabIndex={-1} />
              ) : (
                <span className="ip-scratch-meta">The app isn't running, so the proposal can't render.</span>
              )}
            </div>
          </div>
        );
      })}
    </>
  );
}

/** A screen draft's takes (#138): the draft's slug, its take letters in order, and the picked one (intent.md `status: picked B`). */
export interface DraftTakesInfo {
  slug: string;
  takes: readonly string[];
  picked?: string | undefined;
}

/**
 * What the canvas shows for a screen at `route` (#138): the draft's takes when the route is a screen draft's hidden
 * page (`/__inspa/proto/<slug>`) and `GET /api/prototypes` lists more than one take for it, else null (one take is
 * the plain frame: one result by default). Letters that aren't a single A-Z are dropped, and a `picked` that isn't
 * one of the takes is ignored, so a stale or odd reply never draws a broken take.
 */
export function draftTakesFor(
  route: string | null | undefined,
  prototypes: ReadonlyArray<{ slug: string; takes?: readonly string[] | undefined; picked?: string | undefined }> | null | undefined,
): DraftTakesInfo | null {
  const slug = prototypeSlugOf(route);
  if (!slug || !prototypes) return null;
  const p = prototypes.find((x) => x.slug === slug);
  const takes = [...new Set((Array.isArray(p?.takes) ? p.takes : []).filter((l) => typeof l === "string" && /^[A-Z]$/.test(l)))];
  if (takes.length < 2) return null;
  const picked = p?.picked && takes.includes(p.picked) ? p.picked : undefined;
  return picked ? { slug, takes, picked } : { slug, takes };
}

/** The hidden page take `letter` of screen draft `slug` renders at: A the plain route, any other `?take=<letter>` (cli `prototypeTakeRoute`). */
export function takeRoute(slug: string, letter: string): string {
  return letter === "A" ? `/__inspa/proto/${slug}` : `/__inspa/proto/${slug}?take=${encodeURIComponent(letter)}`;
}

/**
 * A screen draft's takes side by side (#138, master doc › Simple and Pro › MODE-Drafts: `welcome/A.tsx B.tsx C.tsx`):
 * each labelled Take A, Take B, Take C with a live render from its hidden page and Pick. The picked one is marked
 * (`data-picked`, "Picked"); the others stay at rest and are kept: a pick never removes a take. One take shows on
 * its own, with no Pick (one result by default; ×3 is a choice).
 */
export function DraftTakes({
  draft,
  appUrl,
  reloadKey,
  onPick,
}: {
  draft: DraftTakesInfo;
  appUrl: string | null;
  reloadKey?: number | undefined;
  onPick: (slug: string, letter: string) => void | Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const pick = async (letter: string) => {
    setBusy(letter);
    try {
      await onPick(draft.slug, letter);
    } finally {
      setBusy(null);
    }
  };
  const many = draft.takes.length > 1;
  return (
    <div
      className="ip-draft-takes"
      data-testid="draft-takes"
      data-draft={draft.slug}
      style={{ display: "flex", gap: "var(--space-4, 16px)", alignItems: "flex-start" }}
    >
      {draft.takes.map((letter) => {
        const url = sheetUrl(appUrl, takeRoute(draft.slug, letter));
        const picked = draft.picked === letter;
        return (
          <section
            key={letter}
            className="ip-proposal ip-draft-take"
            data-testid="draft-take"
            data-take={letter}
            data-picked={picked ? "" : undefined}
            data-selected={picked ? "" : undefined}
            aria-label={`Take ${letter}`}
            style={{ position: "relative", flex: "1 1 0", minWidth: 0 }}
          >
            <div className="ip-proposal-head">
              <b className="ip-proposal-name">Take {letter}</b>
              {picked ? <span className="ip-scratch-meta">Picked</span> : null}
              {many && !picked ? (
                <button type="button" className="ip-toggle" disabled={busy !== null} onClick={() => void pick(letter)}>
                  {busy === letter ? "Picking…" : "Pick"}
                </button>
              ) : null}
            </div>
            <div className="ip-proposal-body">
              {url ? (
                <iframe key={reloadKey ?? 0} className="ip-proposal-frame" title={`Take ${letter} of ${draft.slug}`} src={url} tabIndex={-1} />
              ) : (
                <span className="ip-scratch-meta">The app isn't running, so this take can't render.</span>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/**
 * The draft import warning on a selected proposal (#392; master doc › MODE-Drafts, "Rules that keep drafts honest" and
 * "What each depth shows": Errors). `GET /api/proposals` adds `draftImports` to a proposal whose draft imports
 * something the app couldn't, or that an app file imports. Every depth gets the plain sentence; a depth that shows file
 * paths also lists each `file:line specifier (rule)`. A clean proposal renders nothing.
 */
export function DraftImportsNote({ raw }: { raw: unknown }) {
  const depth = useDepth();
  const notice = draftImportNotice(raw, depth);
  if (!notice) return null;
  return (
    <div className="ip-cp-section ip-guard ip-guard-warn" role="alert" data-testid="proposal-draft-imports">
      <span className="ip-guard-head">{notice.sentence}</span>
      {notice.lines.length > 0 && (
        <ul className="ip-guard-list" aria-label="Imports across the draft boundary">
          {notice.lines.map((l) => (
            <li key={l}>
              <code>{l}</code>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The right panel's Design for a selected proposal. */
export function ProposalPanel({ proposal, actions, onClose }: { proposal: ProposalInfo; actions: ProposalActions; onClose: () => void }) {
  const [name, setName] = useState(proposal.name);
  const [ask, setAsk] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Promote's confirmation: the other spots with the same markup, each ticked to be swapped too. */
  const [spots, setSpots] = useState<{ list: ProposalSpot[]; on: Set<string> } | null>(null);
  useEffect(() => {
    setName(proposal.name);
    setSpots(null);
    setError(null);
  }, [proposal.name]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const rename = () => {
    const to = name.trim();
    if (to === proposal.name) return;
    if (!PROPOSAL_NAME.test(to)) {
      setError("Use PascalCase letters and digits, starting with a capital (e.g. StatusCell).");
      return;
    }
    void run("rename", () => actions.rename(proposal.name, to));
  };
  const promptIt = (text: string) => run("prompt", () => actions.prompt(proposal.name, text));
  const submitAsk = (e: FormEvent) => {
    e.preventDefault();
    if (!ask.trim() || busy) return;
    void promptIt(ask).then(() => setAsk(""));
  };
  const startPromote = () =>
    run("matches", async () => {
      const list = await actions.matches(proposal.name);
      setSpots({ list, on: new Set() });
    });
  const promote = () => run("promote", () => actions.promote(proposal.name, [...(spots?.on ?? [])]));

  return (
    <div className="ip-proposal-panel" data-testid="proposal-panel">
      <div className="ip-cp-head">
        <div className="ip-cp-name">
          <Icon name="component" />
          <input
            className="ip-scratch-name"
            aria-label="Proposal name"
            value={name}
            disabled={!!busy}
            onChange={(e) => setName(e.target.value)}
            onBlur={rename}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setName(proposal.name);
            }}
          />
          <span className="ip-kind-badge ip-badge--scratch">Proposal</span>
        </div>
        <span className="ip-cp-src">
          From the &lt;{proposal.tag}&gt; in {proposal.file.split("/").pop()} · Make it real writes {proposal.target}
        </span>
      </div>
      <DraftImportsNote raw={(proposal as ProposalInfo & { draftImports?: unknown }).draftImports} />
      <div className="ip-cp-section">
        <div className="ip-cp-title">Props it would take</div>
        {proposal.props.length ? (
          <div className="ip-proposal-chips" data-testid="proposal-props">
            {proposal.props.map((p) => (
              <span key={p} className="ip-chip">
                <b>{p}</b>
              </span>
            ))}
          </div>
        ) : (
          <span className="ip-cp-note">None: it renders the same everywhere.</span>
        )}
      </div>
      <div className="ip-cp-section">
        <div className="ip-cp-title">Variants</div>
        <div className="ip-proposal-chips" data-testid="proposal-variants">
          {proposal.variants.map((v) => (
            <span key={v} className="ip-chip">
              {v}
            </span>
          ))}
        </div>
        <div className="ip-proposal-chips" role="group" aria-label="Add variant">
          {VARIANT_CHIPS.map((c) => (
            <button key={c.label} type="button" className="ip-toggle" disabled={!!busy || !proposal.rootSrc} onClick={() => void promptIt(c.prompt)}>
              <Icon name="plus" />
              {c.label}
            </button>
          ))}
        </div>
        <form className="ip-proposal-ask" onSubmit={submitAsk}>
          <input
            className="ip-palette-input"
            aria-label="Prompt the proposal"
            placeholder="Add a variant, or change it…"
            value={ask}
            disabled={!!busy || !proposal.rootSrc}
            onChange={(e) => setAsk(e.target.value)}
          />
          <button type="submit" className="ip-toggle" disabled={!!busy || !ask.trim() || !proposal.rootSrc}>
            Ask
          </button>
        </form>
      </div>
      {spots && (
        <div className="ip-cp-section" data-testid="proposal-matches">
          <div className="ip-cp-title">Make it real</div>
          <span className="ip-cp-note">
            Writes {proposal.target} and uses &lt;{proposal.name} /&gt; in place of the &lt;{proposal.tag}&gt; it came from, as one step.
            {spots.list.length ? " The same markup is also here; tick the spots to swap too:" : " No other spot has the same markup."}
          </span>
          {spots.list.map((s) => (
            <label key={s.src} className="ip-proposal-spot">
              <input
                type="checkbox"
                checked={spots.on.has(s.src)}
                onChange={(e) => {
                  const on = new Set(spots.on);
                  if (e.target.checked) on.add(s.src);
                  else on.delete(s.src);
                  setSpots({ ...spots, on });
                }}
              />
              <span>
                {s.file.split("/").pop()}:{s.line} <code>{s.preview}</code>
              </span>
            </label>
          ))}
        </div>
      )}
      {error && (
        <p className="ip-create-component-error" role="alert" data-testid="proposal-error">
          {error}
        </p>
      )}
      <div className="ip-cp-section">
        <div className="ip-cp-btns">
          {spots ? (
            <>
              <button type="button" className="ip-submit ip-cp-grow" data-testid="proposal-promote-confirm" disabled={!!busy} onClick={() => void promote()}>
                {busy === "promote" ? "Making it real…" : spots.on.size ? `Make it real and swap ${spots.on.size + 1} spots` : "Make it real"}
              </button>
              <button type="button" className="ip-toggle" disabled={!!busy} onClick={() => setSpots(null)}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <button type="button" className="ip-submit ip-cp-grow" data-testid="proposal-promote" disabled={!!busy} onClick={() => void startPromote()}>
                Make it real…
              </button>
              <button
                type="button"
                className="ip-toggle"
                data-testid="proposal-discard"
                disabled={!!busy}
                onClick={() => void run("discard", () => actions.discard(proposal.name))}
              >
                Discard
              </button>
            </>
          )}
        </div>
        <span className="ip-cp-note">Nothing in your repo changes until Make it real. Discard removes the proposal; the screen never changed.</span>
        <button type="button" className="ip-link-btn" onClick={onClose}>
          Back to the session
        </button>
      </div>
    </div>
  );
}
