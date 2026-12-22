/** The Library screens, host side: the daemon's `/api/library*`, and asking the agent for a new component. */
import type { EditorCommands, SessionStore } from "@inspa/editor";
import type { InspaApi } from "../api.js";
import { libraryUrl } from "../library.js";
import { PROMPT_EVENT, type PromptDetail } from "./hostRuns.js";

/** What a run that makes a component is told besides the person's words. */
export const NEW_COMPONENT =
  "Make one new reusable component for this project's library, in the folder its other components are in. Build it from the project's own components, colors and text styles. Give it a prop for each kind it comes in, with a default. Don't use it on any page yet, and don't change any other file.";

export function libraryCommands(api: InspaApi, store: SessionStore): Pick<EditorCommands, "library" | "libraryEdits" | "system"> {
  return {
    system: { cellUrl: (c, props, state) => libraryUrl(store.getState().app.url ?? null, c, props, state) },
    ...(api.library && api.libraryEdits
      ? {
          library: api.library,
          libraryEdits: {
            ...api.libraryEdits,
            askForComponent: (prompt) => {
              const detail: PromptDetail = { prompt, target: { kind: "open" }, context: NEW_COMPONENT };
              window.dispatchEvent(new CustomEvent(PROMPT_EVENT, { detail }));
            },
          },
        }
      : {}),
  };
}
