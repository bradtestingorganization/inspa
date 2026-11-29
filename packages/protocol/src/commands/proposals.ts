/**
 * Commands: component proposals (cli `proposals-api.ts` over core `proposals.ts`). Make component on a selection writes
 * a proposal, a component that does not exist yet, as a draft (master doc › MODE-Drafts, #28): `inspa/drafts/<kebab>/
 * <Name>.tsx`, beside its sidecar `<Name>.json`, instead of the app's source; the canvas shows its variants as a sheet
 * among the drafts, and Promote (the route's name; the app says Make it real) is the one way it becomes code. No agent
 * runs here: iterating a proposal is an ordinary agent edit (`POST /api/edit`) on its file.
 *
 * Create and rename then check the draft import boundary for that proposal's draft (#392): when the draft imports
 * something the app couldn't, or an app file imports the draft, the reply carries `draftImports`
 * ({@link DraftImportWarningSchema}) and the step's summary ends with its plain sentence. The list carries the same
 * `draftImports` on each proposal whose draft crosses the boundary now. A clean proposal has none.
 *
 * Each write is one session step (one Undo) and answers the changed `files`, the History `message` and the `step` it
 * became, if any. Only Promote's step changes the app. Refusals are {@link ErrorReplySchema} with `ok: false` and a
 * `reason`: 400 `invalid-request` (a body that isn't a JSON object, a blank `name` / `src` / `to`, a bad `also`),
 * 403 `out-of-scope` (Promote would write outside the designer's scope), 409 `busy` (another edit is running), 422 with
 * core's refusal ({@link ProposalRefusalSchema}; nothing is written), 405 `{ error: "Use POST" }` for another method.
 *
 * Stricter than the routes on purpose (as in `shapes.ts`): a proposal name is PascalCase here, where the route takes
 * any non-blank string and core refuses it (422 `invalid-name` to create or rename to, `not-found` otherwise); `route`
 * must be a same-origin path, where the route drops a bad one; each of Promote's `also` is a `file:line:col` spot,
 * where the route takes any non-blank string and core refuses it with 422 `invalid`.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";
import { DraftImportWarningSchema, FileDiffSchema, PageRouteSchema, SourceLocationSchema } from "./shapes.js";

/** Promote's other spots at most (cli `MAX_ALSO`). */
const MAX_ALSO = 50;

/** Why core refused a proposal write (core `ProposalRefusal`), the `reason` of a 422. */
export const ProposalRefusalSchema = z.enum(["invalid-name", "exists", "not-found", "moved", "unsafe", "invalid"]);

/** A proposal's name: the component it would be, PascalCase (core `isProposalName`). The routes trim it. */
export const ProposalNameSchema = z
  .string()
  .trim()
  .regex(/^[A-Z][A-Za-z0-9]{0,79}$/, "PascalCase, e.g. StatusCell");

/** A spot in the app's source, `file:line:col` (core `ProposalSpot.src`). */
const SpotSchema = z.string().regex(/^.+:\d+:\d+$/);

/** A proposal as the canvas lists it (core `ProposalInfo`: its sidecar `inspa/drafts/<kebab>/<Name>.json` plus what is read from its file). */
export const ProposalInfoSchema = z.object({
  name: z.string(),
  /** The source file the selection is in (root-relative, POSIX). */
  file: z.string(),
  /** Where the element started when it was proposed (1-based). */
  line: z.number().int().positive(),
  column: z.number().int().positive(),
  /** The element's markup as it was, found again by Promote. */
  snippet: z.string(),
  /** The element's tag, e.g. `td`. */
  tag: z.string(),
  /** Where Promote writes the component (root-relative): `src/components/StatusCell.tsx`. */
  target: z.string(),
  /** ISO time it was proposed. */
  createdAt: z.string(),
  /** The proposal module (core `proposalFile`): `inspa/drafts/<kebab>/<Name>.tsx`, e.g. `inspa/drafts/status-cell/StatusCell.tsx`. */
  proposalFile: z.string(),
  /** Its sheet on the app's dev server: `/__inspa/proposal/<Name>`. */
  route: z.string().startsWith("/__inspa/proposal/"),
  /** The element it came from, `file:line:col`, for the "proposed <Name>" outline on the screen. */
  from: z.string(),
  /** Props the component takes, read from the proposal file. */
  props: z.array(z.string()),
  /** Its variants' names (`proposalVariants` keys), at least `Default` until someone removes it. */
  variants: z.array(z.string()),
  /** The first JSX element the component returns, `file:line:col`: what an agent edit of the proposal selects. */
  rootSrc: z.string().optional(),
});

/** Another spot in the app with the proposal's markup, which Promote can replace too (core `ProposalSpot`). */
export const ProposalSpotSchema = z.object({
  /** `file:line:col` of the element. */
  src: z.string(),
  file: z.string(),
  line: z.number().int().positive(),
  column: z.number().int().positive(),
  /** The spot's first line, trimmed, at most 120 characters. */
  preview: z.string().max(120),
});

/** What every proposal write answers besides its own fields. `step` is the session step it became, if any. */
const ProposalStepShape = {
  ok: z.literal(true),
  files: z.array(z.string()),
  /** The step's line in History. */
  message: z.string(),
  step: z.number().int().optional(),
};

export const listProposalsCommand = defineCommand({
  name: "components.proposals",
  group: "components",
  method: "GET",
  path: "/api/proposals",
  summary:
    "The project's component proposals, by name (none when there are no proposal drafts). Each one whose draft crosses the import boundary now carries `draftImports`.",
  request: NoRequestSchema,
  response: z.object({ proposals: z.array(ProposalInfoSchema.extend({ draftImports: DraftImportWarningSchema.optional() })) }),
});

export const createProposalCommand = defineCommand({
  name: "components.propose",
  group: "components",
  method: "POST",
  path: "/api/proposals",
  summary:
    "Make component, as a proposal: core's extraction of the element at `src`, written to its draft, `inspa/drafts/<kebab>/<Name>.tsx`; the app's source is read, never written. 422 `invalid-name`, `exists` (a proposal, component or draft folder has the name), `not-found` (no element at `src`), `invalid`.",
  request: z.object({
    /** The element to propose, as the overlay stamps it. */
    src: SourceLocationSchema,
    name: ProposalNameSchema,
    /** The page it was made on, kept on the step. */
    route: PageRouteSchema.optional(),
  }),
  response: z.object({
    ...ProposalStepShape,
    proposal: ProposalInfoSchema,
    files: z.array(z.string()).length(1),
    /** The proposal's draft crosses the import boundary (#392); absent when clean. */
    draftImports: DraftImportWarningSchema.optional(),
  }),
});

export const renameProposalCommand = defineCommand({
  name: "components.renameProposal",
  group: "components",
  method: "POST",
  path: "/api/proposals/rename",
  summary:
    "Rename a proposal: its files, the component and its `<Name>Props` inside, and where Promote writes it. Drafts only: the app's source never changes. Renaming to its own name changes nothing. 422 `not-found`, `invalid-name`, `exists`.",
  request: z.object({ name: ProposalNameSchema, to: ProposalNameSchema }),
  response: z.object({
    ...ProposalStepShape,
    proposal: ProposalInfoSchema,
    files: z.array(z.string()).length(1),
    /** The proposal's draft crosses the import boundary (#392); absent when clean. */
    draftImports: DraftImportWarningSchema.optional(),
  }),
});

export const discardProposalCommand = defineCommand({
  name: "components.discardProposal",
  group: "components",
  method: "POST",
  path: "/api/proposals/discard",
  summary: "Remove a proposal. Drafts only: the app's source never changed. 422 `not-found`.",
  request: z.object({ name: ProposalNameSchema }),
  response: z.object({ ...ProposalStepShape, name: z.string(), files: z.array(z.string()).length(0) }),
});

export const proposalMatchesCommand = defineCommand({
  name: "components.proposalMatches",
  group: "components",
  method: "GET",
  path: "/api/proposals/matches",
  summary:
    "Other spots in the app with the same markup as the proposal's origin (at most 50), which Promote can replace too once the designer confirms them. 422 `not-found` (also for a missing `name`).",
  request: z.object({ name: ProposalNameSchema }),
  response: z.object({ matches: z.array(ProposalSpotSchema).max(50) }),
});

export const promoteProposalCommand = defineCommand({
  name: "components.promoteProposal",
  group: "components",
  method: "POST",
  path: "/api/proposals/promote",
  summary:
    "Promote a proposal, all or nothing: write the component at its target, swap the origin's markup (and each of `also`) for `<Name … />` with its import, and delete the proposal. The one step here that changes the app. 422 `not-found`, `exists` (the target or a component of that name exists), `moved` (the markup changed since), `invalid`, `unsafe`; 403 `out-of-scope`.",
  request: z.object({
    name: ProposalNameSchema,
    /** Confirmed spots from {@link proposalMatchesCommand} to replace too. */
    also: z.array(SpotSchema).max(MAX_ALSO).optional(),
    route: PageRouteSchema.optional(),
  }),
  response: z.object({
    ...ProposalStepShape,
    name: z.string(),
    /** The new component file (the proposal's `target`). */
    componentFile: z.string(),
    /** The source file the proposal came from, and where `<Name … />` now starts there: what to select. */
    file: z.string(),
    src: z.string(),
    /** Every app file written: the source files, then the component. */
    files: z.array(z.string()).min(2),
    /** How many spots now use the component: the origin plus the confirmed matches. */
    spots: z.number().int().positive(),
    /** The replaced element's tag. */
    tag: z.string(),
    /** Empty when the diffs couldn't be built (the files are written either way). */
    diffs: z.array(FileDiffSchema),
  }),
});

/** The proposal commands, for `COMMANDS`. */
export const proposalsCommands = [
  listProposalsCommand,
  createProposalCommand,
  renameProposalCommand,
  discardProposalCommand,
  proposalMatchesCommand,
  promoteProposalCommand,
];
