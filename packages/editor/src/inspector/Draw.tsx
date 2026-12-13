/**
 * The inspector for drawn layers (master doc › E16 › DR-6 "Instances, tokens, inspector Draw section"; PM-Specs-WF ›
 * WF-5; #1696): the same inspector as live screens, with a Draw section for the picked layer.
 *
 * - Fill, stroke, radius (shapes and frames), colour and type (text), gap and padding (a Stack or Grid frame) each
 *   pick the project's tokens first (the token picker, ⌥-click or a click on the token), then a typed raw value.
 * - A raw value carries the off-token mark ("off-token", "Nearest is …", Snap), from the drafts model in core
 *   (`drawModel.ts`), so the mark, the check and Make it real agree.
 * - Every change is one scene `update` in one transaction on the canvas scene's origin: one ⌘Z, and it shows on the
 *   drawing at once (the scene renders token refs as `var(--token)`).
 * - A component layer whose scene carries props shows them as rows (DR-6 instances); none, no rows.
 *
 * Several layers picked: the first one is shown (the Draw section edits one layer at a time for now).
 */
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Layer, Scene, SceneOp, ValueRef } from "@inspa/protocol";
import { useCommands } from "../stores.js";
import { usePresence } from "../sheets/Sheet.js";
import { CANVAS_ORIGIN, canvasScene } from "../scene/canvasScene.js";
import { applyOp, readScene } from "../scene/yscene.js";
import { Field } from "./Field.js";
import type { FieldValue, Token } from "./fieldModel.js";
import { TokenPicker } from "./TokenPicker.js";
import { type DraftTokens, type DrawRow, drawRows, loadDraftTokens, propRows, setProp, setSlot, snapSlot } from "./drawModel.js";

const NO_TOKENS: readonly Token[] = [];

const KIND_NAME: Record<string, string> = {
  frame: "Frame",
  rect: "Rectangle",
  ellipse: "Ellipse",
  line: "Line",
  arrow: "Arrow",
  path: "Path",
  text: "Text",
  image: "Image",
  component: "Component",
};

/** The canvas scene, kept current. */
function useCanvasScene(): Scene {
  const { doc } = canvasScene();
  const [scene, setScene] = useState(() => readScene(doc));
  useEffect(() => {
    const sync = () => setScene(readScene(doc));
    doc.on("afterTransaction", sync);
    sync();
    return () => doc.off("afterTransaction", sync);
  }, [doc]);
  return scene;
}

/** The project's tokens (`/api/tokens`), once per section. */
function useTokens(): readonly Token[] {
  const commands = useCommands();
  const [tokens, setTokens] = useState<readonly Token[]>(NO_TOKENS);
  useEffect(() => {
    let live = true;
    commands.getTokens?.().then(
      (t) => live && setTokens(t),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [commands]);
  return tokens;
}

/** The drafts model, once loaded (a frame after the first drawn layer is picked). */
function useDraftTokens(): DraftTokens | null {
  const [model, setModel] = useState<DraftTokens | null>(null);
  useEffect(() => {
    let live = true;
    loadDraftTokens().then(
      (m) => live && setModel(m),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  return model;
}

/** One scene step: the ops in one transaction on the drawing's origin, so ⌘Z takes it back at once. */
function run(ops: SceneOp[]): void {
  const { doc } = canvasScene();
  doc.transact(() => ops.forEach((op) => applyOp(doc, op, CANVAS_ORIGIN)), CANVAS_ORIGIN);
}

/** A slot's value as the field shows it. */
function fieldValue(ref: ValueRef | undefined, tokens: readonly Token[]): FieldValue {
  if (!ref) return { raw: "none" };
  if ("token" in ref) return { token: tokens.find((t) => t.name === ref.token) ?? { name: ref.token, value: "" } };
  return { raw: ref.value };
}

/** What the field wrote, as a scene value: a token by name, else the raw value. */
const refOf = (v: FieldValue): ValueRef | null =>
  typeof v === "symbol" ? null : "token" in v ? { token: v.token.name } : "raw" in v ? (v.raw.trim() ? { value: v.raw.trim() } : null) : null;

export function DrawContext({ ids, close }: { ids: readonly string[]; close: ReactNode }) {
  const scene = useCanvasScene();
  const layer = ids.map((id) => scene.layers[id]).find((l): l is Layer => !!l);
  if (!layer) return null;
  return (
    <>
      <div className="v-ih" data-testid="editor-inspector-header">
        <div className="t">
          <span className="n" data-testid="editor-inspector-name">
            {layer.name}
          </span>
          {close}
        </div>
        <span className="src" data-testid="editor-inspector-src">
          {ids.length > 1 ? `${KIND_NAME[layer.kind] ?? "Layer"} · 1 of ${ids.length} picked` : (KIND_NAME[layer.kind] ?? "Layer")}
        </span>
      </div>
      <div className="ed-insp-body">
        <DrawSection layer={layer} />
        <InstanceProps layer={layer} />
      </div>
    </>
  );
}

function DrawSection({ layer }: { layer: Layer }) {
  const tokens = useTokens();
  const commands = useCommands();
  const model = useDraftTokens();
  const rows = useMemo(() => (model ? drawRows(model, layer, tokens) : []), [model, layer, tokens]);
  const anchors = useRef(new Map<string, HTMLElement>());
  const [picking, setPicking] = useState<string | null>(null);
  const pick = usePresence(picking);
  // Under 760 px tall the inspector's sections fold to their headers (useShortFold): Draw is what a drawn layer is
  // about, so it starts open, as the one open section.
  const sec = useRef<HTMLDivElement>(null);
  const hasRows = rows.length > 0;
  useEffect(() => {
    if (hasRows) sec.current?.setAttribute("data-open", "");
  }, [layer.id, hasRows]);
  if (!rows.length) return null;

  // The tokens a field offers: the project's tokens of its kind (the drafts model's families), as the inspector has them.
  const listFor = (row: DrawRow): Token[] =>
    row.choices.filter((c) => "token" in c.ref).map((c) => tokens.find((t) => t.name === (c.ref as { token: string }).token)!);
  const write = (row: DrawRow, v: FieldValue): boolean => {
    const ref = refOf(v);
    if (!ref) return false;
    run([setSlot(layer, row.field, ref)]);
    return true;
  };
  const focusField = (field: string) => anchors.current.get(field)?.querySelector("input")?.focus();
  const open = pick.shown ? rows.find((r) => r.field === pick.shown) : undefined;

  return (
    <div className="v-sec" data-testid="editor-inspector-draw" ref={sec}>
      <span className="v-sh">Draw</span>
      {rows.map((row) => {
        const list = listFor(row);
        const testId = `editor-draw-${row.field.replace(".", "-")}`;
        return (
          <div
            className="ed-design-field"
            key={row.field}
            data-token-ref={row.ref && "token" in row.ref ? row.ref.token : undefined}
            ref={(el) => {
              if (el) anchors.current.set(row.field, el);
              else anchors.current.delete(row.field);
            }}
          >
            {row.kind === "color" && row.ref && (
              <span
                className="v-sw ed-design-sw"
                style={{ background: "token" in row.ref ? `var(${row.ref.token.startsWith("--") ? row.ref.token : `--${row.ref.token}`})` : row.ref.value }}
                aria-hidden="true"
              />
            )}
            <Field
              label={row.label}
              name={row.label}
              value={fieldValue(row.ref, tokens)}
              tokens={list}
              testId={testId}
              onCommit={(v) => write(row, v)}
              {...(list.length ? { onPick: () => setPicking(row.field) } : {})}
            />
            {row.off && (
              <p className="ed-f-match" data-testid={`${testId}-off`} data-off-token="">
                <span className="ed-f-match-n">Off-token</span>
                {row.off.snapLabel && (
                  <button
                    type="button"
                    className="v-tb v-tb--sm"
                    data-testid={`${testId}-snap`}
                    onClick={() => {
                      const op = snapSlot(layer, row);
                      if (op) run([op]);
                    }}
                  >
                    {row.off.snapLabel}
                  </button>
                )}
              </p>
            )}
          </div>
        );
      })}
      {open && (
        <TokenPicker
          closing={pick.closing}
          anchor={anchors.current.get(open.field) ?? null}
          name={open.label}
          value={fieldValue(open.ref, tokens)}
          tokens={listFor(open)}
          kind={open.kind === "color" ? "Colour" : open.kind === "font-size" ? "Type" : open.kind === "radius" ? "Radius" : "Space"}
          swatches={open.kind === "color"}
          onPick={(v) => {
            setPicking(null);
            write(open, v);
            focusField(open.field);
          }}
          {...(commands.panels?.addToken
            ? {
                onMake: async (name: string, value: string) => {
                  const t = name.startsWith("--") ? name : `--${name}`;
                  await commands.panels!.addToken!({ name: t, value });
                  setPicking(null);
                  write(open, { token: { name: t, value } });
                },
              }
            : {})}
          onClose={() => {
            const f = open.field;
            setPicking(null);
            focusField(f);
          }}
        />
      )}
    </div>
  );
}

/** DR-6 instances: a component layer's props, when the scene carries them. */
function InstanceProps({ layer }: { layer: Layer }) {
  const rows = propRows(layer);
  if (!rows.length) return null;
  return (
    <div className="v-sec" data-testid="editor-inspector-draw-props">
      <span className="v-sh">Props</span>
      {rows.map((p) =>
        p.type === "boolean" ? (
          <label key={p.name} className="v-f" data-testid={`editor-draw-prop-${p.name}`}>
            <span className="k">{p.name}</span>
            <input type="checkbox" className="val" checked={p.value === true} onChange={(e) => run([setProp(layer, p.name, e.currentTarget.checked)])} />
          </label>
        ) : (
          <label key={p.name} className="v-f" data-testid={`editor-draw-prop-${p.name}`}>
            <span className="k">{p.name}</span>
            <input
              className="val"
              defaultValue={p.value === undefined || p.value === null ? "" : String(p.value)}
              key={String(p.value)}
              spellCheck={false}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              onBlur={(e) => {
                const v = e.currentTarget.value;
                if (v !== String(p.value ?? "")) run([setProp(layer, p.name, v)]);
              }}
            />
          </label>
        ),
      )}
    </div>
  );
}
