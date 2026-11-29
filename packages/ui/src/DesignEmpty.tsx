/**
 * The Design tab with nothing selected (#146; master doc › Canvas screens › C03, right pane "Design"): "Nothing
 * selected" and a hint, the **Project** rows (framework, styling, tokens, components, agent) and the **Design check**
 * card (the screen's off-token values by kind, and **Review**, which opens the screen's design check).
 *
 * The same view is the canvas's Design tab with nothing selected (./CanvasPanel.tsx, `DesignEmptyProject`): there the
 * card adds up every checked screen and Review opens the screen with the most.
 *
 * `DesignEmpty` only draws; `DesignEmptyLive` feeds it from what the editor already loads and the live check
 * (`designCheckBus.ts`). The rows and the sentence are `designEmptyModel.ts`. Simple mode shows the same: the Tokens
 * row is a count and nothing here names a token.
 */
import { Fragment, useEffect, useState } from "react";
import type { InspaApi } from "./api.js";
import type { InspaConfig } from "./api/setup.js";
import type { AgentSettingsInfo } from "./api/settings.js";
import type { TailwindInfo } from "./api/tailwind.js";
import { currentLiveCheck, showScreenCheck, useLiveCheck, useLiveFindings } from "./designCheckBus.js";
import { agentLabel, checkSentence, projectRows, tailwindStyling, type CheckFindings, type ProjectFacts } from "./designEmptyModel.js";
import type { Token } from "./tokens.js";

export const NOTHING_SELECTED_HINT = "Click anything in your app to see its styles and the tokens behind them. Press F to focus a screen.";

export interface DesignEmptyProps {
  project: ProjectFacts;
  /** The live check's open findings; null: no check to tell (no tokens, not judged yet), so no card. */
  check: CheckFindings | null;
  /** Open the screen's design check. Omitted: no Review button. */
  onReview?: (() => void) | undefined;
  /** What the card says with 0 findings; omitted: the one screen's all-clear. */
  allClear?: string | undefined;
}

export function DesignEmpty({ project, check, onReview, allClear }: DesignEmptyProps) {
  const rows = projectRows(project);
  return (
    <div className="ip-design-empty" data-testid="design-empty">
      <div className="ip-cp-head">
        <div className="ip-cp-name">
          <b>Nothing selected</b>
        </div>
        <span className="ip-cp-note">{NOTHING_SELECTED_HINT}</span>
      </div>
      {rows.length > 0 && (
        <div className="ip-cp-section" data-testid="design-empty-project">
          <div className="ip-cp-title">Project</div>
          <div className="ip-cp-kv">
            {/* Label and value are the grid's own children: `.ip-cp-kv` styles the odd ones as labels. */}
            {rows.map((r) => (
              <Fragment key={r.label}>
                <span data-row-label={r.label}>{r.label}</span>
                <span data-row-value={r.label}>{r.value}</span>
              </Fragment>
            ))}
          </div>
        </div>
      )}
      {check && (
        <div className="ip-cp-section" data-testid="design-empty-check">
          <div className="ip-cp-title">
            Design check
            {check.count > 0 && (
              <span className="ip-cp-row-meta">
                <span className="ip-check-badge" data-state="warn" data-testid="design-empty-check-count" aria-label={`${check.count} off-token ${check.count === 1 ? "value" : "values"}`}>
                  {check.count}
                </span>
              </span>
            )}
          </div>
          <span className="ip-cp-note">{checkSentence(check, allClear)}</span>
          {check.count > 0 && onReview && (
            <div className="ip-cp-btns">
              <button type="button" className="ip-toggle" data-testid="design-empty-review" onClick={onReview}>
                Review
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export type DesignEmptyApi = Partial<Pick<InspaApi, "getConfig" | "getTailwind" | "getTokens" | "getComponents" | "getSettings">>;

interface Loaded {
  config?: InspaConfig;
  tailwind?: TailwindInfo | null;
  tokens?: Token[];
  components?: number;
  settings?: AgentSettingsInfo;
}

/** The last answers per client, so the panel shows them at once the next time nothing is selected (then refreshes). */
const seen = new WeakMap<object, Loaded>();

/** What the project is, from the editor's own reads; a failed or missing read leaves its fact unknown. */
export function useProjectFacts(api: DesignEmptyApi): ProjectFacts {
  const [loaded, setLoaded] = useState<Loaded>(() => seen.get(api) ?? {});
  useEffect(() => {
    let live = true;
    const put = (patch: Loaded) => {
      if (!live) return;
      setLoaded((was) => {
        const next = { ...was, ...patch };
        seen.set(api, next);
        return next;
      });
    };
    // Each read on its own: one that is missing, throws or answers nothing leaves only its own fact unknown.
    const read = <T,>(get: (() => Promise<T>) | undefined, use: (v: T) => Loaded | null) => {
      if (!get) return;
      Promise.resolve()
        .then(get)
        .then(
          (v) => {
            const patch = v == null ? null : use(v);
            if (patch) put(patch);
          },
          () => undefined,
        );
    };
    read(api.getConfig?.bind(api), (config) => ({ config }));
    read(api.getTailwind?.bind(api), (tailwind) => ({ tailwind }));
    read(api.getTokens?.bind(api), (r) => (Array.isArray(r.tokens) ? { tokens: r.tokens } : null));
    read(api.getComponents?.bind(api), (c) => (Array.isArray(c) ? { components: c.length } : null));
    read(api.getSettings?.bind(api), (settings) => ({ settings }));
    return () => {
      live = false;
    };
  }, [api]);
  return {
    framework: loaded.config?.framework,
    // The server's word first; else Tailwind when the probe found it (no Tailwind is not proof of plain CSS).
    styling: loaded.config?.styling ?? tailwindStyling(loaded.tailwind),
    tokens: loaded.tokens,
    components: loaded.components,
    agent: agentLabel(loaded.settings),
  };
}

/** The empty Design tab with the project read from the editor's API, and a check its caller tells (the canvas's). */
export function DesignEmptyProject({ api, ...rest }: { api: DesignEmptyApi } & Omit<DesignEmptyProps, "project">) {
  const project = useProjectFacts(api);
  return <DesignEmpty project={project} {...rest} />;
}

/** The empty Design tab, fed from the editor's reads and the screen's live design check. */
export function DesignEmptyLive({ api }: { api: DesignEmptyApi }) {
  const project = useProjectFacts(api);
  const check = useLiveFindings();
  const live = useLiveCheck();
  const review = () => {
    const c = currentLiveCheck();
    if (c) showScreenCheck(c);
  };
  return <DesignEmpty project={project} check={check} {...(live ? { onReview: review } : {})} />;
}
