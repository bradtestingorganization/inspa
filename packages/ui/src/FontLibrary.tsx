/**
 * Font library (#341): the Inspector's **Add font…**. Search Google Fonts (a bundled
 * list on the server, `GET /api/fonts?q=`) or pick a local font file; adding one writes
 * the `@import` / `@font-face` and a new `--font-<name>` token into the repo's tokens
 * file (`POST /api/fonts`). That is a change to the shared design system, so it says so
 * here and is its own "Design system" step in History and the handoff.
 */
import { useEffect, useState } from "react";

export type FontCategory = "sans-serif" | "serif" | "display" | "handwriting" | "monospace";
export interface LibraryFont {
  family: string;
  category: FontCategory;
}
export type FontMediaType = "font/woff2" | "font/woff" | "font/ttf" | "font/otf";
export type AddFontRequest =
  | { source: "google"; family: string; category?: FontCategory }
  | { source: "local"; family: string; category?: FontCategory; mediaType: FontMediaType; data: string };
export interface AddFontResult {
  family: string;
  token: string;
  tokensFile: string;
  files: string[];
}

export interface FontApi {
  search(q: string): Promise<LibraryFont[]>;
  add(req: AddFontRequest): Promise<AddFontResult>;
}

/** `brand-sans.woff2` → `font/woff2`; undefined for anything that isn't a font file. */
export function fontMediaType(fileName: string): FontMediaType | undefined {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase();
  return ext === "woff2" ? "font/woff2" : ext === "woff" ? "font/woff" : ext === "ttf" ? "font/ttf" : ext === "otf" ? "font/otf" : undefined;
}

/** `brand-sans_bold.woff2` → `Brand Sans Bold`: a family name suggestion from a file name. */
export function familyFromFile(fileName: string): string {
  const stem = fileName.replace(/\.[^.]+$/, "").replace(/[-_.]+/g, " ").trim();
  return stem.replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 60);
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function FontLibrary({
  api,
  disabled,
  onAdded,
  onClose,
}: {
  api: FontApi;
  disabled: boolean;
  onAdded: (r: AddFontResult) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<LibraryFont[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<{ name: string; mediaType: FontMediaType; data: string } | null>(null);
  const [fileFamily, setFileFamily] = useState("");

  useEffect(() => {
    let live = true;
    api.search(q).then(
      (r) => live && setResults(r),
      () => live && setResults([]),
    );
    return () => {
      live = false;
    };
  }, [api, q]);

  const add = async (req: AddFontRequest) => {
    setBusy(true);
    setError(null);
    try {
      onAdded(await api.add(req));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const typed = q.trim();
  const exact = results.some((f) => f.family.toLowerCase() === typed.toLowerCase());

  return (
    <div className="ip-insp-fonts" role="group" aria-label="Font library">
      <p className="ip-tokens-note" data-testid="font-ds-note">
        Design-system change: adds a <code>--font-*</code> token to your tokens file for everyone. It is its own step in
        History and is flagged in the handoff.
      </p>
      <input
        className="ip-insp-input"
        aria-label="Search Google Fonts"
        placeholder="Search Google Fonts"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        disabled={disabled || busy}
        spellCheck={false}
      />
      <ul className="ip-insp-font-list">
        {results.map((f) => (
          <li key={f.family}>
            <button
              type="button"
              className="ip-insp-suggest"
              onClick={() => void add({ source: "google", family: f.family, category: f.category })}
              disabled={disabled || busy}
            >
              Add {f.family}
            </button>{" "}
            <span className="ip-tokens-sub">{f.category}</span>
          </li>
        ))}
        {typed && !exact && (
          <li>
            <button
              type="button"
              className="ip-insp-suggest"
              onClick={() => void add({ source: "google", family: typed })}
              disabled={disabled || busy}
            >
              Add "{typed}" from Google Fonts
            </button>
          </li>
        )}
      </ul>
      <label className="ip-tokens-sub">
        Or a local font file (.woff2, .woff, .ttf, .otf){" "}
        <input
          type="file"
          accept=".woff2,.woff,.ttf,.otf"
          aria-label="Local font file"
          disabled={disabled || busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const mediaType = fontMediaType(f.name);
            if (!mediaType) return setError("Pick a .woff2, .woff, .ttf or .otf file");
            void f.arrayBuffer().then((buf) => {
              setFile({ name: f.name, mediaType, data: toBase64(buf) });
              setFileFamily(familyFromFile(f.name));
            });
          }}
        />
      </label>
      {file && (
        <div className="ip-insp-font-file">
          <input
            className="ip-insp-input"
            aria-label="Font family name"
            value={fileFamily}
            onChange={(e) => setFileFamily(e.target.value)}
            disabled={disabled || busy}
          />
          <button
            type="button"
            className="ip-insp-suggest"
            disabled={disabled || busy || !fileFamily.trim()}
            onClick={() => void add({ source: "local", family: fileFamily.trim(), mediaType: file.mediaType, data: file.data })}
          >
            Add {file.name}
          </button>
        </div>
      )}
      {error && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="ip-cancel" onClick={onClose} disabled={busy}>
        Close
      </button>
    </div>
  );
}
