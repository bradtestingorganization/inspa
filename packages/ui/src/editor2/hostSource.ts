/**
 * `openSource` for the new editor (IN-2, E05 › Select): open `file:line[:col]` in the editor app, the way the frame
 * menu's Open file does for a crash (hostFrameOps.ts). A relative file is resolved against the project root from
 * `/api/config`; the link is a `vscode://file/` URL. The connector popover's Go to source and the inspector's source
 * line both use it. `readSource` is a project file's text, for the Code tab.
 */
import type { EditorCommands } from "@inspa/editor";

type Fetch = (input: string) => Promise<{ json(): Promise<unknown> }>;

/** `file:line[:col]` split into its file and line; null when there is no line. */
export function parseSource(src: string): { file: string; line: number; col?: number } | null {
  const m = /^(.+?):(\d+)(?::(\d+))?$/.exec(src.trim());
  if (!m) return null;
  return { file: m[1]!, line: Number(m[2]), ...(m[3] ? { col: Number(m[3]) } : {}) };
}

/** The editor-app URL for a file and line, with `root` for a relative file. Backslashes become slashes. */
export function sourceUrl(at: { file: string; line: number; col?: number }, root: string): string {
  const abs = at.file.startsWith("/") || /^[A-Za-z]:/.test(at.file) ? at.file : `${root.replace(/\/+$/, "")}/${at.file}`;
  const path = abs.split(String.fromCharCode(92)).join("/").replace(/^\/+/, "");
  return `vscode://file/${path}:${at.line}${at.col ? `:${at.col}` : ""}`;
}

export function sourceCommands(
  f: Fetch = (u) => fetch(u),
  open: (url: string) => void = (url) => void window.open(url, "_self"),
): Pick<EditorCommands, "openSource" | "readSource"> {
  return {
    readSource: async (file) => {
      const r = await f(`/api/file-source?file=${encodeURIComponent(file)}`);
      const body = (await r.json()) as { code?: string; error?: string };
      if (typeof body.code !== "string") throw new Error(body.error ?? "Couldn't read this file.");
      return body.code;
    },
    openSource: (src) => {
      const at = parseSource(src);
      if (!at) return;
      void f("/api/config")
        .then((r) => r.json() as Promise<{ root?: string }>)
        .then(
          (c) => open(sourceUrl(at, c.root ?? "")),
          () => undefined,
        );
    },
  };
}
