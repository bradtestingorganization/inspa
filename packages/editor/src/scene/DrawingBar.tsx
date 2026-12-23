/** What a picked drawing shows on the selection bar: put it in the message. Its More menu is the bar's own. */
import type { Scene } from "@inspa/protocol";
import { compose } from "../composer/compose.js";
import { attach } from "./message.js";

export function AddToMessage({ scene, ids }: { scene: Scene; ids: readonly string[] }) {
  return (
    <span className="ed-sbar-slot">
      <button
        type="button"
        className="ed-sbar-btn ed-sbar-add"
        data-ctl
        data-testid="drawing-add"
        onClick={() => {
          attach(scene, ids);
          compose({});
        }}
      >
        Add to message
      </button>
    </span>
  );
}
