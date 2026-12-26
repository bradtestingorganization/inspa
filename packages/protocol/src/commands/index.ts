/**
 * The local API as commands: one schema per request and response, one file per area (docs/architecture.md, Local
 * API). `COMMANDS` is every command described so far; `commands.test.ts` walks the CLI's routes and fails on a
 * route that has neither a command here nor a place on its not-yet-described list.
 */

import { matchCommandPath, type Command, type HttpMethod } from "./command.js";
import { agentEditCommands } from "./agent-edit.js";
import { handoffApiCommands } from "./handoff.js";
import { reviewsCommand } from "./reviews.js";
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
import { selectionCommands } from "./selection.js";
import { projectCommands } from "./project.js";
import { runsCommands } from "./runs.js";
import { chatsCommands } from "./chats.js";
import { runQuestionsCommands } from "./run-questions.js";
import { daemonRunQueueCommands } from "./run-queue.js";
import { questionCommands } from "./questions.js";
import { coordinationCommands } from "./coordination.js";
import { proposalsCommands } from "./proposals.js";
import { exploreCommands } from "./explore.js";
import { scratchImageCommands } from "./scratch-images.js";
import { sessionCommands } from "./session.js";
import { setupCommands } from "./setup.js";
import { systemCommands } from "./system.js";
import { tokensCommands } from "./tokens.js";
import { variantsCommands } from "./variants.js";
import { appViewportsCommands } from "./app.js";
import { sketchDraftsCommands } from "./sketch-drafts.js";
import { decisionsCommands } from "./decisions.js";
import { fixturesCommands } from "./fixtures.js";
import { dataCommands } from "./data.js";
import { homeCommands } from "./home.js";
import { contextCommands, launcherContextCommands } from "./context.js";
import { connectorsCommands } from "./connectors.js";
import { designsCommands } from "./designs.js";
import { libraryCommands } from "./library.js";
import { skillCommands } from "./skills.js";
import { mcpServerCommands } from "./mcp-servers.js";
import { removeCommands } from "./remove.js";
import { designSystemCommands } from "./design-system.js";
import { blankDraftsCommands } from "./blank-drafts.js";
import { prototypeDocCommands } from "./prototype-doc.js";
import { exploreDraftsCommands } from "./explore-drafts.js";
import { exportCommands } from "./export.js";
import { shareCommands } from "./share.js";
import { draftSceneCommands } from "./draft-scene.js";

export * from "./command.js";
export * from "./data.js";
export * from "./setup.js";
export * from "./tokens.js";
export * from "./launcher.js";
export * from "./session.js";
export * from "./handoff.js";
export * from "./reviews.js";
export * from "./shapes.js";
export * from "./components.js";
export * from "./canvas.js";
export * from "./variants.js";
export * from "./plan-shapes.js";
export * from "./direct-edits.js";
export * from "./inspector-writes.js";
export * from "./selection.js";
export * from "./project.js";
export * from "./compare-main.js";
export * from "./system.js";
export * from "./agent-edit.js";
export * from "./inspector-assets.js";
export * from "./intentional.js";
export * from "./runs.js";
export * from "./chats.js";
export * from "./run-questions.js";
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
export * from "./sketch-drafts.js";
export * from "./home.js";
export * from "./context.js";
export * from "./blank-drafts.js";
export * from "./prototype-doc.js";
export * from "./explore-drafts.js";
export * from "./export.js";
export * from "./share.js";
export * from "./draft-scene.js";
export * from "./decisions.js";
export * from "./connectors.js";
export * from "./designs.js";
export * from "./design-system.js";
export * from "./library.js";
export * from "./skills.js";
export * from "./mcp-servers.js";
export * from "./remove.js";
export * from "./fixtures.js";

export const COMMANDS: readonly Command[] = [
  ...setupCommands,
  ...tokensCommands,
  ...launcherCommands,
  ...sessionCommands,
  ...handoffApiCommands,
  reviewsCommand,
  ...componentsCommands,
  ...canvasCommands,
  ...variantsCommands,
  ...directEditCommands,
  ...inspectorWriteCommands,
  ...selectionCommands,
  ...projectCommands,
  ...compareMainCommands,
  ...designsCommands,
  ...libraryCommands,
  ...skillCommands,
  ...mcpServerCommands,
  ...removeCommands,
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
  ...proposalsCommands,
  ...exploreCommands,
  ...scratchImageCommands,
  ...eventsCommands,
  ...framesCommands,
  ...appViewportsCommands,
  ...frameStatusCommands,
  ...frameStateCommands,
  ...sketchDraftsCommands,
  ...homeCommands,
  ...contextCommands,
  ...launcherContextCommands,
  ...connectorsCommands,
  ...blankDraftsCommands,
  ...prototypeDocCommands,
  ...exploreDraftsCommands,
  ...exportCommands,
  ...shareCommands,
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
