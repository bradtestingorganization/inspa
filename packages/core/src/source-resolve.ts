/**
 * The one place a location a client supplied becomes a position in a file to write (#1422).
 *
 * Every edit helper that takes a `file:line:column` goes through `resolveSource` to read, and
 * through `commitSource` to write. Nothing else parses a location or writes the located file: the
 * helpers get a `ResolvedSource` and `commitSource` takes nothing but one, so a route or a helper
 * cannot parse a location on its own terms, or write a file it did not resolve.
 *
 * ## What resolving does
 *   1. the path is normalised once, by the function every write uses (`resolveInsideRoot`), and
 *      anything that does not lead to a file inside the project is refused;
 *   2. the file is read once. That text is what the location is checked against, what the helper
 *      edits (`resolved.code`), and what `commitSource` compares with the file before it writes:
 *      the write is refused if the file is no longer that text (two edits cannot interleave, and
 *      an edit cannot land on a file that changed under it). The check and the write are one
 *      synchronous step.
 *
 * ## Runtime sessions
 * In a project opened through the local proxy with no Inspa plugin (`noteRuntimeSession`; the
 * server says so, never the request), the page reads its locations from the running app, and such
 * a location is only true of one text of its file. There a location must come as a selection
 * token, made by the page at the moment it described the element and never changed after:
 *
 *     src/A.tsx:42:5#<rev>.<mark>
 *
 * `rev` is the identity of the file's text the location was read against (`hashSource`), `mark`
 * that of the 64 characters of source from the element's `<` on (`sourceMark`). The location, the
 * file's text and the place are bound together, and all three must hold of the one text read:
 * line AND column are required, `rev` must be that text's, and that text must have the mark at
 * that line and column. Anything else throws `StaleSourceError`. There is no allowance for a text
 * the file used to have: after any change to the file, Inspa's own edits included, an older
 * token is refused, and the page (or the edit's own answer, see `tokensAfter`) supplies a new one.
 * In any other session a plain `file:line[:column]` resolves as it always did, and a token, when
 * one is given, is still held to.
 *
 * ## Requests
 * A server runs each edit request inside `editRequests.run(context, ...)`. The context carries the
 * tokens the request's locations came with (the transport keeps each token inside its location
 * string; the server takes it out again so the routes see the plain location), and collects what
 * was resolved, what was written, and a refusal, so that the server can answer one way for all routes.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveInsideRoot } from "./context.js";
import { parseSourceLocation, type SourceLocation } from "./source.js";
import { markInspaWrite } from "./write-marks.js";

/** How much of the source, from the `<` of the element on, a mark covers (the overlay's `MARK_LENGTH`). */
export const MARK_LENGTH = 64;

/** Two 32-bit FNV-1a hashes over the UTF-16 code units, without a byte order mark and with `\r\n` read as `\n`. The overlay has the same function. */
export function hashSource(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (let i = start; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13 && text.charCodeAt(i + 1) === 10) continue;
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b) + 0x9e3779b9;
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

export interface SourceMark {
  tag: string;
  text: string;
}

/** The overlay's `sourceMark`: the JSX tag at `line`:`column` (1-based) of `text` and the identity of the source that starts there. Null when no `<tag` is there. */
export function sourceMark(text: string, line: number, column: number): SourceMark | null {
  if (!(line >= 1) || !(column >= 1)) return null;
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (let n = 1; n < line; n++) {
    const next = text.indexOf("\n", at);
    if (next < 0) return null;
    at = next + 1;
  }
  const end = text.indexOf("\n", at);
  if (at + column - 1 >= (end < 0 ? text.length : end)) return null;
  const slice = text
    .slice(at + column - 1, at + column - 1 + MARK_LENGTH * 2)
    .replace(/\r\n/g, "\n")
    .slice(0, MARK_LENGTH);
  const tag = /^<([A-Za-z_$][\w$.:-]*)/.exec(slice);
  return tag ? { tag: tag[1]!, text: hashSource(slice) } : null;
}

// ── tokens ──

const TOKEN = /^([\s\S]*)#([0-9a-f]{16})\.([0-9a-f]{16})$/;

export interface SelectionToken {
  /** The location the token is bound to, exactly as written. */
  location: string;
  rev: string;
  mark: string;
}

/** `src/A.tsx:42:5#<rev>.<mark>` → its parts, or null when the string carries no token. */
export function splitSelectionToken(value: string): SelectionToken | null {
  const m = TOKEN.exec(value);
  return m ? { location: m[1]!, rev: m[2]!, mark: m[3]! } : null;
}

/** The token the page would make for `line`:`column` of `text` (tests, and the server's answer after its own edit). Null when no tag is there. */
export function makeSelectionToken(location: string, text: string, line: number, column: number): string | null {
  const mark = sourceMark(text, line, column);
  return mark ? `${location}#${hashSource(text)}.${mark.text}` : null;
}

// ── sessions ──

const runtimeRoots = new Map<string, number>();
const rootKey = (root: string) => path.resolve(root);

/**
 * `root` is opened through the local proxy and its config has no Inspa plugin: its page's
 * locations come from the runtime lookup, and every location written under it must come as a
 * token. Returns the function that takes it back.
 */
export function noteRuntimeSession(root: string): () => void {
  const k = rootKey(root);
  runtimeRoots.set(k, (runtimeRoots.get(k) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const left = (runtimeRoots.get(k) ?? 1) - 1;
    if (left > 0) runtimeRoots.set(k, left);
    else runtimeRoots.delete(k);
  };
}

export function isRuntimeSession(root: string): boolean {
  return runtimeRoots.has(rootKey(root));
}

// ── requests ──

export type StaleWhy = "location" | "outside" | "no-token" | "rev" | "mark" | "changed";

export const STALE_SOURCE_ERROR =
  "The preview is behind your files: this element's file has changed since the preview drew it. Reload the preview, then select the element again.";
/** #1754: a location the Inspa editor sent without its token, while it holds tokens for its selection. */
export const NO_TOKEN_SELECTED_ERROR =
  "Inspa can't prove which element this change is for: its location came without the proof the editor holds for the selection, so it may be from before the page last changed. Select the element again, then make the change again.";
export const NO_TOKEN_ERROR =
  "This project runs without the Inspa build plugin, so an edit has to prove which element it means: its location must be the selection token the Inspa editor sends (file:line:column#rev.mark). This one is not. Select the element in Inspa and edit it there, or add the build plugin (inspa init).";

/** A location that does not hold of the file as it is. Servers answer it `409 { reason: "stale-source" }`. */
export class StaleSourceError extends Error {
  readonly reason = "stale-source";
  constructor(
    readonly why: StaleWhy,
    /** The location, as the client wrote it. */
    readonly at: string,
    message?: string,
  ) {
    super(message ?? (why === "no-token" || why === "location" || why === "outside" ? NO_TOKEN_ERROR : STALE_SOURCE_ERROR));
    this.name = "StaleSourceError";
  }
}

export interface SourceCommit {
  file: string;
  abs: string;
  before: string;
  after: string;
  /** The edit changed elements in place: none was removed, added or moved (see `commitSource`). */
  elementsKept: boolean;
}

/** What one edit request brought and did. */
export interface EditRequestContext {
  /** The tokens the request's locations came with: location, exactly as the routes see it → its token. */
  tokens: Map<string, string>;
  /**
   * #1754: the request came from the Inspa editor holding its selection's tokens (it sends them with every
   * request): it writes nothing, and tells no agent about an element, from a location that came without a
   * token. A plain location is still read as it always was (a list of the page's places, say).
   */
  strict?: boolean;
  resolved: ResolvedSource[];
  commits: SourceCommit[];
  /** Set when a location of the request was refused: the server answers 409 whatever the route then does. */
  refusal?: StaleSourceError;
  /**
   * Called with every write the request is about to make, before anything is written; throwing refuses it and
   * nothing of that write reaches the disk. #198 guest direct edits check the host's locks here (`guest-edit.ts`).
   */
  beforeCommit?: (commit: Readonly<Pick<SourceCommit, "file" | "abs" | "before" | "after">>) => void;
}

export const editRequests = new AsyncLocalStorage<EditRequestContext>();

export function newEditRequest(tokens: Map<string, string> = new Map(), strict = false): EditRequestContext {
  return { tokens, resolved: [], commits: [], ...(strict ? { strict } : {}) };
}

// ── resolving ──

declare const resolved: unique symbol;

/** A location, resolved for one text of its file. Only `resolveSource` makes one. */
export interface ResolvedSource extends SourceLocation {
  readonly [resolved]: true;
  /** The location as the caller gave it (without its token). */
  readonly input: string;
  /** Absolute path of the file, inside the project. */
  readonly abs: string;
  /** The file's text: read once, and the text every check of this location was made against. */
  readonly code: string;
  /** `hashSource(code)`. */
  readonly rev: string;
  /** It came with a selection token, and the token held. */
  readonly proven: boolean;
}

function refuse(why: StaleWhy, at: string, message?: string): never {
  const error = new StaleSourceError(why, at, message);
  const context = editRequests.getStore();
  if (context && !context.refusal) context.refusal = error;
  throw error;
}

/**
 * Resolve the location `value` (a plain `file:line[:column]`, or a selection token) under `root`.
 * See the top of this file. Throws `StaleSourceError` when the location does not hold; in a session
 * that is not a runtime session, a string that is not a location throws what `parseSourceLocation`
 * throws, and a path outside the project what `resolveInsideRoot` throws, as before.
 */
export function resolveSource(root: string, value: string): ResolvedSource {
  const context = editRequests.getStore();
  const own = splitSelectionToken(value);
  const carried = own ? undefined : context?.tokens.get(value);
  const token = own ?? (carried ? splitSelectionToken(carried) : null);
  const input = own ? own.location : value;
  const runtime = isRuntimeSession(root);

  let location: SourceLocation;
  if (runtime || token) {
    // Exactly `file:line:column`: no trimming, no optional column. What is checked is what is used.
    const m = /^([^\n]+):([1-9]\d{0,6}):([1-9]\d{0,6})$/.exec(input);
    if (!m) return refuse(token ? "location" : "no-token", input);
    location = { file: m[1]!.replace(/\\/g, "/"), line: Number(m[2]), column: Number(m[3]) };
  } else {
    location = parseSourceLocation(input);
  }

  let abs: string;
  try {
    abs = resolveInsideRoot(root, location.file);
  } catch (error) {
    if (runtime || token) return refuse("outside", input);
    throw error;
  }

  let text: string | undefined;
  const read = (): string => (text ??= readFileSync(abs, "utf8"));
  if (runtime || token) {
    if (!token) return refuse("no-token", input);
    try {
      if (!statSync(abs).isFile()) return refuse("outside", input);
      read();
    } catch (error) {
      if (error instanceof StaleSourceError) throw error;
      return refuse("outside", input);
    }
    if (hashSource(text!) !== token.rev) return refuse("rev", input);
    if (sourceMark(text!, location.line, location.column!)?.text !== token.mark) return refuse("mark", input);
    // From here on the file is named the one way the project names it.
    location.file = path.relative(path.resolve(root), abs).split(path.sep).join("/");
  }

  const out = {
    ...location,
    input,
    abs,
    proven: !!token,
    // Without a token the text is read when the helper first asks for it, where it always read it
    // (a missing file is then the helper's own "not found", as before). Either way: once.
    get code() {
      return read();
    },
    get rev() {
      return hashSource(read());
    },
  } as unknown as ResolvedSource;
  context?.resolved.push(out);
  return out;
}

/** `at.code`, as a promise: for helpers that read with `await readFile(...)` and handle its rejection. */
export async function readResolved(at: ResolvedSource): Promise<string> {
  return at.code;
}

/**
 * A project file an edit reaches from a location it has resolved (the file a traced text lives in,
 * a component's own file): no location of its own, but read once and written through
 * `commitSource` like any other, so the write is refused if the file changed since it was read.
 */
export function resolveProjectFile(root: string, file: string): ResolvedSource {
  const abs = resolveInsideRoot(root, file);
  let text: string | undefined;
  const read = (): string => (text ??= readFileSync(abs, "utf8"));
  return {
    file: file.replace(/\\/g, "/"),
    line: 1,
    input: file,
    abs,
    get code() {
      return read();
    },
    get rev() {
      return hashSource(read());
    },
  } as unknown as ResolvedSource;
}

/** `at` as a plain location (what goes into an agent's context, a history step, an answer). */
export function plainLocation(at: ResolvedSource): SourceLocation {
  return { file: at.file, line: at.line, ...(at.column === undefined ? {} : { column: at.column }) };
}

declare const resolvedSelection: unique symbol;

/** The location-bearing fields of a selection (the overlay's, see agent/types.ts). */
interface SelectionLike {
  src: string;
  usage?: string;
  definition?: string;
  also?: readonly { src: string; usage?: string; definition?: string }[];
}

/**
 * A selection every location of which has been resolved: the element, its call site (`usage`),
 * its component's definition, and the same for each other element of a multi-selection. Only
 * `resolveSelection` makes one, and the functions that build an agent's context from a selection
 * take nothing else.
 */
export type ResolvedSelection<S extends SelectionLike = SelectionLike> = S & {
  readonly [resolvedSelection]: true;
  /** The element's own location, resolved. */
  readonly at: ResolvedSource;
};

/**
 * Resolve every location a selection carries, before any of them is used for anything: reading
 * the source around the element, telling an agent where it is, picking a component to preview.
 * One that does not hold refuses the whole selection (`StaleSourceError`), and nothing has been
 * started. A value that is not a location where one is expected throws what `resolveSource` throws.
 */
export function resolveSelection<S extends SelectionLike>(root: string, selection: S): ResolvedSelection<S> {
  const at = resolveSource(root, selection.src);
  const context = editRequests.getStore();
  // #1754: an agent is never told about an element from a location the editor sent without its token.
  const proven = (resolved: ResolvedSource): void => {
    if (context?.strict && !resolved.proven) refuse("no-token", resolved.input, NO_TOKEN_SELECTED_ERROR);
  };
  proven(at);
  // The page's own places (an element, its call site) are proven; a component's definition is the server's.
  const others = (item: { usage?: string; definition?: string }): void => {
    if (typeof item.usage === "string" && item.usage) proven(resolveSource(root, item.usage));
    if (typeof item.definition === "string" && item.definition) resolveSource(root, item.definition);
  };
  others(selection);
  for (const also of selection.also ?? []) {
    if (also.src !== selection.src) proven(resolveSource(root, also.src));
    others(also);
  }
  // A copy, with `at` out of sight: the selection goes on into threads, history and answers as it came.
  return Object.defineProperty({ ...selection }, "at", { value: at, enumerable: false }) as unknown as ResolvedSelection<S>;
}

/**
 * A location that came as an object (`{ file, line, column }`), not as a string: there is no token
 * it could carry, so in a runtime session it cannot be proven and is refused.
 */
export function refuseUnprovable(root: string, target: { file?: unknown; line?: unknown; column?: unknown }): void {
  if (isRuntimeSession(root))
    refuse("no-token", `${String(target.file)}:${String(target.line)}${target.column === undefined ? "" : `:${String(target.column)}`}`);
}

/**
 * An agent's run on a copy of the project made from `commit` (an option's worktree, a preview
 * branch) is about the file as the commit has it, not as it is on disk. Each target that was
 * proven against a text (`rev`) must find that same text in the commit; if the file differs there
 * (changes that are not committed), the place means something else in the copy, and the run is
 * refused before anything is created.
 */
export function assertSourceAtCommit(root: string, commit: string, targets: readonly (SourceLocation | undefined)[]): void {
  for (const target of targets) {
    if (!target?.rev) continue;
    const at = `${target.file}:${target.line}${target.column === undefined ? "" : `:${target.column}`}`;
    let text: string;
    try {
      text = execFileSync("git", ["show", `${commit}:./${target.file}`], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return refuse("changed", at);
    }
    if (hashSource(text) !== target.rev) return refuse("changed", at);
  }
}

let counter = 0;

/**
 * Write `data` as the new text of the file `at` was resolved in. Refused (`StaleSourceError`,
 * `changed`) when the file is no longer the text that was resolved: the comparison and the write
 * are one synchronous step, so of two edits that resolved the same text only one is written.
 *
 * `elementsKept`: the helper says its edit changed elements where they are (a prop, a text, a class)
 * and removed, added or moved none. Only then can the server tell a location's new token (`tokensAfter`):
 * from the two texts alone, a deleted element and its identical next sibling cannot be told apart.
 */
export function commitSource(at: ResolvedSource, data: string, elementsKept = false): void {
  // A request one of whose locations was refused writes nothing, whatever its helper does with the refusal.
  const context = editRequests.getStore();
  const refused = context?.refusal;
  if (refused) throw refused;
  // #1754: nothing is written for a request of the editor one of whose locations came without its token.
  const plain = context?.strict ? context.resolved.find((resolved) => !resolved.proven) : undefined;
  if (plain) refuse("no-token", plain.input, NO_TOKEN_SELECTED_ERROR);
  const before = at.code;
  let now: string | undefined;
  try {
    now = readFileSync(at.abs, "utf8");
  } catch {
    now = undefined;
  }
  if (now !== before) refuse("changed", at.input);
  context?.beforeCommit?.({ file: at.file, abs: at.abs, before, after: data });
  const tmp = `${at.abs}.inspa-${process.pid}-c${++counter}.tmp`;
  try {
    const mode = existsSync(at.abs) ? statSync(at.abs).mode & 0o7777 : undefined;
    writeFileSync(tmp, data, "utf8");
    if (mode !== undefined) chmodSync(tmp, mode);
    markInspaWrite(at.abs);
    replaceFile(tmp, at.abs);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  const commit: SourceCommit = { file: at.file, abs: at.abs, before, after: data, elementsKept };
  editRequests.getStore()?.commits.push(commit);
  for (const listener of [...commitListeners]) {
    try {
      listener(commit);
    } catch {
      // a listener's failure is not the edit's
    }
  }
}

/** `rename` over a file: Windows refuses it while another program (the dev server, a virus scan) is reading that file, so it is tried again for up to half a second. */
function replaceFile(from: string, to: string): void {
  for (let left = 25; ; left--) {
    try {
      return renameSync(from, to);
    } catch (error) {
      if (!left || process.platform !== "win32" || !/^(EPERM|EACCES|EBUSY)$/.test((error as NodeJS.ErrnoException).code ?? "")) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

const commitListeners = new Set<(commit: SourceCommit) => void>();

/**
 * Be told of each write `commitSource` makes, after it is made (#1586: the shared selection carries
 * its locations over Inspa's own in-place edits). Returns the function that stops it.
 */
export function onSourceCommit(listener: (commit: SourceCommit) => void): () => void {
  commitListeners.add(listener);
  return () => void commitListeners.delete(listener);
}

/**
 * Whether the element at `line`:`column` of `before` is still the element at `line`:`column` of
 * `after`, from the two texts alone: everything before its `<` is unchanged (so it starts where it
 * did) and the same tag is there. Only true of an edit that changed elements in place (`elementsKept`):
 * after one that removed an element, its identical next sibling would pass for it.
 */
export function sameElementAfter(before: string, after: string, line: number, column: number): boolean {
  let offset = before.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (let n = 1; n < line && offset >= 0; n++) offset = before.indexOf("\n", offset) + 1 || -1;
  if (offset < 0) return false;
  offset += column - 1;
  if (before.slice(0, offset) !== after.slice(0, offset)) return false;
  const was = sourceMark(before, line, column);
  const now = sourceMark(after, line, column);
  return !!was && !!now && was.tag === now.tag;
}

/**
 * After a request's own writes: the new token of each location it resolved that can be told
 * exactly. That is a location whose file was written once, by an edit that changed elements in
 * place, where everything before the element's `<` is unchanged (so it starts where it did) and
 * the same tag is still there. For any other location the page has to describe the element again.
 */
export function tokensAfter(context: EditRequestContext): Record<string, string> {
  const out: Record<string, string> = {};
  for (const at of context.resolved) {
    const writes = context.commits.filter((commit) => commit.abs === at.abs);
    if (writes.length !== 1 || !writes[0]!.elementsKept || at.column === undefined) continue;
    const { before, after } = writes[0]!;
    if (!sameElementAfter(before, after, at.line, at.column)) continue;
    out[at.input] = `${at.input}#${hashSource(after)}.${sourceMark(after, at.line, at.column)!.text}`;
  }
  return out;
}
