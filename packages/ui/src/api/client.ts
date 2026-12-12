// `InspaApi` and `createApi`: every feature module's calls, combined. New calls go in a feature module, not here.
import { setupApi, type SetupApi } from "./setup.js";
import { editApi, type EditApi } from "./edit.js";
import { sessionApi, type SessionApi } from "./session.js";
import { notesApi, type NotesApi } from "./notes.js";
import { prototypesApi, type PrototypesApi } from "./prototypes.js";
import { tokensApi, type TokensApi } from "./tokens.js";
import { stylesApi, type StylesApi } from "./styles.js";
import { assetsApi, type AssetsApi } from "./assets.js";
import { componentsApi, type ComponentsApi } from "./components.js";
import { textApi, type TextApi } from "./text.js";
import { propsApi, type PropsApi } from "./props.js";
import { structureApi, type StructureApi } from "./structure.js";
import { imagesApi, type ImagesApi } from "./images.js";
import { canvasApi, type CanvasApi } from "./canvas.js";
import { recipesApi, type RecipesApi } from "./recipes.js";
import { tailwindApi, type TailwindApi } from "./tailwind.js";
import { settingsApi, type SettingsApi } from "./settings.js";
import { cloudApi, controlsApi, type CloudApi, type ControlsApi } from "./controls.js";
import { iconsApi, type IconsApi } from "./icons.js";
import { labelsApi, type LabelsApi } from "./labels.js";
import { motionApi, type MotionApi } from "./motion.js";
import { intentionalApi, type IntentionalApi } from "./intentional.js";
import { ticketsApi, type TicketsApi } from "./tickets.js";
import { proposalsApi, type ProposalsApi } from "./proposals.js";
import { staticHandoffApi, type StaticHandoffApi } from "./static-handoff.js";
import { workspacesApi, type WorkspacesApi } from "./workspaces.js";
import { createHttp } from "./http.js";

/** The whole client: every feature's calls. Add new calls to the matching `api/<feature>.ts`, not here. */
export interface InspaApi
  extends SetupApi,
    EditApi,
    SessionApi,
    NotesApi,
    PrototypesApi,
    TokensApi,
    StylesApi,
    AssetsApi,
    ComponentsApi,
    TextApi,
    PropsApi,
    StructureApi,
    ImagesApi,
    CanvasApi,
    RecipesApi,
    TailwindApi,
    SettingsApi,
    ControlsApi,
    CloudApi,
    IconsApi,
    LabelsApi,
    MotionApi,
    IntentionalApi,
    TicketsApi,
    ProposalsApi,
    StaticHandoffApi,
    WorkspacesApi {}

/** Fetch-based client for the local Inspa server (`npx inspa`). */
export function createApi(base = "", fetchImpl: typeof fetch = (...a) => fetch(...a)): InspaApi {
  const http = createHttp(base, fetchImpl);
  return {
    ...setupApi(http),
    ...editApi(http),
    ...sessionApi(http),
    ...notesApi(http),
    ...prototypesApi(http),
    ...tokensApi(http),
    ...stylesApi(http),
    ...assetsApi(http),
    ...componentsApi(http),
    ...textApi(http),
    ...propsApi(http),
    ...structureApi(http),
    ...imagesApi(http),
    ...canvasApi(http),
    ...recipesApi(http),
    ...tailwindApi(http),
    ...settingsApi(http),
    ...controlsApi(http),
    ...cloudApi(http),
    ...iconsApi(http),
    ...labelsApi(http),
    ...motionApi(http),
    ...intentionalApi(http),
    ...ticketsApi(http),
    ...proposalsApi(http),
    ...staticHandoffApi(http),
    ...workspacesApi(http),
  };
}

/**
 * Resolve the app URL: `GET /api/config` first (the CLI serves it); if that fails
 * (e.g. `npm run dev -w packages/ui` with no CLI), fall back to `?app=<url>`.
 */
export async function resolveAppUrl(api: InspaApi, search: string): Promise<string | null> {
  try {
    return (await api.getConfig()).appUrl;
  } catch {
    const app = new URLSearchParams(search).get("app");
    return app && isHttpUrl(app) ? app : null;
  }
}

function isHttpUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}
