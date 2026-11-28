import { useEffect, useState } from "react";
import type { CallSiteProps, PropValue } from "./api.js";
import { type CatalogDetail, type ComponentView, usesText } from "./components.js";
import {
  changes,
  expectOf,
  numberValue,
  propControls,
  type PropControl,
  selectValue,
  textValue,
  toggleOn,
  toggleValue,
} from "./instancePropsModel.js";
import { shortLocation } from "./protocol.js";
import type { Token } from "./tokens.js";

type Load =
  | { kind: "loading" }
  | { kind: "ok"; controls: PropControl[]; spreads: string[] }
  | { kind: "error"; message: string };

export interface InstancePropsProps {
  /** The call site (`file:line:col`, the selection's `usage`). */
  site: string;
  /** The component's name, e.g. `Button`. */
  component: string;
  /** The component's declared props (`GET /api/components/:id`). */
  loadDetail: (id: string) => Promise<CatalogDetail>;
  /** The attributes the call site writes (`GET /api/props`). */
  readProps: (src: string) => Promise<CallSiteProps>;
  loadTokens?: () => Promise<{ tokens: Token[] }>;
  /** Write one prop; resolves true when the code changed. */
  onSet: (name: string, value: PropValue, expect: string | null) => Promise<boolean>;
  /** Bump to re-read the call site (after an edit, undo or hot reload). */
  version?: string | number;
  busy?: boolean;
  /** Detach instance (#495): inline this repo component's JSX here; only passed when the server can. */
  onDetach?: () => void;
}

/**
 * Instance props (#212): the selected call site's props as controls, from the component's
 * prop types. Changing one rewrites that JSX attribute in the code at once: no agent,
 * one History step, and the app hot-reloads.
 */
export function InstanceProps({ site, component, loadDetail, readProps, loadTokens, onSet, version = 0, busy = false, onDetach }: InstancePropsProps) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [tokens, setTokens] = useState<Token[]>([]);
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([loadDetail(component).then((d) => d.props, () => []), readProps(site)]).then(
      ([declared, read]) => live && setLoad({ kind: "ok", controls: propControls(declared, read.props), spreads: read.spreads }),
      (e: unknown) => live && setLoad({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [site, component, loadDetail, readProps, version]);

  useEffect(() => {
    if (!loadTokens) return;
    let live = true;
    loadTokens().then(
      (t) => live && setTokens(t.tokens),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [loadTokens]);

  const set = async (c: PropControl, value: PropValue | null) => {
    if (!value || !changes(c, value)) return;
    setSaving(c.name);
    try {
      await onSet(c.name, value, expectOf(c));
    } finally {
      setSaving(null);
    }
  };

  const disabled = busy || saving !== null;
  return (
    <section className="ip-props" data-testid="instance-props" aria-label="Instance props">
      <h3 className="ip-props-title">
        Props <span className="ip-muted">this instance, {shortLocation(site)}</span>
      </h3>
      {load.kind === "loading" ? (
        <p className="ip-muted">Reading props…</p>
      ) : load.kind === "error" ? (
        <p className="ip-props-error" role="alert">
          Couldn't read this instance's props: {load.message}
        </p>
      ) : load.controls.length === 0 ? (
        <p className="ip-muted">{`<${component}>`} has no props that can be set here. Use the prompt.</p>
      ) : (
        <div className="ip-props-list">
          {load.controls.map((c) => (
            <PropRow key={c.name} control={c} tokens={tokens} disabled={disabled} saving={saving === c.name} onSet={(v) => void set(c, v)} />
          ))}
        </div>
      )}
      {onDetach && (
        <div className="ip-props-detach">
          <button
            type="button"
            data-testid="detach-instance"
            disabled={disabled}
            title={`Inline <${component}>'s JSX here as plain code, so this usage can change on its own (the others keep the component)`}
            onClick={onDetach}
          >
            Detach instance
          </button>
        </div>
      )}
      {load.kind === "ok" && load.spreads.length > 0 && (
        <p className="ip-props-note ip-muted">
          Also spreads <code>{load.spreads.join(" ")}</code>, which may override props set before it.
        </p>
      )}
    </section>
  );
}

function PropRow({
  control: c,
  tokens,
  disabled,
  saving,
  onSet,
}: {
  control: PropControl;
  tokens: Token[];
  disabled: boolean;
  saving: boolean;
  onSet: (v: PropValue | null) => void;
}) {
  const id = `ip-prop-${c.name}`;
  const current = c.current?.value ?? "";
  const [draft, setDraft] = useState(current);
  useEffect(() => setDraft(current), [current]);
  const title = [c.type, c.description, c.default !== undefined ? `default: ${c.default}` : ""].filter(Boolean).join(" · ");
  const commit = () => onSet(c.kind === "number" ? numberValue(draft) : textValue(draft));

  let control;
  switch (c.kind) {
    case "select":
      control = (
        <select id={id} data-prop={c.name} value={c.current?.kind === "string" ? current : ""} disabled={disabled} onChange={(e) => onSet(selectValue(e.target.value))}>
          <option value="">{c.default !== undefined ? `Default (${c.default})` : "Not set"}</option>
          {c.values!.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      );
      break;
    case "toggle":
      control = <input id={id} data-prop={c.name} type="checkbox" checked={toggleOn(c)} disabled={disabled} onChange={(e) => onSet(toggleValue(c, e.target.checked))} />;
      break;
    case "text":
    case "number":
      control = (
        <>
          <input
            id={id}
            data-prop={c.name}
            className="ip-insp-input"
            type="text"
            inputMode={c.kind === "number" ? "decimal" : undefined}
            value={draft}
            placeholder={c.default ?? "not set"}
            disabled={disabled}
            list={c.tokens && tokens.length ? `${id}-tokens` : undefined}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => draft !== current && commit()}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") setDraft(current);
            }}
          />
          {c.tokens && tokens.length > 0 && (
            <datalist id={`${id}-tokens`}>
              {tokens.map((t) => (
                <option key={t.name} value={t.name.startsWith("--") ? `var(${t.name})` : t.name}>
                  {t.value}
                </option>
              ))}
            </datalist>
          )}
        </>
      );
      break;
    case "code":
      control = (
        <code className="ip-props-code" title="Set in code. Use the prompt to change it.">
          {`{${current}}`}
        </code>
      );
      break;
  }
  return (
    <div className="ip-insp-row" data-testid={`prop-${c.name}`} {...(c.current ? { "data-set": "" } : {})}>
      <label className="ip-insp-label" htmlFor={id} title={title}>
        {c.name}
      </label>
      <span className="ip-insp-control">
        {control}
        {saving && <span className="ip-muted">…</span>}
      </span>
    </div>
  );
}

export interface ComponentUsagesProps {
  detail: CatalogDetail | null;
  /** The call site the selection is (highlighted). */
  site?: string;
  onSelectSite: (src: string) => void;
  /** Open the harness grid (#211) for the component. */
  onView: (v: ComponentView) => void;
}

/**
 * "The component" scope (#212): every real usage of the component, so the designer sees what a
 * change to it affects, and the isolated view (#211) to preview it across its states.
 */
export function ComponentUsages({ detail, site, onSelectSite, onView }: ComponentUsagesProps) {
  if (!detail) return <p className="ip-muted ip-usages">Reading usages…</p>;
  return (
    <section className="ip-usages" data-testid="component-usages" aria-label="Usages">
      <h3 className="ip-props-title">
        {`<${detail.name}>`} <span className="ip-muted">{usesText(detail.callSites.length)}</span>
      </h3>
      <p className="ip-muted ip-props-note">A change to the component applies to every usage below.</p>
      <ol className="ip-usages-strip">
        {detail.callSites.map((cs) => (
          <li key={cs.src}>
            <button type="button" className="ip-usage" aria-current={cs.src === site ? "true" : undefined} title={cs.src} onClick={() => onSelectSite(cs.src)}>
              <code>{cs.text}</code>
              <span className="ip-muted">{shortLocation(cs.src)}</span>
            </button>
          </li>
        ))}
      </ol>
      <button type="button" className="ip-link-btn" data-testid="usages-view" onClick={() => onView({ name: detail.name, file: detail.file })}>
        Preview the component's states
      </button>
    </section>
  );
}
