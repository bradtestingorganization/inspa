/**
 * The host half of Make this ×3 on a shared HTML section (DX-14, #1601; master doc › C07-HtmlCss). The ask itself is
 * built by `sectionTakes.ts` (pure); the composer host (editor2/hostComposer.ts) calls this when a prompt is one.
 */
import { SOLO, toast, type RunsHost } from "@inspa/editor";
import { sectionPageCount, sectionTakesMade, type SectionTakesAsk } from "./sectionTakes.js";

let sectionSeq = 0;
/**
 * DX-14 (#1601, C07): the three takes of a shared section, from `POST /api/explore-drafts`. A run card says it is
 * working while the takes are made; then the canvas reloads its drafts (the set lands beside the page, previewed in
 * place) and a toast says a pick changes every page. A refusal is a failed card in the route's own words.
 */
export async function makeSectionTakes(
  ask: SectionTakesAsk,
  section: string,
  runs: Pick<RunsHost, "store">,
  fail: (prompt: string, error: string) => void,
): Promise<void> {
  const id = `run-section-${Date.now().toString(36)}-${++sectionSeq}`;
  runs.store.getState().add({
    id,
    prompt: ask.prompt,
    state: "running",
    by: SOLO,
    at: Date.now(),
    route: ask.parent.route,
    src: ask.parent.file,
    scope: "element",
    activity: `Making 3 takes of <${section}>`,
  });
  let error: string | undefined;
  try {
    const res = await fetch("/api/explore-drafts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(ask) });
    const answer = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: unknown };
    if (!res.ok || answer.ok === false) error = typeof answer.error === "string" && answer.error ? answer.error : "That didn't work";
  } catch {
    error = "inspa isn't answering";
  }
  runs.store.getState().remove(id);
  if (error) return fail(ask.prompt, error);
  window.dispatchEvent(new Event("inspa:drafts-changed"));
  // C07: how many pages the pick changes, said once.
  const pages = await fetch("/api/sections")
    .then((r) => (r.ok ? r.json() : null))
    .then((a: unknown) => sectionPageCount(a, section))
    .catch(() => undefined);
  toast(sectionTakesMade(section, pages));
}
