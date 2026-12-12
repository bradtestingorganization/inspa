/**
 * Review packet (#575): one self-contained, read-only HTML file for a design session,
 * so a reviewer can see the designer's work with no Cloud, no account and no server.
 *
 *   const session = await pickShareSession(root);            // or pickShareSession(root, id)
 *   const packet = await buildReviewPacket(session);
 *   await writeFile("review.html", packet.html);
 *   if (packet.bytes > REVIEW_PACKET_WARN_BYTES) warn(...);
 *
 * Per step (up to the session's current step; undone steps are left out) the file shows
 * the prompt, the element/component label, the agent's summary, and the before/after
 * screenshots (page and element close-up) inlined as `data:` URIs. Designer notes are
 * listed with their element. Variant steps show the picked option's label and, when they
 * were captured at the pick (#671), every option's screenshot with its summary.
 *
 * MISSION principle 4: no source code and no diffs, only what the designer saw and said.
 * Every piece of text is HTML-escaped; the file carries a Content-Security-Policy of
 * `default-src 'none'` (images from `data:` only, inline style/script), so opening it
 * makes no network requests. It works from `file://` in Chrome, Firefox and Safari.
 *
 * Screenshots are optional (#184): without any, the file still lists every step and says
 * why there are no pictures.
 */
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { stepElement } from "../session/handoff.js";
import { listNotes, type DesignerNote } from "../session/notes.js";
import { listSessions, loadSession, type Checkpoint, type CheckpointKind, type Session } from "../session/session.js";
import { readStepShots, shotsDir, type OptionShot, type SideShots, type StepShots } from "../session/shots.js";
import { localInspaCommand } from "../inspa-command.js";

/** Above this size the CLI warns that the file may be slow to open or too big to email. */
export const REVIEW_PACKET_WARN_BYTES = 20 * 1024 * 1024;

/** A screenshot inlined into the packet. */
export interface ReviewImage {
  /** `data:image/png;base64,…` */
  src: string;
  bytes: number;
}

export interface ReviewSide {
  page?: ReviewImage;
  element?: ReviewImage;
  /** Why this side has no screenshots, in plain words. */
  skipped?: string;
}

export interface ReviewStep {
  n: number;
  kind: CheckpointKind;
  prompt?: string;
  summary?: string;
  /** `InvoiceTable · src/InvoiceTable.tsx:42`, when the step targeted an element. */
  element?: string;
  /** Other elements the same edit ran on (multi-select). */
  also?: string[];
  route?: string;
  at: string;
  before?: ReviewSide;
  after?: ReviewSide;
  /** Variant steps (#671): every option of the set, picked one marked. */
  options?: ReviewOption[];
}

/** One option of a variant step (#671). */
export interface ReviewOption {
  letter: string;
  /** `Option B (Bold)`. */
  label: string;
  summary?: string;
  picked?: boolean;
  page?: ReviewImage;
  /** Why this option has no screenshot, in plain words. */
  skipped?: string;
}

export interface ReviewNote {
  n: number;
  element: string;
  route?: string;
  text: string;
  detached?: boolean;
}

/** Everything the HTML is rendered from (no file system access needed to render). */
export interface ReviewData {
  sessionId: string;
  name: string;
  createdAt: string;
  /** When the packet was made (ISO). */
  generatedAt: string;
  steps: ReviewStep[];
  notes: ReviewNote[];
}

export interface ReviewPacket {
  html: string;
  /** UTF-8 size of `html`. */
  bytes: number;
  /** Number of screenshots inlined. */
  shots: number;
  steps: number;
  notes: number;
  data: ReviewData;
}

/** Thrown when there is no session to share (or the given id is unknown). */
export class ShareError extends Error {}

function headOf(root: string): Promise<string | undefined> {
  return new Promise((done) => {
    const child = spawn("git", ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], {
      cwd: root,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.on("error", () => done(undefined));
    child.on("close", (code) => done(code === 0 ? out.trim() : undefined));
  });
}

/**
 * The session to share: `id` when given, else the "current" one, the same session
 * `inspa` picks up (newest whose base commit is still HEAD), else the newest one.
 */
export async function pickShareSession(root: string, id?: string): Promise<Session> {
  if (id) {
    try {
      return await loadSession(root, id);
    } catch (e) {
      throw new ShareError((e as Error).message);
    }
  }
  const list = await listSessions(root);
  if (!list.length) {
    throw new ShareError(`No design session in ${root}. Run \`${localInspaCommand()}\` here and make a change first.`);
  }
  const head = await headOf(root);
  return list.filter((s) => s.base === head).pop() ?? list[list.length - 1]!;
}

async function inline(dir: string, name: string | undefined): Promise<ReviewImage | undefined> {
  if (!name || !/^\d{1,5}-((before|after)-(page|element)|option-[a-z]{1,3})\.png$/.test(name)) return undefined;
  try {
    const buf = await readFile(join(dir, name));
    return { src: `data:image/png;base64,${buf.toString("base64")}`, bytes: buf.length };
  } catch {
    return undefined;
  }
}

async function side(dir: string, s: SideShots | undefined): Promise<ReviewSide | undefined> {
  if (!s) return undefined;
  const page = await inline(dir, s.page);
  const element = await inline(dir, s.element);
  const out: ReviewSide = { ...(page ? { page } : {}), ...(element ? { element } : {}) };
  if (!page && !element) out.skipped = s.skipped ?? "the screenshots are missing";
  return out;
}

async function options(dir: string, list: OptionShot[] | undefined): Promise<ReviewOption[] | undefined> {
  if (!Array.isArray(list) || !list.length) return undefined;
  const out: ReviewOption[] = [];
  for (const o of list) {
    if (!o || typeof o.letter !== "string" || typeof o.label !== "string") continue;
    const page = await inline(dir, o.page);
    out.push({
      letter: o.letter,
      label: o.label,
      ...(typeof o.summary === "string" && o.summary ? { summary: o.summary } : {}),
      ...(o.picked ? { picked: true } : {}),
      ...(page ? { page } : { skipped: o.skipped ?? "the screenshot is missing" }),
    });
  }
  return out.length ? out : undefined;
}

function noteElement(n: Pick<DesignerNote, "component" | "src">): string {
  return stepElement(n) ?? "";
}

/** Gather a session's steps, notes and screenshots (reads `.inspa/` only). */
export async function collectReviewData(session: Session, now: Date = new Date()): Promise<ReviewData> {
  const dir = shotsDir(session.root, session.id);
  const shots = new Map<number, StepShots>((await readStepShots(session)).map((s) => [s.n, s]));
  const steps: ReviewStep[] = [];
  const upTo = Math.min(session.cur, session.checkpoints.length - 1);
  for (let n = 1; n <= upTo; n++) {
    const cp: Checkpoint = session.checkpoints[n]!;
    const m = shots.get(n);
    const before = await side(dir, m?.before);
    const after = await side(dir, m?.after);
    const opts = cp.kind === "variant" ? await options(dir, m?.options) : undefined;
    const element = stepElement(cp);
    steps.push({
      n,
      kind: cp.kind,
      ...(cp.prompt ? { prompt: cp.prompt } : {}),
      ...(cp.summary ? { summary: cp.summary } : {}),
      ...(element ? { element } : {}),
      ...(cp.also?.length ? { also: cp.also.map((a) => stepElement(a) ?? a.src) } : {}),
      ...(cp.route ? { route: cp.route } : {}),
      at: cp.at,
      ...(before ? { before } : {}),
      ...(after ? { after } : {}),
      ...(opts ? { options: opts } : {}),
    });
  }
  const notes = (await listNotes(session)).map((x) => ({
    n: x.n,
    element: noteElement(x),
    ...(x.route ? { route: x.route } : {}),
    text: x.text,
    ...(x.detached ? { detached: true } : {}),
  }));
  return {
    sessionId: session.id,
    name: session.name,
    createdAt: session.createdAt,
    generatedAt: now.toISOString(),
    steps,
    notes,
  };
}

/** Escape text for HTML element content and quoted attribute values. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"'`]/g, (c) => `&#${c.charCodeAt(0)};`);
}

const KIND_LABEL: Record<CheckpointKind, string> = {
  prompt: "Prompt",
  inspector: "Style edit",
  variant: "Picked option",
  manual: "Manual edit",
  text: "Text edit",
  move: "Move",
  tokens: "Design tokens",
  insert: "Insert",
  swap: "Swap",
  duplicate: "Duplicate",
  delete: "Delete",
  component: "Component edit",
  revert: "Revert",
  pick: "Explore pick",
};

function shotCount(data: ReviewData): number {
  let n = 0;
  for (const s of data.steps) {
    for (const side of [s.before, s.after]) n += (side?.page ? 1 : 0) + (side?.element ? 1 : 0);
    for (const o of s.options ?? []) n += o.page ? 1 : 0;
  }
  return n;
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

/** One figure: a clickable (keyboard: Enter/Space) thumbnail that opens full screen. */
function figure(img: ReviewImage, alt: string): string {
  const a = escapeHtml(alt);
  return `<button type="button" class="shot" data-full aria-label="Open ${a} full screen"><img src="${img.src}" alt="${a}"></button>`;
}

function sideBlock(stepN: number, which: "before" | "after", s: ReviewSide | undefined, hidden: boolean): string {
  const label = which === "before" ? "Before" : "After";
  let inner: string;
  if (!s) inner = `<p class="muted">No ${which} screenshot for this step.</p>`;
  else if (s.skipped && !s.page && !s.element) inner = `<p class="muted">No ${which} screenshot: ${escapeHtml(s.skipped)}.</p>`;
  else {
    inner = (s.page ? figure(s.page, `Step ${stepN}, ${which}: page`) : "") + (s.element ? figure(s.element, `Step ${stepN}, ${which}: element close-up`) : "");
  }
  return `<div class="side" data-side="${which}" role="tabpanel" aria-label="${label}"${hidden ? " hidden" : ""}>${inner}</div>`;
}

/** Variant steps (#671): every option side by side, the picked one marked. */
function optionsBlock(s: ReviewStep): string {
  if (!s.options?.length) return "";
  const items = s.options
    .map((o) => {
      const label = escapeHtml(o.label);
      return (
        `<li class="option${o.picked ? " picked" : ""}">` +
        `<p class="olabel">${label}${o.picked ? ` <span class="tag">Picked</span>` : ""}</p>` +
        (o.page
          ? figure(o.page, `Step ${s.n}, ${o.label}${o.picked ? " (picked)" : ""}`)
          : `<p class="muted">No screenshot: ${escapeHtml(o.skipped ?? "the screenshot is missing")}.</p>`) +
        (o.summary ? `<p>${escapeHtml(o.summary)}</p>` : "") +
        `</li>`
      );
    })
    .join("");
  return `<section class="options" aria-label="Step ${s.n}: all options"><h3>All options</h3><ul>${items}</ul></section>`;
}

function stepBlock(s: ReviewStep): string {
  const hasShots = !!(s.before?.page || s.before?.element || s.after?.page || s.after?.element);
  const optionShots = !!s.options?.some((o) => o.page);
  const meta: string[] = [];
  if (s.element) meta.push(`<dt>Element</dt><dd>${escapeHtml(s.element)}</dd>`);
  if (s.also?.length) meta.push(`<dt>Also</dt><dd>${s.also.map(escapeHtml).join(", ")}</dd>`);
  if (s.route) meta.push(`<dt>Page</dt><dd>${escapeHtml(s.route)}</dd>`);
  if (s.summary) meta.push(`<dt>${s.kind === "variant" ? "Option" : "Result"}</dt><dd>${escapeHtml(s.summary)}</dd>`);
  const title = s.prompt ? escapeHtml(s.prompt) : escapeHtml(s.summary ?? KIND_LABEL[s.kind]);
  const flip = hasShots
    ? `<div class="flip" role="tablist" aria-label="Step ${s.n} screenshots">` +
      `<button type="button" role="tab" data-show="before" aria-selected="false">Before</button>` +
      `<button type="button" role="tab" data-show="after" aria-selected="true">After</button></div>` +
      sideBlock(s.n, "before", s.before, true) +
      sideBlock(s.n, "after", s.after, false)
    : optionShots
      ? ""
      : `<p class="muted">No screenshots for this step${
          s.after?.skipped ? `: ${escapeHtml(s.after.skipped)}` : s.before?.skipped ? `: ${escapeHtml(s.before.skipped)}` : ""
        }.</p>`;
  return (
    `<article class="step" id="step-${s.n}">` +
    `<header><span class="badge">${s.n}</span><span class="kind">${escapeHtml(KIND_LABEL[s.kind])}</span>` +
    `<time datetime="${escapeHtml(s.at)}">${escapeHtml(fmtDate(s.at))}</time></header>` +
    `<h2>${title}</h2>` +
    (meta.length ? `<dl>${meta.join("")}</dl>` : "") +
    flip +
    optionsBlock(s) +
    `</article>`
  );
}

function notesBlock(notes: ReviewNote[]): string {
  if (!notes.length) return "";
  const items = notes
    .map(
      (x) =>
        `<li><span class="badge">${x.n}</span><div><p>${escapeHtml(x.text)}</p>` +
        `<p class="muted">${escapeHtml(x.element)}${x.route ? ` · ${escapeHtml(x.route)}` : ""}${x.detached ? " · element no longer on the page" : ""}</p></div></li>`,
    )
    .join("");
  return `<section class="notes"><h2>Designer notes</h2><ol>${items}</ol></section>`;
}

const STYLE = `
:root{--bg:#f7f7f8;--card:#fff;--text:#16161a;--muted:#5d5d6b;--line:#dedee5;--accent:#4b3df5;--accent-text:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#121216;--card:#1c1c22;--text:#ececf1;--muted:#a3a3b2;--line:#2e2e38;--accent:#8f86ff;--accent-text:#0d0d12}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:960px;margin:0 auto;padding:24px 16px 64px}
h1{font-size:24px;margin:0 0 4px}
h2{font-size:17px;margin:8px 0;overflow-wrap:anywhere}
.muted{color:var(--muted)}
.banner{border:1px solid var(--line);background:var(--card);border-radius:10px;padding:12px 16px;margin:16px 0}
.step,.notes{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin:16px 0}
.step header{display:flex;gap:8px;align-items:center;font-size:13px;color:var(--muted)}
.step time{margin-left:auto}
.badge{display:inline-flex;align-items:center;justify-content:center;min-width:24px;height:24px;border-radius:12px;background:var(--accent);color:var(--accent-text);font-size:12px;font-weight:600;padding:0 6px}
dl{display:grid;grid-template-columns:max-content 1fr;gap:2px 12px;margin:8px 0;font-size:14px}
dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}
.flip{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden;margin:8px 0}
.flip button{border:0;background:transparent;color:var(--text);padding:6px 14px;font:inherit;cursor:pointer}
.flip button[aria-selected=true]{background:var(--accent);color:var(--accent-text)}
.side{display:grid;gap:12px}
.side[hidden]{display:none}
.shot{display:block;padding:0;border:1px solid var(--line);border-radius:8px;background:var(--bg);cursor:zoom-in;max-width:100%}
.shot img{display:block;max-width:100%;height:auto;border-radius:8px}
button:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.options h3{font-size:14px;margin:16px 0 8px;color:var(--muted);font-weight:600}
.options ul{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
.option{border:1px solid var(--line);border-radius:10px;padding:10px}
.option.picked{border:2px solid var(--accent)}
.option p{margin:6px 0 0;font-size:14px;overflow-wrap:anywhere}
.option .olabel{margin:0 0 6px;font-weight:600}
.tag{display:inline-block;background:var(--accent);color:var(--accent-text);border-radius:6px;padding:0 6px;font-size:12px;font-weight:600}
.notes ol{list-style:none;padding:0;margin:0}.notes li{display:flex;gap:10px;margin:10px 0}.notes p{margin:0}
dialog{padding:0;border:0;max-width:100vw;max-height:100vh;width:100vw;height:100vh;background:rgba(0,0,0,.92);color:#fff}
dialog::backdrop{background:rgba(0,0,0,.92)}
dialog .bar{position:fixed;top:0;left:0;right:0;display:flex;gap:8px;align-items:center;padding:10px 16px;background:rgba(0,0,0,.6)}
dialog .bar span{flex:1}
dialog .bar button{background:#fff;color:#000;border:0;border-radius:6px;padding:6px 12px;font:inherit;cursor:pointer}
dialog .stage{height:100%;display:flex;align-items:center;justify-content:center;padding:56px 16px 16px;overflow:auto}
dialog img{max-width:100%;max-height:100%}
footer{margin-top:32px;font-size:13px;color:var(--muted)}
`;

/* Flip before/after per step; open any screenshot full screen in a <dialog> (Esc closes,
   the dialog's Before/After buttons and the B/A keys flip). Plain DOM, no network. */
const SCRIPT = `
(function(){
  function show(step, which){
    step.querySelectorAll('.flip [data-show]').forEach(function(b){b.setAttribute('aria-selected', String(b.getAttribute('data-show')===which));});
    step.querySelectorAll('.side').forEach(function(s){s.hidden = s.getAttribute('data-side')!==which;});
  }
  document.querySelectorAll('.step').forEach(function(step){
    step.querySelectorAll('.flip [data-show]').forEach(function(b){
      b.addEventListener('click', function(){show(step, b.getAttribute('data-show'));});
    });
  });
  var dlg = document.getElementById('full'), img = dlg.querySelector('img'), cap = dlg.querySelector('span');
  var cur = null, opener = null;
  function counterpart(btn){
    var side = btn.closest('.side'); if(!side) return null;
    var step = btn.closest('.step'); var idx = Array.prototype.indexOf.call(side.querySelectorAll('[data-full]'), btn);
    var other = step.querySelector('.side[data-side="'+(side.getAttribute('data-side')==='before'?'after':'before')+'"]');
    return other ? other.querySelectorAll('[data-full]')[idx] || null : null;
  }
  function open(btn){
    cur = btn; var i = btn.querySelector('img'); img.src = i.src; img.alt = i.alt; cap.textContent = i.alt;
    dlg.querySelector('[data-flip]').hidden = !counterpart(btn);
    if(!dlg.open){ if(dlg.showModal) dlg.showModal(); else dlg.setAttribute('open',''); }
    dlg.querySelector('[data-close]').focus();
  }
  function flip(){ var o = cur && counterpart(cur); if(o){ var step = o.closest('.step'); show(step, o.closest('.side').getAttribute('data-side')); open(o); } }
  document.querySelectorAll('[data-full]').forEach(function(b){ b.addEventListener('click', function(){ opener = b; open(b); }); });
  dlg.querySelector('[data-close]').addEventListener('click', function(){ dlg.close ? dlg.close() : dlg.removeAttribute('open'); });
  dlg.querySelector('[data-flip]').addEventListener('click', flip);
  dlg.addEventListener('keydown', function(e){ if(e.key==='b'||e.key==='a'||e.key==='ArrowLeft'||e.key==='ArrowRight'){ e.preventDefault(); flip(); } });
  dlg.addEventListener('close', function(){ img.removeAttribute('src'); if(opener){ var o = opener; opener = null; var sd = cur && cur.closest('.side'); var vis = cur && (!sd || !sd.hidden) ? cur : o; vis.focus(); } });
})();
`;

/** Render the review file. Pure: same data, same HTML. */
export function renderReviewHtml(data: ReviewData): string {
  const shots = shotCount(data);
  const title = `${data.name} · Inspa review`;
  const banner = !data.steps.length
    ? `<div class="banner" role="status">This session has no steps yet: nothing was changed.</div>`
    : shots === 0
      ? `<div class="banner" role="status">This session has no screenshots (they are optional and are taken only when a screenshot browser is available), so this review lists the steps and notes without pictures.</div>`
      : "";
  const csp = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<meta name="generator" content="Inspa share">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>${escapeHtml(data.name)}</h1>
<p class="muted">Design session review · ${data.steps.length} step${data.steps.length === 1 ? "" : "s"} · started ${escapeHtml(fmtDate(data.createdAt))} · read-only</p>
${banner}
${data.steps.map(stepBlock).join("\n")}
${notesBlock(data.notes)}
<footer>Made with Inspa on ${escapeHtml(fmtDate(data.generatedAt))}. Screenshots and notes only: no source code. Session <code>${escapeHtml(data.sessionId)}</code>.</footer>
</main>
<dialog id="full" aria-label="Screenshot full screen">
<div class="bar"><span></span><button type="button" data-flip>Flip before / after</button><button type="button" data-close>Close (Esc)</button></div>
<div class="stage"><img alt=""></div>
</dialog>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

/** Build the review file for a session. */
export async function buildReviewPacket(session: Session, opts: { now?: Date } = {}): Promise<ReviewPacket> {
  const data = await collectReviewData(session, opts.now);
  const html = renderReviewHtml(data);
  return {
    html,
    bytes: Buffer.byteLength(html, "utf8"),
    shots: shotCount(data),
    steps: data.steps.length,
    notes: data.notes.length,
    data,
  };
}
