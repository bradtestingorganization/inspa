/**
 * One color, text size, space or corner, with the pages in view: change its value and every page shows it at once;
 * Save writes the one line in the code, as a step that can be undone. Until then nothing is written.
 */
import { useEffect, useRef, useState } from "react";
import { useCommands, useSession } from "../stores.js";
import type { LibTokenDefinition, LibTokenRef } from "../panels/commands.js";
import { bytesOf, hexOf, useLibrary, useLibraryApi, useLivePages, useStyles } from "./libraryView.js";
import { useLiveTokenPreview } from "./livePreview.js";
import { contrast, editTarget, modesOf, pxOf, words } from "./model.js";
import { Aside } from "./LibraryStage.js";
import { Seg } from "./PartFields.js";
import { LibraryBack } from "./StageBar.js";

export function StylePanel({ name }: { name: string }) {
  const { go } = useLibraryApi().getState();
  const { panels, libraryEdits, revertSteps } = useCommands();
  const latest = useSession((s) => s.cur);
  const point = useSession((s) => `${s.session}|${s.cur}`);
  const token = useLibrary((s) => s.tokens.find((t) => t.name === name));
  const use = useLibrary((s) => s.data?.uses[name]);
  const parts = useLibrary((s) => s.data?.parts);
  const styles = useStyles();
  const color = styles.colors.find((s) => s.token.name === name);
  const label = [...styles.colors, ...styles.text, ...styles.spacing, ...styles.corners].find((s) => s.token.name === name)?.label ?? name;
  const preview = useLiveTokenPreview();
  const [tab, setTab] = useState("Style");
  const [mode, setMode] = useState("base");
  const [next, setNext] = useState<string | null>(null);
  const [held, setHeld] = useState<{ mode: string; was: string; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; err?: boolean; from?: string; saved?: string } | null>(null);
  // The save's step can come a moment after its answer, in a design it started.
  useEffect(() => {
    if (said?.from && !said.saved && point !== said.from) setSaid({ ...said, saved: point });
  }, [said, point]);
  useEffect(() => setHeld(null), [token]);
  const [defs, setDefs] = useState<readonly LibTokenDefinition[] | undefined>();
  const [refs, setRefs] = useState<LibTokenRef[] | null>(null);
  const was = useRef<Record<string, string>>({});
  useLivePages();
  useEffect(() => {
    panels?.loadTokenModel?.().then(
      (m) => setDefs(m[name]),
      () => undefined,
    );
    panels?.tokenRefs?.(name).then(
      (r) => setRefs(r.refs),
      () => undefined,
    );
  }, [panels, name, token?.value]);
  if (!token) return null;
  const modes = modesOf(token);
  const read = modes.find((m) => m.mode === mode) ?? modes[0]!;
  // The saved value shows at once; the files are read again a moment later.
  const now = held && held.mode === read.mode && held.was === read.value ? { ...read, value: held.value } : read;
  const plain = (v: string) => (color && !v.startsWith("var(") ? hexOf(v) : v);
  const value = next ?? plain(now.value);
  const target = editTarget(defs, now.mode);
  const refused = target && "refused" in target ? target.refused : null;
  const at = refs?.find((r) => r.definition);
  const can = !!libraryEdits && !!panels?.setTokenValue && token.file !== "tailwind" && !refused;
  const valid = color ? CSS.supports("color", value) || value.startsWith("var(") : value.trim() !== "" && (value.includes("(") || pxOf(value) !== null);
  const shown = color && next === null ? (now.mode === "base" && now === read ? color.value : now.value) : value;
  const change = (v: string) => {
    setNext(v);
    setSaid(null);
    // Pages show their light colors here, so only those can be shown before they are saved.
    if (now.mode === "base") preview(name, v === plain(now.value) ? null : v);
  };
  const cancel = () => {
    preview(name, null);
    setNext(null);
  };
  const save = async () => {
    setBusy(true);
    const before = now.value;
    const from = point;
    try {
      const r = await panels!.setTokenValue!(name, value.trim(), now.mode);
      was.current[now.mode] ??= before;
      setHeld({ mode: now.mode, was: before, value: value.trim() });
      setNext(null);
      setSaid({ text: (r && r.notice) || "One line changed in your code. Every page follows.", from });
      // The page has the saved value by the time the shown one is let go.
      setTimeout(() => preview(name, null), 800);
    } catch (e) {
      preview(name, null);
      setSaid({ text: e instanceof Error ? e.message : String(e), err: true });
    } finally {
      setBusy(false);
    }
  };
  const undo = async (step: number) => {
    setBusy(true);
    try {
      await revertSteps!([step], { quiet: true });
      delete was.current[now.mode];
      setSaid({ text: `${words(label)} is back to how it was.` });
    } catch (e) {
      setSaid({ text: e instanceof Error ? e.message : String(e), err: true });
    } finally {
      setBusy(false);
    }
  };
  const fill = color ? bytesOf(shown) : null;
  const partner = styles.colors.find((s) => [`${label}-foreground`, `${label}-contrast`, `on-${label}`].includes(s.label));
  const ink = fill && (partner?.value ?? (contrast(fill, [255, 255, 255]) >= contrast(fill, [0, 0, 0]) ? "white" : "black"));
  const where = groupUses(use?.files ?? [], parts ?? []);
  return (
    <Aside
      label={label}
      tabs={[color ? "Color" : "Style", "Code"]}
      tab={tab === "Code" ? "Code" : color ? "Color" : "Style"}
      onTab={setTab}
      testId="library-style"
    >
      <div className="ed-la-sec ed-la-name">
        <LibraryBack />
        <h3>{label}</h3>
        {tab === "Code" && (
          <code>
            {token.file}
            {at ? `:${at.line}` : ""}
          </code>
        )}
        <button type="button" className="ed-la-close" aria-label="Close" onClick={() => go({ at: "everything" })}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m4 4 8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      {tab === "Code" ? (
        <pre className="ed-la-code">
          {refs?.length ? refs.map((r) => `${r.file}:${r.line}\n  ${r.text.trim()}`).join("\n\n") : refs ? `${name}: ${now.value};` : "Reading the code…"}
        </pre>
      ) : (
        <>
          <div className="ed-la-scroll">
            {modes.length > 1 && (
              <div className="ed-la-sec">
                <Seg
                  label="Theme"
                  options={modes.map((m) => ({ id: m.mode, label: m.label }))}
                  value={now.mode}
                  onPick={(m) => {
                    cancel();
                    setMode(m);
                  }}
                />
              </div>
            )}
            {color && (
              <div className="ed-la-sec ed-la-swatch">
                <label style={{ background: shown }} data-off={can ? undefined : ""}>
                  <input
                    type="color"
                    aria-label={`Pick ${label}`}
                    disabled={!can || busy}
                    value={fill ? hexOf(shown).slice(0, 7) : hexOf("black")}
                    onChange={(e) => change(e.target.value)}
                  />
                </label>
              </div>
            )}
            <div className="ed-la-sec">
              <h4>Value</h4>
              <div className="ed-la-two">
                <label className="ed-la-field">
                  <span>Now</span>
                  <input
                    aria-label="Value now"
                    value={value}
                    title={value}
                    spellCheck={false}
                    readOnly={!can}
                    disabled={busy}
                    onChange={(e) => change(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && next !== null && valid) void save();
                      if (e.key === "Escape" && next !== null) {
                        e.stopPropagation();
                        cancel();
                      }
                    }}
                    data-testid="library-value"
                  />
                </label>
                <div className="ed-la-field">
                  <span>Was</span>
                  <output title={was.current[now.mode] ?? now.value}>{plain(was.current[now.mode] ?? now.value)}</output>
                </div>
              </div>
              {!valid && (
                <p className="ed-lib-err" role="alert">
                  {color ? "That isn't a color yet." : "That isn't a size yet."}
                </p>
              )}
              {refused && <p className="ed-la-note">{refused}</p>}
              {now.mode !== "base" && next !== null && (
                <p className="ed-la-note">Your pages are showing their light colors, so this one shows after you save it.</p>
              )}
            </div>
            {fill && ink && (
              <div className="ed-la-sec">
                <h4>Readable</h4>
                <div className="ed-la-read">
                  <span style={{ background: shown, color: ink }}>Label</span>
                  {inkWord(bytesOf(ink))} text on it
                  <code>{(Math.floor(contrast(fill, bytesOf(ink) ?? [0, 0, 0]) * 10) / 10).toString()} to 1</code>
                </div>
              </div>
            )}
            <div className="ed-la-sec">
              <h4>{use ? `Used ${use.n} ${use.n === 1 ? "time" : "times"}` : "Not used by name yet"}</h4>
              {where.map((w) => (
                <div key={w.label} className="ed-la-use">
                  {w.label}
                  <code>{w.n}</code>
                </div>
              ))}
            </div>
          </div>
          <div className="ed-la-foot">
            {said && (
              <p role={said.err ? "alert" : "status"} className={said.err ? "ed-lib-err" : undefined} data-testid="library-said">
                {said.text}
              </p>
            )}
            {said?.saved === point && latest > 0 && revertSteps && next === null && (
              <button type="button" className="ed-lib-btn" disabled={busy} onClick={() => void undo(latest)}>
                Undo
              </button>
            )}
            {next !== null && next !== plain(now.value) && (
              <>
                {!said && <p>{now.mode === "base" ? "The pages in view show it. Nothing is saved yet." : "Nothing is saved yet."}</p>}
                <span className="ed-lib-acts">
                  <button type="button" className="ed-lib-btn" onClick={cancel} disabled={busy}>
                    Cancel
                  </button>
                  <button type="button" className="ed-lib-btn ed-lib-btn--ink" onClick={() => void save()} disabled={busy || !valid}>
                    Save
                  </button>
                </span>
              </>
            )}
          </div>
        </>
      )}
    </Aside>
  );
}

/** The color of the words on a color, as a word. */
function inkWord(c: readonly number[] | null): string {
  if (!c) return "Its own";
  const [lo, hi] = [Math.min(...c.slice(0, 3)), Math.max(...c.slice(0, 3))];
  return lo > 247 ? "White" : hi < 12 ? "Black" : (lo + hi) / 2 > 127 ? "Light" : "Dark";
}

/** The files that use a style, as what they are: a component by its name (its stylesheet too), the rest by the file's. */
function groupUses(files: ReadonlyArray<{ file: string; n: number }>, parts: ReadonlyArray<{ name: string; file: string; uses: number }>) {
  const stem = (f: string) => f.replace(/(\.module)?\.\w+$/, "");
  const out = new Map<string, number>();
  for (const f of files) {
    const file = f.file
      .replace(/\/index(?=\.\w+$)/, "")
      .split("/")
      .pop()!;
    const label = words(parts.filter((p) => stem(p.file) === stem(f.file)).sort((a, b) => b.uses - a.uses)[0]?.name ?? stem(file));
    out.set(label, (out.get(label) ?? 0) + f.n);
  }
  return [...out].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n);
}
