/**
 * Export as PNG and the session's before shots, host side (master doc › E12, E04 header chips): the editor's
 * `commands.tools` over the classic API's `exportImage` (`POST /api/export-image`) and `sessionShots`
 * (`GET /api/session/shots?wait=0`). Present, the Crit deck's slides, the flow report and the Changed chip are the
 * editor's own and read the doc, session and frame stores.
 *
 * A page's before picture is the before shot of the first change (1..current) made on it, as the classic canvas home drew
 * it: the session store has the steps and their routes, the daemon the shots.
 */
import type { BeforeShot, EditorCommands, SessionStore } from "@inspa/editor";
import type { InspaApi } from "../api.js";
import { routePath } from "../sessionScreens.js";

export function toolsCommands(api: InspaApi, store: SessionStore): Pick<EditorCommands, "tools"> {
  const { exportImage, sessionShots } = api;
  return {
    tools: {
      ...(exportImage ? { exportImage: (req) => exportImage.call(api, req) } : {}),
      ...(sessionShots
        ? {
            beforeShots: async () => {
              const shots = await sessionShots.call(api, { wait: false });
              const { steps, cur } = store.getState();
              const out: Record<string, BeforeShot> = {};
              for (const step of [...steps].filter((s) => s.n >= 1 && s.n <= cur).sort((a, b) => a.n - b.n)) {
                const path = routePath(step.route);
                if (!path || out[path]) continue;
                const shot = shots.steps.find((x) => x.n === step.n);
                if (shot?.before?.page) out[path] = { step: step.n, src: shot.before.page, ...(shot.conditions ? { width: shot.conditions.width } : {}) };
              }
              return out;
            },
          }
        : {}),
    },
  };
}
