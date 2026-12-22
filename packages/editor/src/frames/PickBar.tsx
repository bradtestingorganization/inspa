/** The bar over the tools while pages are picked: what to do with them. */
import { compose } from "../composer/compose.js";
import { plural } from "../designs/model.js";
import { can } from "../people/roles.js";
import { useRole } from "../people/useRole.js";
import { useCommands, useDoc, useSession, useView, useViewApi } from "../stores.js";
import { tip } from "../surfaces/tips.js";
import { picking } from "./picking.js";
import "./pages.css";

export function PickBar() {
  const view = useViewApi();
  const on = useView(picking);
  const selection = useView((s) => s.selection);
  const frames = useDoc((s) => s.frames);
  const role = useRole();
  const { designs } = useCommands();
  const list = useSession((s) => s.designs);
  const picked = frames.filter((f) => selection.includes(f.id));
  if (!on || !picked.length) return null;
  const one = picked.length === 1 ? picked[0]! : null;
  return (
    <div className="ed-tools-row pg-bar" role="toolbar" aria-label="Picked pages" data-testid="pick-bar">
      <b aria-live="polite">{one ? one.name : plural(picked.length, "page")}</b>
      <i aria-hidden="true" />
      {one && (
        <button
          type="button"
          className="ed-tool"
          {...tip("Open this page alone", "F")}
          data-testid="pick-focus"
          onClick={() => view.getState().focusFrame(one.id)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3M6 6h4v4H6z" />
          </svg>
          Focus
        </button>
      )}
      {one && can(role, "prompt") && (
        <button
          type="button"
          className="ed-tool"
          data-testid="pick-versions"
          onClick={() => compose({ text: "Three versions: ", target: { frameId: one.id, name: one.name } })}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2.5 2.5h4.5V7H2.5zM9 2.5h4.5V7H9zM2.5 9H7v4.5H2.5zM9 9h4.5v4.5H9z" />
          </svg>
          Three versions
        </button>
      )}
      {designs && !list?.unavailable && can(role, "edit") && picked.some((f) => f.route && !f.draft) && (
        <button type="button" className="ed-tool" data-testid="pick-design" onClick={() => view.getState().openSheet("new-design")}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 3v10M3 8h10" />
          </svg>
          New design
        </button>
      )}
      <i aria-hidden="true" />
      <button
        type="button"
        className="ed-tool pg-x"
        {...tip("Pick nothing", "Esc")}
        aria-label="Pick nothing"
        data-testid="pick-clear"
        onClick={() => view.getState().select(null)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
    </div>
  );
}
