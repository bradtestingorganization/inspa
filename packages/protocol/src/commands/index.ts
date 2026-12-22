/**
 * The local API as commands: one schema per request and response, one file per area (docs/architecture.md, Local
 * API). `COMMANDS` is every command described so far; `commands.test.ts` walks the CLI's routes and fails on a
 * route that has neither a command here nor a place on its not-yet-described list.
 */

import { matchCommandPath, type Command, type HttpMethod } from "./command.js";
import { agentEditCommands } from "./agent-edit.js";
import { handoffApiCommands } from "./handoff.js";
import { canvasCommands } from "./canvas.js";
import { compareMainCommands } from "./compare-main.js";
import { componentsCommands } from "./components.js";
import { directEditCommands } from "./direct-edits.js";
import { eventsCommands } from "./events.js";
import { framesCommands, frameStateCommands, frameStatusCommands } from "./frames.js";
import { inspectorWriteCommands } from "./inspector-writes.js";
import { inspectorAssetCommands } from "./inspector-assets.js";
import { intentionalCommands } from "./intentional.js";
import { launcherCommands } from "./launcher.js";
import { presenceCommands } from "./presence.js";
import { projectCommands } from "./project.js";
import { clientWorkspacesCommands } from "./client-workspaces.js";
import { runsCommands } from "./runs.js";
import { chatsCommands } from "./chats.js";
import { runQuestionsCommands } from "./run-questions.js";
import { daemonRunQueueCommands } from "./run-queue.js";
import { questionCommands } from "./questions.js";
import { coordinationCommands } from "./coordination.js";
import { guestCommands } from "./guests.js";
import { proposalsCommands } from "./proposals.js";
import { exploreCommands } from "./explore.js";
import { scratchImageCommands } from "./scratch-images.js";
import { sessionCommands } from "./session.js";
import { setupCommands } from "./setup.js";
import { systemCommands } from "./system.js";
import { ticketsCommands } from "./tickets.js";
import { tokensCommands } from "./tokens.js";
import { variantsCommands } from "./variants.js";
import { appViewportsCommands } from "./app.js";
import { shareCommands } from "./share.js";
import { sketchDraftsCommands } from "./sketch-drafts.js";
import { staticExportCommands } from "./static-export.js";
import { decisionsCommands } from "./decisions.js";
import { fixturesCommands } from "./fixtures.js";
import { dataCommands } from "./data.js";
import { homeCommands } from "./home.js";
import { connectorsCommands } from "./connectors.js";
import { designsCommands } from "./designs.js";
import { designSystemCommands } from "./design-system.js";
import { blankDraftsCommands } from "./blank-drafts.js";
import { exploreDraftsCommands } from "./explore-drafts.js";
import { draftSceneCommands } from "./draft-scene.js";

export * from "./command.js";
export * from "./data.js";
export * from "./setup.js";
export * from "./tokens.js";
export * from "./launcher.js";
export * from "./session.js";
export * from "./handoff.js";
export * from "./shapes.js";
export * from "./components.js";
export * from "./canvas.js";
export * from "./variants.js";
export * from "./plan-shapes.js";
export * from "./direct-edits.js";
export * from "./inspector-writes.js";
export * from "./presence.js";
export * from "./project.js";
export * from "./client-workspaces.js";
export * from "./compare-main.js";
export * from "./tickets.js";
export * from "./system.js";
export * from "./agent-edit.js";
export * from "./inspector-assets.js";
export * from "./intentional.js";
export * from "./runs.js";
export * from "./chats.js";
export * from "./run-questions.js";
export * from "./guests.js";
export * from "./run-follow-up.js";
export * from "./run-queue.js";
export * from "./questions.js";
export * from "./coordination.js";
export * from "./proposals.js";
export * from "./explore.js";
export * from "./scratch-images.js";
export * from "./events.js";
export * from "./frames.js";
export * from "./app.js";
export * from "./share.js";
export * from "./sketch-drafts.js";
export * from "./static-export.js";
export * from "./home.js";
export * from "./blank-drafts.js";
export * from "./explore-drafts.js";
export * from "./draft-scene.js";
export * from "./decisions.js";
export * from "./connectors.js";
export * from "./designs.js";
export * from "./design-system.js";
export * from "./fixtures.js";

export const COMMANDS: readonly Command[] = [
  ...setupCommands,
  ...tokensCommands,
  ...launcherCommands,
  ...sessionCommands,
  ...handoffApiCommands,
  ...componentsCommands,
  ...canvasCommands,
  ...variantsCommands,
  ...directEditCommands,
  ...inspectorWriteCommands,
  ...presenceCommands,
  ...projectCommands,
  ...clientWorkspacesCommands,
  ...compareMainCommands,
  ...designsCommands,
  ...ticketsCommands,
  ...systemCommands,
  ...agentEditCommands,
  ...inspectorAssetCommands,
  ...intentionalCommands,
  ...runsCommands,
  ...chatsCommands,
  ...runQuestionsCommands,
  ...daemonRunQueueCommands,
  ...questionCommands,
  ...coordinationCommands,
  ...guestCommands,
  ...proposalsCommands,
  ...exploreCommands,
  ...scratchImageCommands,
  ...eventsCommands,
  ...framesCommands,
  ...appViewportsCommands,
  ...frameStatusCommands,
  ...frameStateCommands,
  ...shareCommands,
  ...sketchDraftsCommands,
  ...staticExportCommands,
  ...homeCommands,
  ...connectorsCommands,
  ...blankDraftsCommands,
  ...exploreDraftsCommands,
  ...draftSceneCommands,
  ...decisionsCommands,
  ...fixturesCommands,
  ...dataCommands,
  ...designSystemCommands,
];

/** The command for one request, or undefined. `path` is the URL's pathname (no query string). */
export function findCommand(method: HttpMethod | "HEAD", path: string): Command | undefined {
  const m = method === "HEAD" ? "GET" : method;
  return COMMANDS.find((c) => c.method === m && matchCommandPath(c.path, path));
}
