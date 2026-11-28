import { Icon } from "./Icon.js";
import { Fragment, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import {
  FIELDS,
  GROUPS,
  isHiddenValue,
  isStepped,
  matchToken,
  opacityPercent,
  offSystem,
  stepValue,
  tokenChange,
  toggleChange,
  tokenOf,
  tokensFor,
  valueChange,
  type FieldDef,
} from "./inspectorModel.js";
import { chipLabel, FORCED_STATES, isAriaState, stateCss, supportsState, type A11yFacts, type AriaState, type DataStates, type EditSelection, type ForcedState, type StateRule, type StyleChange } from "./protocol.js";
import { Accessibility } from "./Accessibility.js";
import { useDepthFlags } from "./modes/index.js";
import { RecentTokens } from "./RecentTokens.js";
import { ColorField } from "./ColorField.js";
import { InkSelect, tokenItems } from "./InkSelect.js";
import { BoxModel } from "./BoxModel.js";
import { GridControls } from "./GridControls.js";
import type { Token } from "./tokens.js";
import { detectSizing, layoutOf, SIZING_LABELS, SIZING_MODES, sizingChanges, sizingProps, sizingUpdate, type SizingMode } from "./sizingModel.js";
import { MIXED } from "./multiselect.js";
import { perfMarkNextFrame } from "./perf.js";
import { FontLibrary, type AddFontResult, type FontApi } from "./FontLibrary.js";
import { MakeToken, type MakeTokenApi } from "./MakeToken.js";
import type { PasteItem } from "./styleClipboard.js";
import { formatKeys, isMac, shortcutKeys } from "./commands.js";

type Load = { kind: "loading" } | { kind: "ok"; tokens: Token[] } | { kind: "error"; message: string };

export interface InspectorProps {
  /** The element the edit targets (already retargeted to the instance/component choice), or null. */
  target: EditSelection | null;
  /** Computed values from the overlay (`inspa:computed-style`) for the selection, or null before they arrive. */
  computed: Record<string, string> | null;
  /** The project's tokens (same source as the Tokens panel). */
  loadTokens: () => Promise<{ tokens: Token[] }>;
  /** This element's pending changes (from the shared pending list, #190), previewed live in the app. */
  changes: StyleChange[];
  /** Set (or, with null, drop) the pending change to one property. */
  onSet: (prop: string, change: StyleChange | null) => void;
  /** Apply every pending change as a real code edit (the shared Apply). */
  onApply: () => void;
  /** Drop the pending changes and the live preview (the shared Discard). */
  onDiscard: () => void;
  /** Seed "N options" with the pending values. */
  onOptions?: () => void;
  /** An edit is running. */
  busy?: boolean;
  /**
   * Multi-select (#257): how many elements are selected (the changes apply to all of
   * them) and which properties differ between them (shown as "Mixed").
   */
  count?: number;
  mixed?: readonly string[];
  /** Accessibility facts from the overlay (`inspa:a11y`, #281) for the selection; shown for a single selection. */
  a11y?: A11yFacts | null;
  /** Add label (#505): the form the Accessibility section offers under "Missing label". */
  addLabel?: ReactNode;
  /**
   * States (#265): the interaction state forced on the selection in the canvas
   * (null: resting). Fields then show and edit that state's styles.
   */
  state?: ForcedState | null;
  /** Force a state (or null to clear it). Without it the States control is hidden. */
  onState?: (state: ForcedState | null) => void;
  /** The stylesheet rules styling the forced state, from the overlay. */
  stateRules?: readonly StateRule[] | null;
  /** ARIA/form states (#368) the overlay offers for the selection (it can take them and its styles use them). */
  ariaStates?: readonly AriaState[];
  /**
   * Data states (#291) the app declared in its plugin options, the one on the canvas
   * (null: Live) and how to switch. Without `onDataState` the Data section is hidden.
   */
  dataStates?: DataStates | null;
  dataState?: string | null;
  onDataState?: (value: string | null) => void;
  /** Forced request states (#307): the Requests part of the States row, shown with or without a selection. */
  requestRow?: ReactNode;
  /** Nothing selected (#146): what the tab shows instead of its one-line hint (./DesignEmpty.tsx). */
  empty?: ReactNode;
  /** A keyboard-nudge note (#305), e.g. "at the end of the scale". */
  note?: string | null;
  /**
   * Font library (#341): search Google Fonts / add a local font as a new `--font-*` token.
   * Without it the Type section has no **Add font…**.
   */
  fonts?: FontApi;
  /** A font was added (a design-system step): e.g. refresh History. */
  onFontAdded?: (r: AddFontResult) => void;
  /** Copy / paste style (#306): what the in-memory style clipboard holds (null: empty). */
  clip?: { source: string } | null;
  /** Without these the Copy / Paste style row is hidden. */
  onCopyStyle?: () => void;
  onPasteStyle?: () => void;
  /** The checklist of the last paste on this selection: one row per field it changes. */
  paste?: PasteChecklist | null;
  onPasteToggle?: (prop: string) => void;
  /** Swap an off-system row for its nearest token. */
  onPasteSuggest?: (prop: string) => void;
  /** Swap component (#405): open the Library picker for the selected element. Without it there is no **Swap component…**. */
  onSwap?: () => void;
  /** Replace image (#410): open the image picker for the selected `<img>`. Without it there is no **Replace image…**. */
  onReplaceImage?: () => void;
  /** More context actions for the single selected element, e.g. Reset to session start (#470). */
  extraActions?: ReactNode;
  /** Recent tokens (#392): the session whose recently applied tokens the Recent row offers. Without it the row is hidden. */
  sessionId?: string | null;
  /** Breakpoint scope (#395): the All sizes / This size and below toggle, shown when the canvas is narrower than desktop. */
  scopeRow?: ReactNode;
  /** State scope (#453): the state the fields edit (null: the rest), when it differs from the forced `state`. */
  editState?: ForcedState | null;
  /** Make token (#409): promote an off-system value to a new token. Without it the badge has no **Make token**. */
  makeToken?: MakeTokenApi;
}

export interface PasteChecklist {
  source: string;
  /** The selection already matched the copied style. */
  empty: boolean;
  items: Array<Pick<PasteItem, "prop" | "label" | "value" | "token" | "offSystem" | "targets"> & { checked: boolean }>;
}

/** The Copy / Paste style row, its "Copied from" chip and the paste checklist (#306). */
function StyleClipboardRow({
  clip,
  onCopy,
  onPaste,
  paste,
  onToggle,
  onSuggest,
  count,
  disabled,
}: {
  clip: { source: string } | null;
  onCopy: () => void;
  onPaste: () => void;
  paste: PasteChecklist | null;
  onToggle?: (prop: string) => void;
  onSuggest?: (prop: string) => void;
  count: number;
  disabled: boolean;
}) {
  const mac = isMac();
  return (
    <div className="ip-insp-clip" data-testid="style-clipboard">
      <div className="ip-insp-states" role="group" aria-label="Style clipboard">
        <span className="ip-insp-label">Style</span>
        <button
          type="button"
          className="ip-insp-state"
          onClick={onCopy}
          disabled={disabled || count > 1}
          title={count > 1 ? "Select one element to copy its style" : `Copy this element's styles, with their tokens (${formatKeys(shortcutKeys("copy-style"), mac)})`}
        >
          Copy style
        </button>
        <button
          type="button"
          className="ip-insp-state"
          onClick={onPaste}
          disabled={disabled || !clip}
          title={clip ? `Paste the style of ${clip.source} (${formatKeys(shortcutKeys("paste-style"), mac)})` : "Nothing copied yet: Copy style on another element first"}
        >
          Paste style
        </button>
        {clip && (
          <span className="ip-insp-token" data-testid="clip-chip" title="The style clipboard (this session only)">
            Copied from {clip.source}
          </span>
        )}
      </div>
      {paste && paste.empty && (
        <p className="ip-tokens-note" role="status" data-testid="paste-empty">
          Already matches the copied style; nothing to paste.
        </p>
      )}
      {paste && !paste.empty && (
        <fieldset className="ip-insp-paste" data-testid="paste-checklist">
          <legend>Pasting {paste.source}: untick a field to keep it</legend>
          {paste.items.map((i) => (
            <div key={i.prop} className="ip-insp-paste-row" data-prop={i.prop}>
              <label>
                <input type="checkbox" checked={i.checked} onChange={() => onToggle?.(i.prop)} disabled={disabled} /> {i.label}{" "}
                <code>{i.value}</code>
                {count > 1 && i.targets.length < count && <span className="ip-insp-was"> on {i.targets.length} of {count}</span>}
              </label>
              {i.offSystem && (
                <span className="ip-insp-off" role="note" data-testid={`paste-off-${i.prop}`}>
                  off-system{!i.checked && ", not pasted unless ticked"}
                  {i.offSystem.suggestion && onSuggest && (
                    <>
                      {" · "}
                      <button type="button" className="ip-insp-suggest" onClick={() => onSuggest(i.prop)} disabled={disabled}>
                        use {i.offSystem.suggestion}
                      </button>
                    </>
                  )}
                </span>
              )}
            </div>
          ))}
        </fieldset>
      )}
    </div>
  );
}

/** `empty` → `Empty`, `not-found` → `Not found`. */
export function dataStateLabel(v: string): string {
  const words = v.replace(/[-_.]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : v;
}

/** The Data section of the States row (#291): Live plus each declared data state. Needs no selection. */
function DataStateRow({ decl, value, onChange }: { decl: DataStates; value: string | null; onChange: (v: string | null) => void }) {
  return (
    <div className="ip-insp-states" role="group" aria-label="Data">
      <span className="ip-insp-label">Data</span>
      <button
        type="button"
        className="ip-insp-state"
        aria-pressed={!value}
        title="The app's real data"
        onClick={() => onChange(null)}
      >
        Live
      </button>
      {decl.values.map((v) => (
        <button
          key={v}
          type="button"
          className="ip-insp-state"
          aria-pressed={value === v}
          title={`Reload the canvas with ?${decl.query}=${v}`}
          onClick={() => onChange(v)}
        >
          {dataStateLabel(v)}
        </button>
      ))}
    </div>
  );
}

/** Button labels for the States control. */
export const STATE_LABELS: Record<ForcedState, string> = {
  hover: "Hover",
  "focus-visible": "Focus",
  active: "Active",
  disabled: "Disabled",
  checked: "Checked",
  invalid: "Invalid",
  expanded: "Expanded",
  selected: "Selected",
};

/**
 * What the forced state edits (#265): the element's own last rule for it (the one
 * a change goes into), and the rules where the element is the ancestor (#368),
 * which show the state's effect inside it (`.card:hover .title`).
 */
function StateNote({ state, rules }: { state: ForcedState; rules: readonly StateRule[] }) {
  const own = rules.filter((r) => !r.inside).at(-1);
  const inside = [...new Set(rules.filter((r) => r.inside).map((r) => r.selector))];
  return (
    <p className="ip-tokens-note" data-testid="inspector-state">
      Editing <code>{stateCss(state)}</code>
      {own ? (
        <>
          {" "}· styled by <code>{own.selector}</code>
          {own.file ? ` in ${own.file}` : ""}
        </>
      ) : (
        " · no rule for this state yet; Apply asks your agent to add one"
      )}
      {inside.length > 0 && (
        <span data-testid="inspector-state-inside">
          {" "}· also styles inside: <code>{inside.slice(0, 3).join(", ")}</code>
          {inside.length > 3 ? ` +${inside.length - 3} more` : ""}
        </span>
      )}
    </p>
  );
}

/**
 * Style inspector (#189): the selected element's layout, type and fill, with the
 * design tokens offered first. Changes preview live in the app; Apply turns them
 * into a real code edit through the agent. Its own component so the workspace
 * shell (#209) can move it into a right-panel tab.
 */
export function Inspector({
  target,
  computed,
  loadTokens,
  changes,
  onSet,
  onApply,
  onDiscard,
  onOptions,
  busy = false,
  count = 1,
  mixed = [],
  a11y = null,
  addLabel,
  state = null,
  onState,
  stateRules = null,
  ariaStates = [],
  dataStates = null,
  dataState = null,
  onDataState,
  requestRow = null,
  empty = null,
  note = null,
  fonts,
  onFontAdded,
  clip = null,
  onCopyStyle,
  onPasteStyle,
  paste = null,
  onPasteToggle,
  onPasteSuggest,
  sessionId,
  onSwap,
  onReplaceImage,
  extraActions = null,
  scopeRow = null,
  editState,
  makeToken,
}: InspectorProps) {
  const scoped = editState === undefined ? state : editState;
  // Simple hides file paths (#31): the head names the selection plainly ("Stat card"), with no file and line.
  const { filePaths } = useDepthFlags();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [tokensRev, setTokensRev] = useState(0);
  // Speed budget (#742): the frame that shows the Inspector filled for a new selection. A layout
  // effect (#794): it runs in the commit, so the rAF is the frame that paints it; a passive effect
  // can run after that paint and mark the frame after.
  const filledFor = computed && target ? JSON.stringify(target) : null;
  useLayoutEffect(() => {
    if (filledFor) perfMarkNextFrame("inspa:inspector-filled");
  }, [filledFor]);
  const [fontsOpen, setFontsOpen] = useState(false);
  const [fontNote, setFontNote] = useState<string | null>(null);
  const [making, setMaking] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadTokens().then(
      (r) => live && setLoad({ kind: "ok", tokens: r.tokens }),
      (e: unknown) => live && setLoad({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [loadTokens, tokensRev]);
  const fontAdded = (r: AddFontResult) => {
    setFontsOpen(false);
    setFontNote(`Added ${r.family} as ${r.token} in ${r.tokensFile} (a design-system step in History).`);
    setTokensRev((n) => n + 1);
    onSet("font-family", tokenChange("font-family", r.token));
    onFontAdded?.(r);
  };
  const tokens = load.kind === "ok" ? load.tokens : [];

  const dataRow = dataStates && onDataState ? <DataStateRow decl={dataStates} value={dataState} onChange={onDataState} /> : null;
  if (!target) {
    return (
      <aside className="ip-insp" aria-label="Inspector">
        <div className="ip-tokens-head">
          <strong>Inspector</strong>
        </div>
        {empty}
        {dataRow}
        {requestRow}
        {!empty && (
          <>
            <span className="ip-px ip-px-pointer" aria-hidden="true" />
            <p className="ip-tokens-note">Select an element in your app to inspect and change its styles.</p>
          </>
        )}
      </aside>
    );
  }

  const isFlex = /flex/.test(computed?.display ?? "");

  return (
    <aside className="ip-insp" aria-label="Inspector">
      {/* Ink v8: what is selected, as a title with its kind's icon, then where it is in the code. */}
      {/* Simple (#31): one line, the plain name ("Invoice table") as the title; no file, so no second line. */}
      <div className="ip-tokens-head ip-insp-head">
        <strong className="ip-sr-only">Inspector</strong>
        <span className="ip-insp-title" {...(filePaths ? { "aria-hidden": true } : { "data-testid": "inspector-target" })}>
          <Icon name={count > 1 ? "box" : target.usageOf || /^[A-Z]/.test(target.component) ? "component" : "box"} />
          <b>{count > 1 ? `${count} elements` : filePaths ? (target.usageOf ? target.usageOf.component : target.component) : chipLabel(target, false)}</b>
        </span>
        {filePaths && (
          <span className="ip-tokens-sub" title={target.label} data-testid="inspector-target">
            {count > 1 ? `${count} elements` : chipLabel(target, true)}
          </span>
        )}
      </div>
      {onSwap && count <= 1 && (
        <button
          type="button"
          className="ip-link-btn ip-insp-swap"
          data-testid="inspector-swap"
          disabled={busy}
          title="Replace this element with another Library component, keeping the props it takes"
          onClick={onSwap}
        >
          Swap component…
        </button>
      )}
      {onReplaceImage && count <= 1 && (
        <button
          type="button"
          className="ip-link-btn ip-insp-swap"
          data-testid="inspector-replace-image"
          disabled={busy}
          title="Show another image here: one from the repo or a new upload, written into the code"
          onClick={onReplaceImage}
        >
          Replace image…
        </button>
      )}
      {count <= 1 && extraActions}
      {count > 1 && (
        <p className="ip-tokens-note" data-testid="inspector-multi">
          Changes apply to all {count} selected elements, as one step.
        </p>
      )}
      {load.kind === "error" && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          Couldn't load tokens: {load.message}. You can still type values.
        </p>
      )}
      {dataRow}
      {requestRow}
      {onState && (
        <div className="ip-insp-states" role="group" aria-label="State">
          <span className="ip-insp-label">State</span>
          <button type="button" className="ip-insp-state" aria-pressed={!state} onClick={() => onState(null)}>
            Default
          </button>
          {FORCED_STATES.filter((st) => (isAriaState(st) ? ariaStates.includes(st) || state === st : supportsState(target.tag, st))).map((st) => (
            <button
              key={st}
              type="button"
              className="ip-insp-state"
              aria-pressed={state === st}
              title={`Show and edit the ${stateCss(st)} styles`}
              onClick={() => onState(state === st ? null : st)}
            >
              {STATE_LABELS[st]}
            </button>
          ))}
        </div>
      )}
      {state && <StateNote state={state} rules={stateRules ?? []} />}
      {scopeRow}
      {onCopyStyle && onPasteStyle && (
        <StyleClipboardRow
          clip={clip}
          onCopy={onCopyStyle}
          onPaste={onPasteStyle}
          paste={paste}
          {...(onPasteToggle ? { onToggle: onPasteToggle } : {})}
          {...(onPasteSuggest ? { onSuggest: onPasteSuggest } : {})}
          count={count}
          disabled={busy}
        />
      )}
      {sessionId !== undefined && <RecentTokens sessionId={sessionId} tokens={tokens} computed={computed} changes={changes} state={scoped} disabled={busy} onSet={onSet} />}
      {!computed && <p className="ip-tokens-note">Reading styles…</p>}
      {note && (
        <p className="ip-tokens-note" role="status" data-testid="nudge-note">
          {note}
        </p>
      )}
      {GROUPS.map((group) => (
        <section key={group} className="ip-insp-group">
          <h3>{group}</h3>
          {group === "Layout" && (
            <BoxModel
              computed={computed}
              padding={changes.find((c) => c.prop === "padding" && (c.state ?? null) === scoped)}
              margin={changes.find((c) => c.prop === "margin" && (c.state ?? null) === scoped)}
              tokens={tokens}
              disabled={busy}
              onSet={onSet}
            />
          )}
          {group === "Layout" && <GridControls computed={computed} changes={changes.filter((c) => (c.state ?? null) === scoped)} tokens={tokens} disabled={busy} onSet={onSet} />}
          {FIELDS.filter((f) => f.group === group && (!f.flexOnly || isFlex)).map((f) => {
            const change = changes.find((c) => c.prop === f.prop && (c.state ?? null) === scoped);
            const fieldEl = (
                <Field
                  field={f}
                  current={computed?.[f.prop] ?? ""}
                  mixed={mixed.includes(f.prop)}
                  change={change}
                  tokens={tokens}
                  disabled={busy}
                  fontSize={computed?.["font-size"]}
                  onSet={(c) => onSet(f.prop, c)}
                  {...(makeToken ? { onMakeToken: () => setMaking(f.prop) } : {})}
                />
            );
            return (
              <Fragment key={f.prop}>
                {f.sizing ? (
                  <Sizing
                    field={f}
                    axis={f.sizing}
                    computed={computed}
                    changes={changes.filter((c) => (c.state ?? null) === scoped)}
                    mixed={mixed.includes(f.prop)}
                    disabled={busy}
                    onSet={onSet}
                  >
                    {fieldEl}
                  </Sizing>
                ) : (
                  fieldEl
                )}
                {makeToken && making === f.prop && change && !change.token && (
                  <MakeToken prop={f.prop} kind={f.kind} value={change.value} tokens={tokens} api={makeToken} disabled={busy} onClose={() => {
                      setMaking(null);
                      setTokensRev((n) => n + 1);
                    }} />
                )}
              </Fragment>
            );
          })}
          {group === "Type" && fonts && (
            <div className="ip-insp-fontlib">
              {fontsOpen ? (
                <FontLibrary api={fonts} disabled={busy} onAdded={fontAdded} onClose={() => setFontsOpen(false)} />
              ) : (
                <button
                  type="button"
                  className="ip-insp-suggest"
                  onClick={() => {
                    setFontNote(null);
                    setFontsOpen(true);
                  }}
                  disabled={busy}
                  title="Add a Google font or a local font file to the design system as a --font-* token"
                >
                  Add font…
                </button>
              )}
              {fontNote && (
                <p className="ip-tokens-note" role="status" data-testid="font-added">
                  {fontNote}
                </p>
              )}
            </div>
          )}
        </section>
      ))}
      {count === 1 && <Accessibility facts={a11y} tokens={tokens} onSet={onSet} disabled={busy} addLabel={addLabel} />}
      <div className="ip-insp-actions">
        <span className="ip-insp-count" data-testid="inspector-pending">
          {changes.length ? `${changes.length} change${changes.length === 1 ? "" : "s"} previewing` : "No changes"}
        </span>
        {/* Ink v8: the token chips above apply at once; Apply and Discard only show while something is previewing. */}
        {changes.length > 0 && (
          <>
        <button type="button" className="ip-submit" onClick={onApply} disabled={!changes.length || busy}>
          Apply styles
        </button>
        <button type="button" className="ip-cancel" onClick={onDiscard} disabled={!changes.length || busy}>
          Discard
        </button>
        {onOptions && (
          <button
            type="button"
            className="ip-cancel"
            onClick={onOptions}
            disabled={!changes.length || busy}
            title="Put these values in the prompt and ask for 3 options"
          >
            3 options
          </button>
        )}
          </>
        )}
      </div>
    </aside>
  );
}

/**
 * Hug / Fill / Fixed (#422): a segmented control per axis that writes the CSS the
 * parent layout needs (`sizingModel.ts`); the token-first value field (`children`)
 * shows only for Fixed.
 */
function Sizing({
  field,
  axis,
  computed,
  changes,
  mixed,
  disabled,
  onSet,
  children,
}: {
  field: FieldDef;
  axis: "width" | "height";
  computed: Record<string, string> | null;
  changes: StyleChange[];
  mixed: boolean;
  disabled: boolean;
  onSet: (prop: string, change: StyleChange | null) => void;
  children: ReactNode;
}) {
  const [wantFixed, setWantFixed] = useState(false);
  const layout = layoutOf(computed);
  const props = sizingProps(axis, layout);
  const pending = changes.filter((c) => props.includes(c.prop));
  const detected = detectSizing(axis, computed, pending);
  const mode: SizingMode = wantFixed && detected === "hug" && !pending.length ? "fixed" : detected;
  const showMixed = mixed && !pending.length;
  const choose = (m: SizingMode) => {
    setWantFixed(m === "fixed");
    if (m === mode && !showMixed) return;
    const base = detectSizing(axis, computed);
    const size = computed?.[axis] ?? "";
    const next = sizingChanges(axis, m, layout, { fixed: /^\s*-?\d*\.?\d+px\s*$/.test(size) ? size : "", wasFill: base === "fill" });
    // Back to what the code already does: drop the pending sizing instead of restating it.
    const update = m === base ? sizingUpdate(axis, layout, [], pending) : sizingUpdate(axis, layout, next, pending);
    for (const [prop, c] of update) onSet(prop, c);
  };
  const id = `ip-insp-sizing-${axis}`;
  return (
    <>
      <div className="ip-insp-row" data-prop={`sizing-${axis}`} data-field="sizing" data-mode={showMixed ? "mixed" : mode} data-changed={pending.length ? "true" : undefined}>
        <span className="ip-insp-label" id={`${id}-label`}>
          {field.label}
        </span>
        <div className="ip-insp-control">
          <div className="ip-insp-seg" role="group" aria-label={`${field.label} sizing`} data-testid={`sizing-${axis}`}>
            {SIZING_MODES.map((m) => (
              <button
                key={m}
                type="button"
                className="ip-insp-state"
                aria-pressed={!showMixed && mode === m}
                title={sizingTitle(axis, m, layout)}
                onClick={() => choose(m)}
                disabled={disabled}
              >
                {SIZING_LABELS[m]}
              </button>
            ))}
          </div>
          {showMixed && <span className="ip-insp-was">{MIXED}</span>}
          {pending.length > 0 && mode !== "fixed" && (
            <button
              type="button"
              className="ip-insp-revert"
              aria-label={`Revert ${axis} sizing`}
              title="Back to the current sizing"
              onClick={() => {
                setWantFixed(false);
                for (const c of pending) onSet(c.prop, null);
              }}
              disabled={disabled}
            >
              ↺
            </button>
          )}
        </div>
        <div className="ip-insp-meta">
          {pending.length > 0 && (
            <span className="ip-insp-was" data-testid={`sizing-css-${axis}`}>
              {pending.map((c) => `${c.prop}: ${c.value}`).join("; ")}
            </span>
          )}
        </div>
      </div>
      {mode === "fixed" && !showMixed && children}
    </>
  );
}

function sizingTitle(axis: "width" | "height", m: SizingMode, layout: ReturnType<typeof layoutOf>): string {
  if (m === "hug") return `Hug: size to the content (${axis}: fit-content)`;
  if (m === "fixed") return `Fixed: a set ${axis}, token first`;
  const css = sizingChanges(axis, "fill", layout).map((c) => `${c.prop}: ${c.value}`).join("; ");
  return `Fill: take the space the parent gives (${css})`;
}

interface FieldProps {
  field: FieldDef;
  current: string;
  change: StyleChange | undefined;
  tokens: Token[];
  disabled: boolean;
  /** The selected elements differ on this property (#257): shown as "Mixed" until a value is set. */
  mixed?: boolean;
  /** The element's computed font size, to match unitless line-height / `em` letter-spacing tokens (#341). */
  fontSize?: string;
  onSet: (change: StyleChange | null) => void;
  /** Make token (#409): open the form that promotes this off-system value to a new token. */
  onMakeToken?: () => void;
}

function Field({ field, current, change, tokens, disabled, mixed = false, fontSize, onSet, onMakeToken }: FieldProps) {
  const id = `ip-insp-${field.prop}`;
  const value = change?.value ?? current;
  const options = tokensFor(field.kind, tokens);
  const token = change ? (tokenOf(change.value) ?? undefined) : matchToken(field.kind, current, tokens, { ...(fontSize ? { fontSize } : {}), prop: field.prop })?.name;
  const off = change && !change.token ? offSystem(field, change.value, tokens) : null;

  const typed = (v: string) => {
    if (!v.trim() || v.trim() === current) onSet(null);
    else onSet(valueChange(field, v, tokens));
  };
  const step = (dir: 1 | -1) => {
    const next = stepValue(field.kind, value, tokens, dir);
    if (!next) return;
    if (next.token) onSet(tokenChange(field.prop, next.token));
    // A raw step (opacity without tokens, #404) is off-system like any other raw value.
    else if (field.kind === "opacity") onSet(valueChange(field, next.value, tokens));
    else onSet({ prop: field.prop, value: next.value });
  };

  if (field.kind === "toggle") {
    const on = isHiddenValue(current, change);
    return (
      <div className="ip-insp-row" data-prop={field.prop} data-field="hide" data-changed={change ? "true" : undefined}>
        <span className="ip-insp-label" id={`${id}-label`}>
          {field.label}
        </span>
        <div className="ip-insp-control">
          <button
            type="button"
            className="ip-insp-state"
            aria-pressed={on}
            id={`${id}-state`}
            aria-labelledby={`${id}-label ${id}-state`}
            data-testid="hide-toggle"
            title={on ? "Show this element again" : "Hide this element (display: none); it stays selectable from Layers"}
            onClick={() => {
              if (change) onSet(null);
              else onSet(toggleChange(field, current, !on));
            }}
            disabled={disabled}
          >
            {on ? "Hidden" : "Visible"}
          </button>
          {mixed && !change && <span className="ip-insp-was">{MIXED}</span>}
        </div>
        <div className="ip-insp-meta">
          {change && current && <span className="ip-insp-was">was {current}</span>}
        </div>
      </div>
    );
  }

  return (
    <div
      className="ip-insp-row"
      data-prop={field.prop}
      data-changed={change ? "true" : undefined}
      data-mixed={mixed && !change ? "true" : undefined}
    >
      {field.kind === "enum" ? (
        <span className="ip-insp-label">{field.label}</span>
      ) : (
        <label htmlFor={id} className="ip-insp-label">
          {field.label}
        </label>
      )}
      <div className="ip-insp-control">
        {field.kind === "enum" && field.segmented ? (
          <div className="ip-insp-seg" role="group" aria-label={field.label} id={id}>
            {field.options?.map((o) => (
              <button
                key={o}
                type="button"
                className="ip-insp-state"
                aria-pressed={!(mixed && !change) && value === o}
                title={`${field.prop}: ${o}`}
                onClick={() => typed(o)}
                disabled={disabled}
              >
                {o[0]!.toUpperCase() + o.slice(1)}
              </button>
            ))}
          </div>
        ) : field.kind === "enum" ? (
          <InkSelect
            label={field.label}
            items={(field.options ?? []).map((o) => ({ value: o, label: o }))}
            value={mixed && !change ? null : value}
            display={<span className="ip-fsel-name">{mixed && !change ? MIXED : value || "—"}</span>}
            onSelect={(o) => typed(o)}
            disabled={disabled}
            testId={`enum-${field.prop}`}
          />
        ) : (
          <>
            {isStepped(field.kind) && (options.length > 0 || field.kind === "opacity") && (
              <button
                type="button"
                className="ip-insp-step"
                aria-label={`Smaller ${field.label.toLowerCase()}`}
                onClick={() => step(-1)}
                disabled={disabled}
              >
                −
              </button>
            )}
            {field.kind === "color" && (
              <ColorField
                label={field.label}
                value={value}
                options={options}
                token={token}
                disabled={disabled}
                onToken={(name) => onSet(tokenChange(field.prop, name))}
                onCustom={(v) => typed(v)}
              />
            )}
            <input
              id={id}
              className="ip-insp-input"
              value={value}
              placeholder={mixed ? MIXED : field.kind === "color" ? "custom" : "—"}
              title={field.kind === "color" ? "Pick a colour from the swatch; a value typed here is a custom, off-system colour" : undefined}
              onChange={(e) => typed(e.target.value)}
              disabled={disabled}
              spellCheck={false}
            />
            {isStepped(field.kind) && (options.length > 0 || field.kind === "opacity") && (
              <button
                type="button"
                className="ip-insp-step"
                aria-label={`Larger ${field.label.toLowerCase()}`}
                onClick={() => step(1)}
                disabled={disabled}
              >
                +
              </button>
            )}
            {!isStepped(field.kind) && field.kind !== "color" && options.length > 0 && (
              <InkSelect
                className="ip-insp-tokens"
                align="end"
                label={`${field.label} token`}
                items={tokenItems(options)}
                value={token ?? null}
                placeholder="Token…"
                onSelect={(name) => onSet(tokenChange(field.prop, name))}
                disabled={disabled}
                testId={`token-select-${field.prop}`}
              />
            )}
          </>
        )}
        {change && (
          <button
            type="button"
            className="ip-insp-revert"
            aria-label={`Revert ${field.label.toLowerCase()}`}
            title={`Back to ${current || "the current value"}`}
            onClick={() => onSet(null)}
            disabled={disabled}
          >
            ↺
          </button>
        )}
      </div>
      <div className="ip-insp-meta">
        {token && (
          <span className="ip-insp-token" data-testid={`token-${field.prop}`}>
            {token}
          </span>
        )}
        {field.kind === "opacity" && value && <span className="ip-insp-was" data-testid="opacity-percent">{opacityPercent(value)}</span>}
        {change && current && <span className="ip-insp-was">was {current}</span>}
        {off && (
          <span className="ip-insp-off" role="note" data-testid={`off-${field.prop}`}>
            off-system
            {off.suggestion && (
              <>
                {" · "}
                <button
                  type="button"
                  className="ip-insp-suggest"
                  onClick={() => onSet(tokenChange(field.prop, off.suggestion!))}
                  disabled={disabled}
                >
                  use {off.suggestion}
                </button>
              </>
            )}
            {onMakeToken && (
              <>
                {" · "}
                <button type="button" className="ip-insp-suggest" onClick={onMakeToken} disabled={disabled} title="Add this value to your tokens file as a new token and use it here">
                  Make token
                </button>
              </>
            )}
          </span>
        )}
      </div>
    </div>
  );
}
