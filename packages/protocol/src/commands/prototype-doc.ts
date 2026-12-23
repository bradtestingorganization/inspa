/**
 * A prototype's steps and links, `inspa/drafts/<slug>/prototype.json` (cli `prototypes.ts` over core `draft-prototype.ts`):
 * the pages a person goes through, in order (the app's own, or screens of the prototype), and what takes them from one to
 * the next. The agent writes it with the screens; the canvas, Play and the Link panel read and change it.
 */
import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";
import { ExploreDraftIdSchema } from "../explore.js";
import { ChatIdSchema } from "./runs.js";

const RouteSchema = z
  .string()
  .max(300)
  .regex(/^\/(?!\/)[^\s"'<>\\]*$/, "a page of the app, like /invoices");
const StepIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

/** One step: a real page (`route`), or a screen of the prototype (`screen`), which `over` draws on top of a real page. */
export const PrototypeStepSchema = z
  .object({
    id: StepIdSchema,
    name: z.string().trim().min(1).max(80),
    /** What happens there, in a few words: "Opens over the page". */
    note: z.string().trim().max(120).optional(),
    route: RouteSchema.optional(),
    screen: ExploreDraftIdSchema.optional(),
    over: RouteSchema.optional(),
  })
  .refine((s) => !s.route !== !s.screen, { message: "a step is a page (route) or a prototype screen (screen)" });

export const PrototypeLinkSchema = z.object({
  from: StepIdSchema,
  to: StepIdSchema,
  /** The element that takes you there: `file:line[:column]`. */
  src: z.string().max(600).optional(),
  /** The server's: the source the element starts with, to find it again after the file changed (core `sourceMark`). */
  mark: z.string().max(64).optional(),
  /** What the element is called, and the text that tells it from others written on the same line. */
  text: z.string().trim().max(120).optional(),
  /** One of several elements written there (a list's rows), counted from 0; every one of them without it. */
  nth: z.number().int().min(0).optional(),
  when: z.enum(["click", "hover", "key"]).default("click"),
  /** With `when: "key"`: the key, as `KeyboardEvent.key`. */
  key: z.string().min(1).max(20).optional(),
  motion: z.enum(["none", "fade", "rise", "slide"]).default("none"),
  ms: z.number().int().min(0).max(2000).default(220),
  feel: z.enum(["soft", "quick", "even"]).default("soft"),
});

export const PrototypeDocSchema = z.object({
  title: z.string().trim().min(1).max(80),
  /** The chat it was made in: messages there keep changing it. */
  chat: ChatIdSchema.optional(),
  steps: z.array(PrototypeStepSchema).min(1).max(20),
  links: z.array(PrototypeLinkSchema).max(60).default([]),
  /** What only looks as if it works, and why. */
  pretend: z
    .array(z.object({ what: z.string().trim().min(1).max(120), why: z.string().trim().max(200).optional() }))
    .max(12)
    .default([]),
});
export type PrototypeDoc = z.infer<typeof PrototypeDocSchema>;
export type PrototypeStep = z.infer<typeof PrototypeStepSchema>;
export type PrototypeLink = z.infer<typeof PrototypeLinkSchema>;

const PartSchema = z.object({
  name: z.string(),
  /** Where people find it in the app. */
  where: z.string(),
  file: z.string(),
  isNew: z.boolean(),
  /** Why this part can't be added. */
  problem: z.string().optional(),
});
export type PrototypePart = z.infer<typeof PartSchema>;

export const savePrototypeCommand = defineCommand({
  name: "edit.savePrototype",
  group: "edit",
  method: "PUT",
  path: "/api/drafts/:name/prototype",
  summary: "Save a prototype's steps and links, as one session step. Changes no file of the app.",
  request: PrototypeDocSchema,
  response: z.object({ ok: z.literal(true), files: z.array(z.string()), step: z.number().int().min(0).optional() }),
});

export const prototypePlanCommand = defineCommand({
  name: "edit.prototypePlan",
  group: "edit",
  method: "GET",
  path: "/api/drafts/:name/add",
  summary: "Where each part of a prototype would go in the app. Writes nothing. `byAgent`: the app switches its pages by hand, so only an agent can add it.",
  request: NoRequestSchema,
  response: z.object({ parts: z.array(PartSchema), pretend: PrototypeDocSchema.shape.pretend, byAgent: z.boolean() }),
});

export const addPrototypeCommand = defineCommand({
  name: "edit.addPrototype",
  group: "edit",
  method: "POST",
  path: "/api/drafts/:name/add",
  summary:
    "Turn a prototype into the app's own code: each screen a page with its route, each link a real one, as one session step. The prototype goes; undo brings it back.",
  request: z.object({ chat: ChatIdSchema.optional() }),
  response: z.object({
    ok: z.literal(true),
    parts: z.array(PartSchema),
    files: z.array(z.string()),
    pages: z.array(z.object({ route: z.string(), name: z.string() })),
    step: z.number().int().min(0).optional(),
  }),
});

export const prototypeDocCommands = [savePrototypeCommand, prototypePlanCommand, addPrototypeCommand];
