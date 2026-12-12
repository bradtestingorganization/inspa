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

/** One transition on a draft element (MO-2's `MotionTransition`): a CSS property, times in ms, a CSS easing. */
const DraftMotionTransitionSchema = z.object({
  property: z.string().min(1),
  durationMs: z.number().min(0).max(60_000),
  easing: z.string().min(1).max(300),
  delayMs: z.number().min(0).max(60_000),
});

/** One declaration in a state; `""` removes it on a change. */
const DraftMotionDeclSchema = z.object({ prop: z.string().min(1), value: z.string().max(300) });

/** MO-2's states (hover, press = `active`, focus-visible), plus `enter`: the styles a draft element appears from. */
const DraftMotionStatesSchema = z.object({
  hover: z.array(DraftMotionDeclSchema).optional(),
  active: z.array(DraftMotionDeclSchema).optional(),
  focusVisible: z.array(DraftMotionDeclSchema).optional(),
  enter: z.array(DraftMotionDeclSchema).optional(),
});

const DraftMotionSchema = z.object({ transition: z.array(DraftMotionTransitionSchema), states: DraftMotionStatesSchema });

export const readDraftMotionCommand = defineCommand({
  name: "canvas.draftMotion",
  group: "canvas",
  method: "GET",
  path: "/api/draft-scene/motion",
  summary:
    "The motion on a draft's elements (#1600, DX-13): per layer id, its transitions and hover / press / focus / enter states, kept in the canvas document next to the scene. The canvas-level scene, or one draft frame's with ?frame=<id>.",
  request: z.object({ frame: DraftFrameIdSchema.optional() }),
  response: z.object({ motion: z.record(z.string(), DraftMotionSchema), where: DraftSceneWhereSchema }),
});

export const saveDraftMotionCommand = defineCommand({
  name: "canvas.saveDraftMotion",
  group: "canvas",
  method: "POST",
  path: "/api/draft-scene/motion",
  summary:
    "Change one draft element's motion with the inspector's Motion-section change (MO-2's { transition?, states? }, plus `enter`): `transition` replaces the list, each state merges by property and a value of \"\" removes it. Answers the element's motion, null when none is left.",
  request: z.object({
    layer: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
    frame: DraftFrameIdSchema.optional(),
    patch: z
      .object({ transition: z.array(DraftMotionTransitionSchema).max(12).optional(), states: DraftMotionStatesSchema.optional() })
      .refine((p) => p.transition !== undefined || p.states !== undefined, "send `transition` or `states`"),
  }),
  response: z.object({ ok: z.literal(true), motion: DraftMotionSchema.nullable(), where: DraftSceneWhereSchema }),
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
export const draftSceneCommands = [readDraftSceneCommand, saveDraftSceneCommand, readDraftMotionCommand, saveDraftMotionCommand, makeDraftRealCommand];
