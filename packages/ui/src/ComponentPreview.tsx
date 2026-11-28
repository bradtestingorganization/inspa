/**
 * Component scope preview (#260): a component edit, run in a scratch worktree, shown across
 * the isolated harness grid (now vs with the change) and close-ups of its first usages,
 * before the designer keeps it (one session step) or discards it (nothing changes).
 */
import { harnessUrl } from "./components.js";
import { shortLocation } from "./protocol.js";
import type { ComponentPreviewInfo, PreviewUsageInfo } from "./variantsApi.js";

export type PreviewState =
  | { kind: "pending"; component: string; /** Several components (#1368): every one the preview covers. */ components?: string[]; prompt: string }
  | { kind: "ready"; preview: ComponentPreviewInfo; busy?: "keep" | "discard"; error?: { message: string; files?: string[]; conflict?: boolean } };

export interface ComponentPreviewSheetProps {
  state: PreviewState;
  /** The live app (the "now" harness). */
  appUrl: string | null | undefined;
  onKeep: () => void;
  onDiscard: () => void;
}

/** Usages with at least one close-up first; the rest are listed by location. */
export function splitUsages(usages: PreviewUsageInfo[]): { shot: PreviewUsageInfo[]; rest: PreviewUsageInfo[] } {
  return { shot: usages.filter((u) => u.before || u.after), rest: usages.filter((u) => !u.before && !u.after) };
}

function Shot({ src, label }: { src: string | undefined; label: string }) {
  return (
    <figure className="ip-cprev-shot">
      {src ? <img src={src} alt={label} /> : <span className="ip-muted">Not on this page</span>}
      <figcaption className="ip-muted">{label}</figcaption>
    </figure>
  );
}

export function ComponentPreviewSheet({ state, appUrl, onKeep, onDiscard }: ComponentPreviewSheetProps) {
  const pending = state.kind === "pending";
  const p = state.kind === "ready" ? state.preview : null;
  const busy = state.kind === "ready" ? state.busy : undefined;
  const component = p ? p.component : state.kind === "pending" ? state.component : "";
  // Several components (#1368): the edit changes each of them; the usages below are of all of them.
  const all = (p ? p.components : state.kind === "pending" ? state.components : undefined) ?? [component];
  const names = all.map((n) => `<${n}>`).join(", ");
  const view = p?.file ? { name: p.component, file: p.file } : null;
  const nowHarness = view && appUrl ? harnessUrl(appUrl, view) : null;
  const nextHarness = view && p ? harnessUrl(p.url, view) : null;
  const { shot, rest } = splitUsages(p?.usages ?? []);
  return (
    <div className="ip-compare-backdrop">
      <section
        className="ip-compare ip-sheet ip-cprev"
        role="dialog"
        aria-modal="true"
        aria-label={`Preview the ${names} change`}
        data-testid="component-preview"
        data-state={pending ? "pending" : "ready"}
      >
        <div className="ip-compare-bar">
          <strong className="ip-compare-title">
            Preview: <code>{names}</code> across {all.length > 1 ? "their" : "its"} usages
          </strong>
          <button type="button" className="ip-compare-close" data-testid="preview-discard" onClick={onDiscard} disabled={pending || !!busy}>
            {busy === "discard" ? "Discarding…" : "Discard"}
          </button>
          <button type="button" className="ip-handoff" data-testid="preview-keep" onClick={onKeep} disabled={pending || !!busy}>
            {busy === "keep" ? "Keeping…" : "Keep"}
          </button>
        </div>
        <p className="ip-note">
          “{p ? p.prompt : state.kind === "pending" ? state.prompt : ""}”{" "}
          {pending
            ? "— running the edit in a preview copy of your app. Your files don't change until you Keep it."
            : "— your files are unchanged. Keep applies it as one step; Discard throws it away."}
        </p>
        {p && (
          <>
            {p.summary && <p className="ip-muted">{p.summary}</p>}
            {p.uncommittedNote && <p className="ip-note">{p.uncommittedNote}</p>}
            {state.kind === "ready" && state.error && (
              <div className="ip-warning" role="alert" data-testid="preview-error" data-conflict={state.error.conflict || undefined}>
                <p>{state.error.message}</p>
                {state.error.files && (
                  <ul>
                    {state.error.files.map((f) => (
                      <li key={f}>
                        <code>{f}</code>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {nextHarness && (
              <section className="ip-cprev-section" aria-label="States">
                <h3 className="ip-props-title">States</h3>
                <div className="ip-cprev-pair">
                  {nowHarness && (
                    <figure className="ip-cprev-frame">
                      <iframe title="Component now" src={nowHarness} />
                      <figcaption className="ip-muted">Now</figcaption>
                    </figure>
                  )}
                  <figure className="ip-cprev-frame">
                    <iframe title="Component with the change" src={nextHarness} data-testid="preview-harness" />
                    <figcaption className="ip-muted">With this change</figcaption>
                  </figure>
                </div>
              </section>
            )}
            <section className="ip-cprev-section" aria-label="Usages" data-testid="preview-usages">
              <h3 className="ip-props-title">
                Usages <span className="ip-muted">({p.usages.length})</span>
              </h3>
              {p.shotsSkipped && <p className="ip-note">{p.shotsSkipped}</p>}
              <ol className="ip-cprev-usages">
                {shot.map((u) => (
                  <li key={u.src} className="ip-cprev-usage" data-testid="preview-usage" title={u.src}>
                    <div className="ip-cprev-usage-head">
                      {u.text && <code>{u.text}</code>} <span className="ip-muted">{shortLocation(u.src)}</span>
                    </div>
                    <div className="ip-cprev-pair">
                      <Shot src={u.before} label="Before" />
                      <Shot src={u.after} label="After" />
                    </div>
                  </li>
                ))}
              </ol>
              {rest.length > 0 && (
                <p className="ip-muted" data-testid="preview-usages-rest">
                  {shot.length ? "Also used at" : "Used at"} {rest.map((u) => shortLocation(u.src)).join(", ")}.
                </p>
              )}
            </section>
            {p.changedFiles.length > 0 && (
              <div className="ip-sheet-files">
                <strong>Files</strong>
                <ul>
                  {p.changedFiles.map((f) => (
                    <li key={f}>
                      <code>{f}</code>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
