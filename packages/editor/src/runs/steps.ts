/**
 * What the agent did, in plain words: its raw steps ("Read src/billing/InvoicesPage.tsx", "Edited src/ui/StatusPill.tsx",
 * "Run npx tsc") as a few lines with no file, tool or command names. Steps of one kind in a row are one line.
 */
import type { ChatMessage } from "./chats.js";

export type StepKind = "look" | "change" | "check" | "use" | "read";
export interface StepLine {
  kind: StepKind;
  text: string;
}

const words = (name: string) =>
  name
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/[-_.]+/g, " ")
    .trim()
    .toLowerCase();
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** File names that say nothing by themselves: the folder they are in does. */
const PLAIN = /^(?:index|page|route|layout|template|default|_layout|__root|main|app|_app|_document|root)$/i;
const FOLDERS = /^(?:src|app|pages|routes|components|features|modules|lib|packages|apps|web|client|\(.*\)|_.*|\$.*|\[.*\])$/i;

/** A file as the part of the app it is: "the Invoices page", "the status pill", "the colors and styles". */
export function partOf(file: string): string {
  const dirs = file.replace(/:\d+(?::\d+)?$/, "").split("/");
  const last = dirs.pop() ?? "";
  if (/(?:^|\/)inspa\/drafts\/.*\/prototype\.json$/.test(file)) return "the prototype";
  if (/\.(?:css|scss|sass|less)$|^tailwind\.config\./i.test(last)) return "the colors and styles";
  if (/\.(?:png|jpe?g|svg|webp|gif|avif|ico|woff2?)$/i.test(last)) return "the pictures and fonts";
  if (/\.(?:json|ya?ml|toml|md|mdc|lock|env.*)$|config\.[cm]?[jt]s$|^\./i.test(last)) return "how the project is set up";
  if (/(?:^|\/)inspa\/drafts\//.test(file)) return "the prototype";
  const base = last.replace(/(?:\.(?:test|spec|stories|module|lazy|client|server|d))*\.[a-z]+$/i, "").replace(/^\[?\$?|\]$/g, "");
  const folder = [...dirs].reverse().find((d) => !FOLDERS.test(d));
  if (/^(?:layout|template|_layout|__root|_app|_document|root|main|app)$/i.test(base)) return "what every page shares";
  if (PLAIN.test(base)) return folder ? `the ${upper(words(folder))} page` : "the home page";
  const page = /^(.+?)[-_]?(?:page|screen|view)$/i.exec(base);
  if (page) return `the ${upper(words(page[1]!))} page`;
  if (/(?:^|\/)(?:pages|routes|app)(?:\/|$)/i.test(dirs.join("/")) && !dirs.includes("components")) return `the ${upper(words(base))} page`;
  if (/\.[cm]?[jt]s$/i.test(last)) return "how it works";
  return `the ${words(base)}`;
}

/** An MCP server the person added, by its id: `mcp__my_notion__search` in Claude Code, `my_notion: search` in Codex. */
const SERVER = /^(?:mcp__)?my_([a-z0-9_]+?)(?:__|: )/;

/** Saved context as a run finds it (core `context-files.ts`): the name it was given. */
const CONTEXT = /(?:\.inspa|(?:^|[\s/])inspa)\/context\/(?:this-design\/)?([^/*]+?)\s*$/;
const contextTitle = (name: string) => name.replace(/\.frames\.jpg$/, "").replace(/\.(?:link|chat|transcript)\.md$|\.[a-z0-9]{1,10}$/i, "");

function kindOf(activity: string): StepKind {
  if (SERVER.test(activity)) return "use";
  if (CONTEXT.test(activity)) return "read";
  if (/^(?:Edit|Writ|Wrote|Creat|Delet|Add|Chang)/.test(activity)) return "change";
  return /^(?:Run|Bash|command)\b/i.test(activity) ? "check" : "look";
}

const list = (parts: string[]) => {
  if (parts.length > 3) return `${parts.slice(0, 2).join(", ")} and ${parts.length - 2} more`;
  return parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
};
const DONE = { look: "Looked at", change: "Changed", check: "Ran a quick check", use: "Used", read: "Read" } as const;
const DOING = { look: "Looking at", change: "Changing", check: "Running a quick check", use: "Using", read: "Reading" } as const;

/** The steps as lines; with `going`, the last one is still happening. */
export function stepLines(steps: ChatMessage["steps"], going = false): StepLine[] {
  const groups: Array<{ kind: StepKind; parts: string[] }> = [];
  for (const s of steps) {
    const kind = kindOf(s.activity);
    const path = s.file ?? /^\w+ ([^\s*]+\.\w+)$/.exec(s.activity)?.[1];
    const server = SERVER.exec(s.activity)?.[1];
    const context = kind === "read" && CONTEXT.exec(s.activity)?.[1];
    const part = context ? [contextTitle(context)] : server ? [upper(words(server))] : kind === "check" ? [] : path ? [partOf(path)] : [];
    const at = groups.at(-1);
    if (at?.kind === kind) at.parts = [...new Set([...at.parts, ...part])];
    else groups.push({ kind, parts: part });
  }
  return groups.map(({ kind, parts }, i) => {
    const verb = (going && i === groups.length - 1 ? DOING : DONE)[kind];
    if (kind === "read") return { kind, text: `${verb} ${list(parts)} from your context` };
    return { kind, text: kind === "check" ? verb : `${verb} ${list(parts) || "your app"}` };
  });
}
