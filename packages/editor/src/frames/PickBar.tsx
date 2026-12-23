/** The bar over the tools while several pages are picked: what to do with them. One page has its own header for that. */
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
  if (!on || picked.length < 2) return null;
  return (
    <div className="ed-tools-row pg-bar" role="toolbar" aria-label="Picked pages" data-testid="pick-bar">
      <b aria-live="polite">{plural(picked.length, "page")}</b>
      <i aria-hidden="true" />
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
