/**
 * FakeAgent's open runs (#1133): a prompt sent with nothing selected. Deterministic, for tests:
 *
 * - **Plan** (`fakeOpenPlan`): a request about every screen ("every screen", "all pages", "everywhere", "whole app")
 *   plans the first shared shell file (`openRun.shell`, else the router-less app's first imported component, else its
 *   entry) for `*`. Otherwise the screen the prompt names (a word of its route or name, singular or plural), else the
 *   screen in focus, else the first on the canvas, else the first with a page file. An app with no router plans the
 *   entry's file the prompt names by its base name, else the first component the entry imports, else the entry.
 * - **Edit** (`fakeOpenEdit`): appends one line, `// FakeAgent open run: <prompt>`, to each file of the plan (never
 *   its stylesheets), and says which files and screens it changed.
 */
import { readFile } from "node:fs/promises";
import { describeOpenPlan, planScreens, type OpenPlan, type OpenScreen } from "./open-run.js";
import { resolveInside } from "./paths.js";
import { writeFileAtomic } from "./atomic-write.js";
import type { EditResult, EditTask, RunOptions } from "./adapter.js";

/** The line the fake appends to each planned file (then the prompt, on one line). */
export const FAKE_OPEN_LINE = "// FakeAgent open run: ";

const EVERY_SCREEN = /\b(?:every|all|each)\s+(?:screens?|pages?|routes?)\b|\beverywhere\b|\bwhole app\b/i;

/** The words a screen goes by: its route's segments and its name, each also without a plural `s`. */
function screenWords(s: OpenScreen): string[] {
  const words = [...s.route.split(/[/_-]+/), ...(s.name ?? "").split(/\s+/)]
    .map((w) => w.toLowerCase())
    .filter((w) => w.length >= 3 && !w.startsWith(":") && !w.startsWith("$") && !w.startsWith("["));
  return [...new Set(words.flatMap((w) => (w.endsWith("s") ? [w, w.slice(0, -1)] : [w])))];
}

const baseName = (file: string) => (file.split("/").pop() ?? file).replace(/\.[^.]+$/, "").toLowerCase();
const isComponent = (file: string) => /\.(?:tsx|jsx)$/.test(file);

/** The fake's plan for an open run (see the module comment), or undefined when there is nothing to plan. */
export function fakeOpenPlan(task: Pick<EditTask, "prompt" | "openRun">): OpenPlan | undefined {
  const ctx = task.openRun;
  if (!ctx) return undefined;
  const prompt = task.prompt.toLowerCase();
  const entry = ctx.entry ?? [];
  if (EVERY_SCREEN.test(prompt)) {
    const file = ctx.shell?.[0] ?? entry.slice(1).find(isComponent) ?? entry[0] ?? ctx.screens.find((s) => s.file)?.file;
    if (file) return { items: [{ file, ...(ctx.screens.length ? { screen: "*" } : {}), why: "shared by every screen" }] };
  }
  const withFile = ctx.screens.filter((s) => s.file);
  const named = withFile.filter((s) => screenWords(s).some((w) => new RegExp(`\\b${w}\\b`).test(prompt)));
  const pick =
    named.find((s) => s.route === ctx.focus) ??
    named[0] ??
    withFile.find((s) => s.route === ctx.focus) ??
    withFile.find((s) => ctx.visible?.includes(s.route)) ??
    withFile[0];
  if (pick) return { items: [{ file: pick.file!, screen: pick.route, why: `the ${pick.name ?? pick.route} screen` }] };
  const file = entry.find((f) => prompt.includes(baseName(f))) ?? entry.slice(1).find(isComponent) ?? entry[0];
  return file ? { items: [{ file, why: "the app's own component" }] } : undefined;
}

/** The fake's open-run edit: one line appended to each planned file. */
export async function fakeOpenEdit(task: EditTask, opts: RunOptions, usage: EditResult["usage"]): Promise<EditResult> {
  const plan = task.openRun?.plan;
  if (!plan) throw new Error("FakeAgent: an open run edits only after its plan");
  const emit = opts.onEvent ?? (() => {});
  const line = `${FAKE_OPEN_LINE}${task.prompt.replace(/\s+/g, " ").trim()}`;
  const changed: string[] = [];
  for (const { file } of plan.items) {
    const { abs, rel } = resolveInside(opts.cwd, file);
    const source = await readFile(abs, "utf8");
    const next = `${source}${source.endsWith("\n") ? "" : "\n"}${line}\n`;
    opts.beforeWrite?.(abs, { text: next });
    await writeFileAtomic(abs, next, "utf8");
    opts.afterWrite?.(abs);
    changed.push(rel);
    emit({ type: "file-changed", message: `Edited ${rel}`, file: rel });
  }
  const screens = planScreens(plan);
  const where = screens.length ? ` for ${screens.map((s) => (s === "*" ? "every screen" : s)).join(", ")}` : "";
  // OP-3 (#1308): it ignores reference images and marks, but says how many it received.
  const images = task.images?.length ?? 0;
  const marks = task.context.marks?.length ?? 0;
  const got = [images ? `${images} reference image${images === 1 ? "" : "s"}` : "", marks ? `${marks} mark${marks === 1 ? "" : "s"}` : ""].filter(Boolean);
  if (images) emit({ type: "status", message: `FakeAgent: received ${images} image${images === 1 ? "" : "s"}` });
  const summary = `FakeAgent open run changed ${changed.join(", ")}${where} (plan: ${describeOpenPlan(plan).join("; ")})${got.length ? ` (with ${got.join(" and ")})` : ""}`;
  emit({ type: "status", message: summary });
  return { changedFiles: [...changed].sort(), summary, headline: "Made the change you asked for", ...(usage ? { usage } : {}) };
}
