/**
 * @agent asks (E13 PP-7, a "proposed run"): a reviewer can't prompt an agent but can ask. The ask is kept here until an editor
 * runs it with their own agent or declines it. A decline's reason goes back to the pin's thread (the caller replies).
 *
 * Kept in `<root>/.inspa/asks.json` (scratch, never committed).
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { ensureScratchDir } from "../scratch.js";

export interface AgentAsk {
  id: string;
  /** Who asked, and the role they have here. */
  from: string;
  role?: string;
  /** What they asked ("@agent show overdue as its own bar"). */
  text: string;
  /** The pin the ask was made on, and the element it is on. */
  noteId?: string;
  src?: string;
  component?: string;
  route?: string;
  status: "open" | "ran" | "declined";
  reason?: string;
  at: string;
}

export class AskError extends Error {}

const MAX = 100;
const file = (root: string) => join(resolve(root), ".inspa", "asks.json");
const clip = (v: unknown, n: number): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : undefined);

export async function listAsks(root: string): Promise<AgentAsk[]> {
  try {
    const v = JSON.parse(await readFile(file(root), "utf8")) as { asks?: unknown };
    return (Array.isArray(v.asks) ? (v.asks as AgentAsk[]) : []).filter((p) => p && typeof p.id === "string" && typeof p.text === "string");
  } catch {
    return [];
  }
}

async function save(root: string, asks: AgentAsk[]): Promise<void> {
  await ensureScratchDir(root);
  const f = file(root);
  await mkdir(join(f, ".."), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify({ asks }, null, 2) + "\n", "utf8");
  await rename(tmp, f);
}

export async function addAsk(root: string, input: Partial<Omit<AgentAsk, "id" | "status" | "at">>): Promise<AgentAsk> {
  const text = clip(input.text, 2000);
  if (!text) throw new AskError("An ask needs some text.");
  const all = await listAsks(root);
  const p: AgentAsk = {
    id: randomBytes(6).toString("hex"),
    from: clip(input.from, 80) ?? "Someone",
    ...(clip(input.role, 40) ? { role: clip(input.role, 40)! } : {}),
    text,
    ...(clip(input.noteId, 40) ? { noteId: clip(input.noteId, 40)! } : {}),
    ...(clip(input.src, 300) ? { src: clip(input.src, 300)! } : {}),
    ...(clip(input.component, 120) ? { component: clip(input.component, 120)! } : {}),
    ...(clip(input.route, 500) ? { route: clip(input.route, 500)! } : {}),
    status: "open",
    at: new Date().toISOString(),
  };
  await save(root, [...all, p].slice(-MAX));
  return p;
}

/** Mark a proposal run or declined (with the reason, when given). */
export async function decideAsk(root: string, id: string, status: "ran" | "declined", reason?: string): Promise<AgentAsk> {
  const all = await listAsks(root);
  const p = all.find((x) => x.id === id);
  if (!p) throw new AskError(`No ask ${id}.`);
  if (p.status !== "open") throw new AskError("That ask was already answered.");
  p.status = status;
  const r = clip(reason, 500);
  if (r) p.reason = r;
  await save(root, all);
  return p;
}
