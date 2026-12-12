/**
 * Commands: a draft's drawing (cli `draft-scene-api.ts` over core `draft-scene.ts`, #1150; master doc › E16 › DR-1,
 * DR-7 "Stored", Terms › Draft). The scene is kept in the draft's canvas document, `inspa/canvas.json`: in the draft's
 * own folder for a draft with no repo, on `refs/inspa/explore/<session>` for drawn frames in a repo design, so the
 * working tree stays clean. No `frame` is the canvas-level scene; a `frame` is one draft frame's own scene.
 *
 * Refusals are {@link ErrorReplySchema} with `ok: false`, a plain sentence: 400 for a body that isn't a drawing, a
 * frame id that isn't one or a repo with no design open, 413 for a drawing over 8 MB, 405 for another method, 500
 * when the drawing couldn't be read or saved. Make it real adds 409 for a screen that is already code.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { SceneJsonSchema } from "../scene.js";
import { defineCommand } from "./command.js";

/** Core `FRAME_ID`: the editor's frame id. */
const DraftFrameIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);

/** Where the drawing is kept: the draft's own folder (no repo) or the session's explore ref (a repo design). */
const DraftSceneWhereSchema = z.enum(["folder", "explore"]);

export const readDraftSceneCommand = defineCommand({
  name: "canvas.draftScene",
  group: "canvas",
  method: "GET",
  path: "/api/draft-scene",
  summary:
    "A draft's drawing from its canvas document: the canvas-level scene, or one draft frame's with ?frame=<id>. Null when nothing is drawn yet; a warning when the saved copy couldn't be read and was set aside.",
  request: z.object({ frame: DraftFrameIdSchema.optional() }),
  response: z.object({ scene: SceneJsonSchema.nullable(), where: DraftSceneWhereSchema, warning: z.string().optional() }),
});

export const saveDraftSceneCommand = defineCommand({
  name: "canvas.saveDraftScene",
  group: "canvas",
  method: "PUT",
  path: "/api/draft-scene",
  summary:
    "Save a draft's drawing (the canvas-level scene, or one draft frame's with `frame`) in its canvas document, keeping the rest of the document. A repo design saves it on the explore ref, never in the working tree.",
  request: z.object({ scene: SceneJsonSchema, frame: DraftFrameIdSchema.optional() }),
  response: z.object({ ok: z.literal(true), where: DraftSceneWhereSchema }),
});

const MadeRealFileSchema = z.object({ path: z.string(), content: z.string() });

export const makeDraftRealCommand = defineCommand({
  name: "canvas.makeDraftReal",
  group: "canvas",
  method: "POST",
  path: "/api/draft-scene/make-real",
  summary:
    "Make it real from the scene (#1085, E16 › DR-9): write each top-level frame (or `screen`) of a draft's drawing as one TSX or HTML/CSS file under inspa/drafts/, with project components, flex and grid, and tokens. Tidy runs on every Free frame; the reply lists the frames it couldn't convert, every off-token value, and the layers that stayed on the canvas. `dryRun` returns the code unwritten; a file already there is a 409 unless `replace`.",
  request: z.object({
    frame: DraftFrameIdSchema.optional(),
    screen: z.string().min(1).optional(),
    format: z.enum(["tsx", "html"]).optional(),
    allowAbsolute: z.boolean().optional(),
    dryRun: z.boolean().optional(),
    replace: z.boolean().optional(),
  }),
  response: z.object({
    ok: z.literal(true),
    dryRun: z.literal(true).optional(),
    /** Paths written (relative to the project root), or the files themselves on a dry run. */
    files: z.union([z.array(z.string()), z.array(MadeRealFileSchema)]),
    screens: z.array(z.object({ id: z.string(), component: z.string(), file: z.string() })),
    offToken: z.array(z.object({ layer: z.string(), field: z.string(), value: z.string() })),
    untidy: z.array(z.object({ frame: z.string(), name: z.string(), reason: z.string() })),
    left: z.array(z.string()),
  }),
});

/** The draft scene commands, for `COMMANDS`. */
export const draftSceneCommands = [readDraftSceneCommand, saveDraftSceneCommand, makeDraftRealCommand];
