import { createAgentProviderRoutes } from "./agent-provider.js";
import { createAppRoutesRoutes, createSharedSectionsRoutes } from "./app-routes.js";
import { createAppViewportsRoutes } from "./app-viewports.js";
import { createComponentsRoutes } from "./components.js";
import { createConnectorsRoutes } from "./connectors.js";
import { createCloudRoutes } from "./cloud.js";
import { createClientWorkspacesRoutes } from "./client-workspaces.js";
import { createControlsRoutes } from "./controls.js";
import { createDesignSystemRoutes } from "./design-system.js";
import { createDirectSupportRoutes } from "./direct-support.js";
import { createDraftsLocationRoutes } from "./drafts-location.js";
import { createFeedbackRoutes } from "./feedback.js";
import { createLauncherRoutes } from "./launcher.js";
import { createMcpStatusRoutes } from "./mcp-status.js";
import { createMetaRoutes } from "./meta.js";
import { createAgentSignInRoutes } from "./agent-sign-in.js";
import { createPresenceRoutes } from "./presence.js";
import { createScratchImageRoutes } from "./scratch-images.js";
import { createRecipesRoutes } from "./recipes.js";
import { createSettingsRoutes } from "./settings.js";
import { createStaticExportRoutes } from "./static-export.js";
import { createStaticHandoffRoutes } from "./static-handoff.js";
import { createTicketsRoutes } from "./tickets.js";
import { createBreakpointsRoutes, createTokensRoutes } from "./tokens.js";
import type { Route, RouteContext, RouteFactory } from "./types.js";
import { createWorkspaceRoutes } from "./workspace.js";

export type { Route, RouteContext, RouteFactory } from "./types.js";
export { readTokens, TAILWIND_TOKEN_FILE } from "./tokens.js";

/**
 * Registry of the server's project/read routes (#962). `startInspaServer` builds every
 * factory once and tries them in this order, after the Host/Origin/token guard (guard.ts)
 * has passed the request, and before the edit routes (edit-routes.ts).
 *
 * ADDING A ROUTE: put it in its own `packages/cli/src/routes/<name>.ts` exporting a
 * `RouteFactory` (`(ctx) => (req, res, path) => boolean`, true when it answered), import it
 * above, and append ONE line at the end of this array. One entry per line keeps parallel PRs
 * merging cleanly; don't edit server.ts. Edit-tool routes go in edit-routes.ts instead.
 */
export const ROUTES: readonly RouteFactory[] = [
  createMetaRoutes, // GET /api/health, /api/config, /api/setup (#184)
  createTokensRoutes, // GET /api/tokens, /api/tokens/usage (#356)
  createBreakpointsRoutes, // GET /api/breakpoints (#395)
  createComponentsRoutes, // GET /api/components[/:name] (#210)
  createRecipesRoutes, // GET/POST /api/recipes (#295)
  createWorkspaceRoutes, // GET/PUT /api/workspace (#327)
  createAppRoutesRoutes, // GET /api/routes (#264)
  createSharedSectionsRoutes, // GET /api/sections (#1413)
  createSettingsRoutes, // GET/PUT /api/settings (#524)
  createTicketsRoutes, // GET/POST /api/tickets, GET /api/tickets/open, POST /api/tickets/start (#1359)
  createDirectSupportRoutes, // GET /api/direct-support (#1493)
  createControlsRoutes, // GET/PUT /api/rules, /api/controls (Ink v8: house rules, scope, locks, ask-first)
  createCloudRoutes(), // GET /api/cloud (Ink v8: the Inspa Cloud sign-in for Share)
  createPresenceRoutes(), // GET/POST /api/presence (Ink v8: who else is in the editor, via Inspa Cloud)
  createScratchImageRoutes, // GET/POST /api/scratch/images (Ink v8: reference images on Scratch, in .inspa/)
  createLauncherRoutes(), // POST /api/launcher (Ink: the Inspa logo opens the launcher, the projects home)
  createStaticHandoffRoutes(), // GET/POST /api/static/handoff (HTML/CSS projects: Send to engineers)
  createAgentProviderRoutes, // GET/PUT /api/agent-provider (#241: Bedrock, Vertex, Azure OpenAI; per user, not per project)
  createAppViewportsRoutes, // GET /api/app/viewports (#441: breakpoints and dark mode for the size and theme chips)
  createDraftsLocationRoutes, // GET/PUT /api/settings/drafts-location (#431: where drafts live, #393)
  createStaticExportRoutes, // GET/POST /api/static/export (#381: HTML/CSS projects: Export → Zip and the other targets)
  createConnectorsRoutes, // GET /api/connectors (#314 FR-12: links and redirects in the code, for the editor's connectors)
  createMcpStatusRoutes, // GET /api/mcp/status (#314 C10: whether inspa's MCP server is running for this project)
  createClientWorkspacesRoutes, // GET /api/workspaces, POST /api/workspaces/current (#1014: client workspaces, per user)
  createAgentSignInRoutes, // POST /api/agents/:agent/sign-in (#1442 ON-4: the agent's own login, or a key it stores)
  createFeedbackRoutes(), // GET /api/feedback, /api/feedback/crash, POST /api/feedback/url (#1506 FB-1: send feedback, crash reports; sends nothing)
  createDesignSystemRoutes, // GET/POST /api/design-system (#1509 DS-1: build the design-system site from tokens, components, rules)
];

/** Instantiate every registered route and return one handler that tries each in order. */
export function createRoutes(ctx: RouteContext, factories: readonly RouteFactory[] = ROUTES): Route {
  const routes = factories.map((make) => make(ctx));
  return (req, res, path) => routes.some((route) => route(req, res, path));
}
