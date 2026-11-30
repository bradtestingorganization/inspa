/**
 * The new editor's IN-5 Props (#547, master doc › E09 Inspector) on this server's API, as plain data and commands:
 * - `getProps`: the component's declared props (`GET /api/components/:name`) and what the call site writes
 *   (`GET /api/props`), made into rows by the classic inspector's `propControls` (instancePropsModel.ts, reused as is),
 *   and the slots with how many things each holds (`GET /api/slots`).
 * - `setProp`: a row's input as the attribute it writes, by the same model (`toggleValue`, `selectValue`, …), then
 *   `POST /api/prop-edit` with the value the designer saw as `expect`.
 *
 * The call site is the instance's `data-inspa-usage` when the page stamps one (a component that passes its props
 * through). Otherwise it's the component's only call site in the catalog, when it has exactly one; with none or
 * several, it isn't known, and the editor shows every row read-only.
 */
import type { EditorCommands, InstanceProps, PropInput, PropRow } from "@inspa/editor";
import type { InspaApi, PropValue } from "../api.js";
import { PROMPT_EVENT, type PromptDetail } from "./hostRuns.js";
import { changes, expectOf, numberValue, propControls, selectValue, textValue, toggleValue, type PropControl } from "../instancePropsModel.js";

type PropsHostApi = Pick<InspaApi, "getComponent" | "readProps" | "readSlots" | "editProp"> &
  Partial<Pick<InspaApi, "editSlot" | "addVariantPlan" | "planSwap" | "swap" | "readText" | "editText">>;

/** The value `input` writes for `row`, or null when it writes nothing (not a number, or no change). */
export function propValueOf(row: PropRow, input: PropInput): PropValue | null {
  const c = row as PropControl;
  const value =
    input.kind === "toggle"
      ? toggleValue(c, input.on)
      : input.kind === "select"
        ? selectValue(input.choice)
        : input.kind === "number"
          ? numberValue(input.text)
          : textValue(input.text);
  return value && changes(c, value) ? value : null;
}

export async function readInstanceProps(api: PropsHostApi, component: string, usage?: string): Promise<InstanceProps> {
  const detail = api.getComponent ? await api.getComponent(component).catch(() => null) : null;
  const only = detail && detail.callSites.length === 1 ? detail.callSites[0]!.src : null;
  const site = usage ?? only;
  const read = site && api.readProps ? await api.readProps(site) : null;
  const slots =
    site && api.readSlots
      ? await api.readSlots(site).then(
          (s) => s.slots,
          () => [],
        )
      : [];
  return {
    site: read ? site : null,
    props: propControls(detail?.props ?? [], read?.props ?? []),
    slots: slots.filter((s) => !s.render).map((s) => ({ name: s.name, count: s.items.length })),
  };
}

export function propsCommands(api: PropsHostApi): Partial<EditorCommands> {
  if (!api.readProps || !api.editProp) return {};
  return {
    ...structureCommands(api),
    getProps: ({ component, usage }) => readInstanceProps(api, component, usage),
    setProp: async ({ site, row, input, route }) => {
      const value = propValueOf(row, input);
      if (!value) return true;
      await api.editProp!({ src: site, name: row.name, value, expect: expectOf(row as PropControl), ...(route ? { route } : {}) });
      return true;
    },
  };
}

/** The inspector's slot, variant, swap and text commands (#547) over the direct-edit endpoints. */
function structureCommands(api: PropsHostApi): Partial<EditorCommands> {
  const out: Partial<EditorCommands> = {};
  if (api.readSlots && api.editSlot) {
    out.getSlots = async (site) =>
      (await api.readSlots!(site)).slots
        .filter((s) => !s.render || s.items.length)
        .map((s) => ({
          name: s.name,
          editable: s.editable && !s.render,
          required: s.required,
          items: s.items.map((i) => ({
            kind: i.kind,
            label: i.kind === "text" ? `“${i.text ?? ""}”` : i.kind === "element" ? `<${i.tag || "Fragment"}>` : (i.text ?? "code"),
            ...(i.kind === "text" ? { text: i.text ?? "" } : {}),
          })),
        }));
    out.editSlot = async ({ site, op, route }) => void (await api.editSlot!({ src: site, op, ...(route ? { route } : {}) }));
  }
  if (api.addVariantPlan) {
    out.addVariant = async ({ component, prop, value, base, description, route }) => {
      const plan = await api.addVariantPlan!({ component, prop, value, base, description });
      // The server writes the prompt; it runs as an ordinary agent edit on the component's definition.
      const selection = {
        src: plan.src,
        source: null,
        component: plan.component,
        tag: "",
        props: {},
        rect: { x: 0, y: 0, width: 0, height: 0 },
        label: plan.component,
        text: "",
        scope: "component",
      } as unknown as PromptDetail["selection"];
      window.dispatchEvent(new CustomEvent(PROMPT_EVENT, { detail: { prompt: plan.prompt, selection, ...(route ? { route } : {}) } satisfies PromptDetail }));
    };
  }
  if (api.planSwap && api.swap) {
    out.planSwap = async (target, component) => {
      const p = await api.planSwap!(target, component);
      return { kept: p.kept, dropped: p.dropped, missing: p.missing, childrenHidden: p.childrenHidden };
    };
    out.swapComponent = async ({ target, component, route }) => ({ message: (await api.swap!({ target, component, ...(route ? { route } : {}) })).message });
  }
  if (api.readText && api.editText) {
    out.readText = async ({ src, usage }) => {
      const t = await api.readText!(src, usage);
      return t.editable
        ? { editable: true, text: t.text, ...(t.at ? { at: t.at } : {}), ...(t.via ? { via: t.via } : {}) }
        : { editable: false, reason: t.message };
    };
    out.editText = async (req) => ({ message: (await api.editText!(req)).message });
  }
  return out;
}
