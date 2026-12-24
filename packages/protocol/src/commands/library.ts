/**
 * Commands: the Library screens (cli `library-api.ts` over core `library.ts` and `edit/repeats.ts`). Every write is one
 * step in History. Refusals are {@link ErrorReplySchema}: 409 `busy`, 422 when it can't be done, in plain words.
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";
import { PageRouteSchema } from "./shapes.js";

const route = PageRouteSchema.optional();
const Id = z.string().trim().min(1);
const Written = z.object({ ok: z.literal(true), message: z.string(), files: z.array(z.string()) });
const Ok = z.object({ ok: z.literal(true) });
/** The library new screens are made with; null: the project's own. */
const newScreens = z.string().nullable();

export const libraryCommand = defineCommand({
  name: "components.library",
  group: "components",
  method: "GET",
  path: "/api/library",
  summary: "The project's own components with their kinds and uses, where each style is used, and the address that draws them.",
  request: NoRequestSchema,
  response: z.object({
    parts: z.array(z.looseObject({ id: z.string(), name: z.string(), file: z.string(), uses: z.number(), words: z.string().nullable(), drawn: z.boolean() })),
    uses: z.record(z.string(), z.object({ n: z.number(), files: z.array(z.object({ file: z.string(), n: z.number() })) })),
    preview: z.string().nullable(),
    /** The libraries in use, each with the parts it has that the project hasn't yet. */
    groups: z.array(z.object({ id: z.string(), name: z.string(), docs: z.string(), missing: z.array(z.object({ name: z.string(), line: z.string() })) })),
    newScreens,
  }),
});

export const libraryRepeatsCommand = defineCommand({
  name: "components.library-repeats",
  group: "components",
  method: "GET",
  path: "/api/library/repeats",
  summary: "What is built by hand more than once. With `at` (file:line:column): that piece and the others like it.",
  request: z.object({ at: z.string().optional() }),
  response: z.object({
    repeats: z.array(
      z.looseObject({
        id: z.string(),
        name: z.string(),
        tag: z.string(),
        sites: z.array(z.looseObject({ src: z.string() })),
        fields: z.array(z.looseObject({})),
      }),
    ),
  }),
});

export const libraryCodeCommand = defineCommand({
  name: "components.library-code",
  group: "components",
  method: "GET",
  path: "/api/library/code",
  summary: "The file a component (`file#Name`) is written in.",
  request: z.object({ id: Id }),
  response: z.object({ code: z.string() }),
});

export const librariesCommand = defineCommand({
  name: "components.library-libraries",
  group: "components",
  method: "GET",
  path: "/api/library/libraries",
  summary: "The well-known libraries that can be added, each with what adding it does here or why it can't be.",
  request: NoRequestSchema,
  response: z.object({
    libraries: z.array(z.looseObject({ id: z.string(), name: z.string(), inUse: z.boolean(), blocked: z.string().optional(), plan: z.array(z.string()) })),
    newScreens,
  }),
});

export const makeRepeatCommand = defineCommand({
  name: "components.library-make",
  group: "components",
  method: "POST",
  path: "/api/library/component",
  summary: "Make one component from the pieces at `sites` and use it in each of them.",
  request: z.object({ sites: z.array(z.string()).min(1), name: Id, fields: z.array(z.string()).optional(), route }),
  response: Written.extend({ name: z.string(), componentFile: z.string(), props: z.array(z.string()), swapped: z.number() }),
});

export const notComponentCommand = defineCommand({
  name: "components.library-not-component",
  group: "components",
  method: "POST",
  path: "/api/library/not-component",
  summary: "Stop suggesting a repeat as a component.",
  request: z.object({ id: Id }),
  response: Ok,
});

export const libraryNoteCommand = defineCommand({
  name: "components.library-note",
  group: "components",
  method: "POST",
  path: "/api/library/note",
  summary: "Write when to use a component; the agent follows it too. Empty takes it out.",
  request: z.object({ id: Id, text: z.string(), route }),
  response: Written,
});

export const addLibraryCommand = defineCommand({
  name: "components.library-add",
  group: "components",
  method: "POST",
  path: "/api/library/add",
  summary: "Install a well-known library and use it for new screens.",
  request: z.object({ id: Id, route }),
  response: Written,
});

export const addPartsCommand = defineCommand({
  name: "components.library-add-parts",
  group: "components",
  method: "POST",
  path: "/api/library/add-parts",
  summary: "Copy more of shadcn/ui's components into the project, by their names there (`accordion`).",
  request: z.object({ names: z.array(z.string()).min(1), route }),
  response: Written,
});

export const newScreensCommand = defineCommand({
  name: "components.library-new-screens",
  group: "components",
  method: "POST",
  path: "/api/library/new-screens",
  summary: "Pick the library new screens are made with; null for the project's own.",
  request: z.object({ id: newScreens, route }),
  response: Written,
});

/** The library commands, for `COMMANDS`. */
export const libraryCommands = [
  libraryCommand,
  libraryRepeatsCommand,
  libraryCodeCommand,
  librariesCommand,
  makeRepeatCommand,
  notComponentCommand,
  libraryNoteCommand,
  addLibraryCommand,
  addPartsCommand,
  newScreensCommand,
];
