/**
 * Commands: getting a project to open from the launcher (cli `launcher/routes/devserver.ts`, `new-project.ts`,
 * `repos.ts`, `pull.ts`), and the editor's way back to the launcher (cli `routes/launcher.ts`): run the project's
 * dev server, start from zero, clone one of the designer's repositories, open a pull request's branch.
 *
 * - The dev server routes answer the project's {@link DevServerViewSchema}. A crash is said as `reason` and `fix` in
 *   plain words and never quotes the app's output: that leaves only through `devserver/logs`, redacted.
 *   `GET /api/launcher/devserver` without `path` lists every dev server this launcher runs instead.
 * - `POST /api/launcher/clone` and `POST /api/launcher/pull/prepare` answer 200 and an NDJSON stream
 *   (`application/x-ndjson`): their `response` here is ONE line, and the last line is `done` or `failed`. A request
 *   refused before the stream starts answers a JSON refusal.
 * - Refusals are {@link ErrorReplySchema}: `{ error }` with 400 (malformed), 409 (an HTML/CSS project has no dev
 *   server; the app is not running for `session`), 422 (a folder that can't be opened). The repos and clone routes
 *   answer `{ error: <code>, message }`: 401 `signed-out`, 400 `bad-name` / `bad-folder`, 409 `folder-taken`,
 *   403 `no-access`, 502 `offline`.
 *
 * Deliberately stricter than the routes: `after`, `page` and `perPage` must be whole numbers (the routes read
 * anything else as absent), `session` and `app` of a cancel must be booleans, `mode` of a prepare and `host` of a pull link are checked as the route
 * does. A new project's name is cut to 80 characters by the route; the schema takes any length.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { MODEL_SERVICE_IDS } from "../model-services.js";
import { defineCommand, NoRequestSchema } from "./command.js";
import { LauncherFolderSchema, LauncherToolchainSchema, QueryCountSchema } from "./launcher-steps.js";

const FolderRequest = z.object({ path: LauncherFolderSchema });

// ── the dev server ──

/** The project's dev server as the launcher runs it (cli `DevServerView`). */
export const DevServerViewSchema = z.object({
  /** The project folder (real path). */
  path: z.string(),
  state: z.enum(["stopped", "starting", "running", "crashed"]),
  /** Where the app answers, once a port is known; the same across restarts. */
  url: z.string().nullable(),
  /** `crashed`: what is wrong, in one sentence. */
  reason: z.string().nullable(),
  /** `crashed`: what to do about it, when that is known. */
  fix: z.string().nullable(),
  /** The project's editor, when its session is open. */
  editorUrl: z.string().nullable(),
  /** `crashed` because the app is missing settings: the env step is where to give them. */
  needsSettings: z.literal(true).optional(),
  toolchain: LauncherToolchainSchema.optional(),
});

export const devServerCommand = defineCommand({
  name: "launcher.devServer",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/devserver",
  summary:
    "The project's dev server; without `path`, `{ servers }`: every dev server this launcher was asked to run. 409 for an HTML/CSS project, which needs none.",
  request: z.object({ path: LauncherFolderSchema.optional() }),
  response: z.union([DevServerViewSchema, z.object({ servers: z.array(DevServerViewSchema) })]),
});

export const devServerStartCommand = defineCommand({
  name: "launcher.devServerStart",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/devserver/start",
  summary: "Start the project's own `dev` script (nothing when it runs). Answers at once with `starting`; ask the view again for `running` or `crashed`.",
  request: FolderRequest,
  response: DevServerViewSchema,
});

export const devServerStopCommand = defineCommand({
  name: "launcher.devServerStop",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/devserver/stop",
  summary: "Stop the dev server and its whole process tree; answers once it is gone.",
  request: FolderRequest,
  response: DevServerViewSchema,
});

export const devServerRestartCommand = defineCommand({
  name: "launcher.devServerRestart",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/devserver/restart",
  summary: "Stop, then start on the same port: the URL does not change.",
  request: FolderRequest,
  response: DevServerViewSchema,
});

export const devServerLogsCommand = defineCommand({
  name: "launcher.devServerLogs",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/devserver/logs",
  summary: "What the app printed after line `after` (absent or 0: everything kept), its secrets redacted, for Details. Pass `next` as the next `after`.",
  request: z.object({ path: LauncherFolderSchema, after: QueryCountSchema.optional() }),
  response: z.object({ lines: z.array(z.string()), next: z.number().int().nonnegative() }),
});

export const devServerSessionCommand = defineCommand({
  name: "launcher.devServerSession",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/devserver/session",
  summary:
    "Make sure the dev server runs, then start the project's editor on it. 409 when the app does not start; a failed editor stops an app started only for it.",
  request: FolderRequest,
  response: z.object({ editorUrl: z.string(), server: DevServerViewSchema }),
});

export const devServerCancelCommand = defineCommand({
  name: "launcher.devServerCancel",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/devserver/cancel",
  summary:
    "An open under way was cancelled: stop and forget its dev server, unless the project's editor uses it. `session`: also stop the editor this launcher was starting for it; `app: false`: leave the dev server.",
  request: z.object({ path: LauncherFolderSchema, session: z.boolean().optional(), app: z.boolean().optional() }),
  response: DevServerViewSchema,
});

// ── start from zero ──

export const newProjectFolderCommand = defineCommand({
  name: "launcher.newProjectFolder",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/new",
  summary: "The folder new projects go into.",
  request: NoRequestSchema,
  response: z.object({ folder: z.string() }),
});

export const newProjectCommand = defineCommand({
  name: "launcher.newProject",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/new",
  summary:
    "Write and commit a new React app in `folder` (new or empty): with its own parts in `look`, on `library`, or as a copy of the project `copyOf`. 409 when something is there.",
  request: z.object({
    name: z.string().trim().min(1),
    folder: LauncherFolderSchema,
    look: z
      .object({
        color: z.enum(["ink", "indigo", "blue", "green", "teal", "orange", "pink"]),
        corners: z.enum(["square", "soft", "round"]),
        lettering: z.enum(["plain", "bookish", "technical"]),
      })
      .optional(),
    library: z.enum(["mui", "radix", "mantine", "chakra", "heroui", "antd", "react-aria"]).optional(),
    copyOf: LauncherFolderSchema.optional(),
  }),
  response: z.object({ path: z.string() }),
});

// ── Home ──

const HomeDesignSchema = z.object({
  slug: z.string(),
  name: z.string(),
  changes: z.number().int().min(0),
  prototypes: z.number().int().min(0),
  status: z.enum(["draft", "in-review", "approved", "shipped", "closed", "handed-off"]),
  pr: z.object({ number: z.number() }).optional(),
  /** When its picture was taken; null: there is none. */
  picture: z.number().nullable(),
  lastUsed: z.string(),
});

export const homeCommand = defineCommand({
  name: "launcher.home",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/home",
  summary: "The projects, last opened first, each with its designs, as they are on disk. `prs=1` also asks GitHub's own tool how their pull requests stand.",
  request: z.object({ prs: z.literal("1").optional() }),
  response: z.object({
    projects: z.array(
      z.object({
        path: z.string(),
        name: z.string(),
        repo: z.string().optional(),
        /** The folder is no longer there. */
        missing: z.boolean(),
        /** Its canvas is open. */
        running: z.boolean(),
        branch: z.string().nullable(),
        noDesigns: z.string().optional(),
        picture: z.number().nullable(),
        designs: z.array(HomeDesignSchema),
        /** What was changed in the project's library; none until something was. `@library` opens it. */
        library: HomeDesignSchema.optional(),
      }),
    ),
  }),
});

export const homePictureCommand = defineCommand({
  name: "launcher.homePicture",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/home/picture",
  summary: "The last picture Inspa took of a design's page (`original`: of the project's), a PNG. 404 before there is one.",
  request: z.object({ path: LauncherFolderSchema, slug: z.string() }),
  response: z.unknown(),
});

export const homePagesCommand = defineCommand({
  name: "launcher.homePages",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/home/pages",
  summary: "What a project is made with, and the pages found in its code.",
  request: FolderRequest,
  response: z.object({ stack: z.array(z.string()), pages: z.array(z.object({ path: z.string(), dynamic: z.boolean() })) }),
});

export const homeDesignCommand = defineCommand({
  name: "launcher.homeDesign",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/home/design",
  summary: "In a project whose canvas is open, open the design `slug`; without one, make a design and open it.",
  request: z.object({ path: LauncherFolderSchema, slug: z.string().optional() }),
  response: z.object({ slug: z.string() }),
});

export const homeDeleteDesignCommand = defineCommand({
  name: "launcher.homeDeleteDesign",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/home/design/delete",
  summary: "Delete a design with its branch and chats, not its pull request. 409 while the agent works in it, unless `stop`.",
  request: z.object({ path: LauncherFolderSchema, slug: z.string(), stop: z.boolean().optional() }),
  response: z.object({ ok: z.literal(true) }),
});

export const homeCloseCommand = defineCommand({
  name: "launcher.homeClose",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/home/close",
  summary: "Close a project that is running: its canvas and the app Inspa runs for it stop. 409 while the agent works in it, unless `stop`.",
  request: z.object({ path: LauncherFolderSchema, stop: z.boolean().optional() }),
  response: z.object({ ok: z.literal(true) }),
});

export const homeTabsCommand = defineCommand({
  name: "launcher.homeTabs",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/home/tabs",
  summary: "The projects that have a tab in Inspa's window. They keep running when another project opens.",
  request: z.object({ paths: z.array(LauncherFolderSchema) }),
  response: z.object({ ok: z.literal(true) }),
});

export const homeTrashCommand = defineCommand({
  name: "launcher.homeTrash",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/home/trash",
  summary: "Move a project's folder to the computer's Trash and take it off Home. Only for a project Home lists.",
  request: z.object({ path: LauncherFolderSchema }),
  response: z.object({ ok: z.literal(true) }),
});

// ── Settings and Agents ──

const SetupRequest = z.object({ path: LauncherFolderSchema.optional() });
const ProjectSetupSchema = z.object({
  path: z.string(),
  name: z.string(),
  start: z.object({ script: z.string(), choices: z.array(z.object({ script: z.string(), command: z.string() })) }).nullable(),
  base: z.object({ branch: z.string(), choices: z.array(z.string()) }).nullable(),
});
const AgentsSetupSchema = z.object({
  chat: z.object({ name: z.string(), state: z.enum(["ready", "sign-in", "missing"]), detail: z.string(), fix: z.string().optional() }),
  github: z.enum(["connected", "sign-in", "missing"]),
  own: z.array(z.object({ id: z.enum(["claude", "codex", "cursor"]), state: z.enum(["added", "found", "missing"]) })),
  command: z.string(),
  paste: z.object({ file: z.string(), text: z.string() }).optional(),
});

export const setupProjectCommand = defineCommand({
  name: "launcher.setup",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/setup",
  summary:
    "Settings of the project at `path` (on Home; a project's own editor answers for itself): the script that starts it and the branch its pull requests go into.",
  request: SetupRequest,
  response: z.object({ project: ProjectSetupSchema.nullable() }),
});

export const saveSetupCommand = defineCommand({
  name: "launcher.saveSetup",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/setup",
  summary: "Save them, in the project's `.inspa/settings.json`.",
  request: z.object({ script: z.string().optional(), branch: z.string().optional() }),
  response: z.object({ project: ProjectSetupSchema }),
});

export const agentsSetupCommand = defineCommand({
  name: "launcher.agents",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/setup/agents",
  summary: "Which coding agents are on this computer, signed in and connected to the project, and whether GitHub is connected. Starts no agent.",
  request: SetupRequest,
  response: AgentsSetupSchema,
});

export const addAgentCommand = defineCommand({
  name: "launcher.addAgent",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/setup/agents",
  summary: "Connect an agent to the project, as `inspa init --agent` does. `paste` is what is left for the person, whose home folder Inspa does not write to.",
  request: z.object({ agent: z.enum(["claude", "codex", "cursor"]) }),
  response: AgentsSetupSchema,
});

/** Claude Code, Codex or a model service as Settings shows it. Never holds a token or a key. */
const AccountIdSchema = z.enum(["claude", "codex", ...MODEL_SERVICE_IDS]);
const AgentAccountSchema = z.object({
  id: AccountIdSchema,
  name: z.string(),
  inUse: z.boolean(),
  state: z.enum(["missing", "getting", "signed-out", "waiting", "ready", "unknown", "no-key"]),
  detail: z.string(),
  problem: z.string().optional(),
  url: z.string().optional(),
  takesCode: z.boolean().optional(),
  canGet: z.boolean().optional(),
  link: z.string().optional(),
  canSignOut: z.boolean().optional(),
  /** A model service, on the person's own key; `link` is where to get one. */
  service: z.literal(true).optional(),
});

export const agentAccountsCommand = defineCommand({
  name: "launcher.accounts",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/setup/accounts",
  summary: "Claude Code, Codex and the model services: which is here, which is signed in or has a key, and which one Inspa uses.",
  request: NoRequestSchema,
  response: z.object({ accounts: z.array(AgentAccountSchema) }),
});

export const agentAccountActionCommand = defineCommand({
  name: "launcher.accountAction",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/setup/accounts/*",
  summary:
    "`sign-in`, `code` (what the sign-in page showed), `cancel`, `sign-out`, `use` or `get` an agent, with the agent's own command; `key` checks and saves a model service's key, sent in `code`.",
  request: z.object({ agent: AccountIdSchema, code: z.string().optional() }),
  response: z.object({ accounts: z.array(AgentAccountSchema) }),
});

/** GitHub on this computer (cli `github-account.ts`). Never holds a token. */
const GithubAccountSchema = z.object({
  state: z.enum(["connected", "waiting", "signed-out", "missing"]),
  login: z.string().optional(),
  code: z.string().optional(),
  url: z.string().optional(),
  problem: z.string().optional(),
});

export const githubAccountCommand = defineCommand({
  name: "launcher.github",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/setup/github",
  summary: "Whether GitHub is connected, and the code to type there while it is being connected.",
  request: NoRequestSchema,
  response: z.object({ github: GithubAccountSchema }),
});

export const githubAccountActionCommand = defineCommand({
  name: "launcher.githubAction",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/setup/github/*",
  summary: "`connect` GitHub, `cancel` a sign-in that is waiting, or `sign-out`.",
  request: NoRequestSchema,
  response: z.object({ github: GithubAccountSchema }),
});

/** Reading designs from Figma (core `figma/read.ts`). Never holds the token. */
const FigmaAccountSchema = z.object({ connected: z.boolean() });

export const figmaAccountCommand = defineCommand({
  name: "launcher.figma",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/setup/figma",
  summary: "Whether Inspa has a Figma token to read designs with.",
  request: NoRequestSchema,
  response: z.object({ figma: FigmaAccountSchema }),
});

export const figmaAccountActionCommand = defineCommand({
  name: "launcher.figmaAction",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/setup/figma/*",
  summary: "`connect` with a `token` (checked, then kept on this computer), `disconnect`, or `read` the frame a `link` is to.",
  request: z.object({ token: z.string().optional(), link: z.string().optional() }),
  response: z.union([
    z.object({ figma: FigmaAccountSchema }),
    z.object({
      design: z.object({
        id: z.string(),
        name: z.string(),
        w: z.number(),
        h: z.number(),
        picture: z.object({ mediaType: z.enum(["image/png", "image/jpeg"]), data: z.string() }).optional(),
        left: z.string().optional(),
      }),
    }),
  ]),
});

export const licensesCommand = defineCommand({
  name: "launcher.licenses",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/setup/licenses",
  summary: "The packages Inspa is built with, and the license each one names.",
  request: SetupRequest,
  response: z.object({ packages: z.array(z.object({ name: z.string(), version: z.string(), license: z.string() })) }),
});

export const aboutCommand = defineCommand({
  name: "launcher.about",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/setup/about",
  summary: "Inspa's version and the system it runs on, for a problem report.",
  request: SetupRequest,
  response: z.object({ version: z.string(), system: z.string() }),
});

// ── the designer's repositories ──

/** `owner/name` of a GitHub repository (cli `parseFullName`). */
const NamePart = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,100}$/)
  .refine((s) => !s.startsWith(".") && !s.startsWith("-"), "not a repository name");
export const RepoFullNameSchema = z.string().refine((s) => {
  const parts = s.split("/");
  return parts.length === 2 && parts.every((p) => NamePart.safeParse(p).success);
}, "owner/name");

/** One of the designer's repositories (cli `Repo`). */
export const LauncherRepoSchema = z.object({
  fullName: z.string(),
  owner: z.string(),
  name: z.string(),
  private: z.boolean(),
  description: z.string().nullable(),
  /** ISO time of the last push; null when nothing was pushed. */
  pushedAt: z.string().nullable(),
  defaultBranch: z.string().nullable(),
  /** Already on this computer, in `path`. */
  cloned: z.boolean(),
  /** Where it is, or where a clone would put it. */
  path: z.string(),
});

export const reposCommand = defineCommand({
  name: "launcher.repos",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/repos",
  summary: "The repositories the signed-in designer can read, most recently pushed first; `q` filters by name. `root` is the projects folder.",
  request: z.object({ q: z.string().optional(), page: QueryCountSchema.optional(), perPage: QueryCountSchema.optional() }),
  response: z.object({ repos: z.array(LauncherRepoSchema), page: z.number().int().positive(), hasMore: z.boolean(), root: z.string() }),
});

const CloneRequest = z.object({
  fullName: RepoFullNameSchema,
  /** A folder instead of `<root>/<owner>/<repo>`: inside the projects or home folder. */
  dir: LauncherFolderSchema.optional(),
});

/** One line of the clone stream (cli `CloneStep`): steps, then `done` with `path` or `failed` with `error` and `message`. */
export const CloneStepSchema = z.object({
  phase: z.enum(["starting", "counting", "receiving", "resolving", "checking-out", "done", "failed"]),
  text: z.string(),
  percent: z.number().min(0).max(100).optional(),
  path: z.string().optional(),
  /** `done`: it was already on this computer and nothing was downloaded. */
  existing: z.boolean().optional(),
  error: z.string().optional(),
  message: z.string().optional(),
});

export const cloneCommand = defineCommand({
  name: "launcher.clone",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/clone",
  summary:
    "Clone a repository into the projects folder, as an NDJSON stream of steps (`response` is one line). One already there is the single line `done` with `existing`; a second call joins a running clone.",
  request: CloneRequest,
  response: CloneStepSchema,
});

export const cancelCloneCommand = defineCommand({
  name: "launcher.cancelClone",
  group: "launcher",
  method: "DELETE",
  path: "/api/launcher/clone",
  summary: "Stop that clone and remove what it wrote (closing the stream does not stop it).",
  request: CloneRequest,
  response: z.object({ cancelled: z.boolean() }),
});

// ── a pull request's branch ──

const Sha = z.string().regex(/^[0-9a-fA-F]{40}$/);

/** A pull request link, checked field by field (cli `parsePullLink`): names a pull request, a branch, or both. */
const PullLinkShape = {
  host: z.literal("github.com").optional(),
  owner: z.string(),
  repo: z.string(),
  /** A number, or its digits as the link spelled them. */
  pr: z
    .union([
      z.number().int().min(1).max(999_999_999),
      z
        .string()
        .regex(/^\d{1,9}$/)
        .refine((s) => Number(s) >= 1),
    ])
    .optional(),
  branch: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9._/+-]+$/)
    .refine(
      (b) => !/^[-/]|\/$|\.$|\.lock$/.test(b) && !b.includes("..") && !b.includes("//") && b !== "HEAD" && b.split("/").every((p) => !p.startsWith(".")),
      "a branch name git can check out",
    )
    .optional(),
  /** `owner/name` of the repository the branch lives in (a fork). */
  headRepo: RepoFullNameSchema.optional(),
  headSha: Sha.optional(),
};
const isRepo = (l: { owner: string; repo: string }) => RepoFullNameSchema.safeParse(`${l.owner}/${l.repo}`).success;
const namesPullOrBranch = (l: { pr?: unknown; branch?: unknown }) => l.pr !== undefined || l.branch !== undefined;
const PullLinkRequest = z.object(PullLinkShape).refine(isRepo, "names a GitHub repository").refine(namesPullOrBranch, "names a pull request or a branch");

/** What the confirmation shows (cli `Description`): the pull request as GitHub has it, the clone it would use, and which warning. */
export const PullDescriptionSchema = z.object({
  owner: z.string(),
  repo: z.string(),
  fullName: z.string(),
  pr: z.number().int().nullable(),
  url: z.string().nullable(),
  title: z.string().nullable(),
  /** Null when GitHub could not be asked (`checked: false`). */
  author: z.string().nullable(),
  fork: z.boolean(),
  headRepo: z.string().nullable(),
  branch: z.string().nullable(),
  headSha: z.string().nullable(),
  baseBranch: z.string().nullable(),
  state: z.string().nullable(),
  /** The link named a commit and the pull request has moved past it. */
  moved: z.boolean(),
  canPush: z.boolean(),
  /** GitHub answered: the fields are GitHub's, not the link's. */
  checked: z.boolean(),
  notice: z.string().optional(),
  /** The clone that would be used, or null: it would be downloaded into `cloneTo`. */
  local: z.object({ path: z.string(), dirty: z.boolean(), from: z.enum(["recents", "projects-folder"]) }).nullable(),
  cloneTo: z.string(),
  worktree: z.string(),
  trusted: z.boolean(),
  /** `short` only for a trusted repository whose pull request GitHub confirmed is not from a fork. */
  warning: z.enum(["full", "short"]),
});

export const describePullCommand = defineCommand({
  name: "launcher.describePull",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/pull/describe",
  summary: "What opening a pull request's branch would do, for the confirmation. Clones, fetches, installs and runs nothing.",
  request: PullLinkRequest,
  response: PullDescriptionSchema,
});

/** One line of the prepare stream (cli `PullStep`): steps, then `done` with `path` and `sha`, or `failed` with `message`. */
export const PullStepSchema = z.object({
  phase: z.enum(["clone", "fetch", "worktree", "checkout", "done", "failed"]),
  text: z.string(),
  percent: z.number().min(0).max(100).optional(),
  path: z.string().optional(),
  sha: z.string().optional(),
  moved: z.boolean().optional(),
  /** `done`: what the person should know before the editor opens (another commit than the one confirmed, kept local changes). */
  notes: z.array(z.string()).optional(),
  message: z.string().optional(),
});

export const preparePullCommand = defineCommand({
  name: "launcher.preparePull",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/pull/prepare",
  summary:
    "After the person confirmed: get the branch into a folder of its own (`worktree`, the default) or the clean clone (`checkout`), as an NDJSON stream of steps (`response` is one line). Deletes no folder.",
  request: z
    .object({ ...PullLinkShape, confirmedSha: Sha.optional(), mode: z.enum(["worktree", "checkout"]).optional() })
    .refine(isRepo, "names a GitHub repository")
    .refine(namesPullOrBranch, "names a pull request or a branch"),
  response: PullStepSchema,
});

export const trustPullRepoCommand = defineCommand({
  name: "launcher.trustRepo",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/pull/trust",
  summary: "Trust this repository (or stop), only when the person chose it: its pull requests then get the short warning.",
  request: z
    .object({ host: z.literal("github.com").optional(), owner: z.string(), repo: z.string(), trusted: z.boolean() })
    .refine(isRepo, "names a GitHub repository"),
  response: z.object({ trusted: z.boolean() }),
});

// ── from the editor ──

export const openLauncherCommand = defineCommand({
  name: "setup.openLauncher",
  group: "setup",
  method: "POST",
  path: "/api/launcher",
  summary:
    "The editor's Inspa logo: the launcher's address, reusing a running launcher or starting one with this CLI. 502 when it can't start; 405 for any other method.",
  request: NoRequestSchema,
  response: z.object({ url: z.string() }),
});

export const launcherProjectCommands = [
  devServerCommand,
  devServerStartCommand,
  devServerStopCommand,
  devServerRestartCommand,
  devServerLogsCommand,
  devServerSessionCommand,
  devServerCancelCommand,
  newProjectFolderCommand,
  newProjectCommand,
  homeCommand,
  homePictureCommand,
  homePagesCommand,
  homeDesignCommand,
  homeDeleteDesignCommand,
  homeCloseCommand,
  homeTabsCommand,
  homeTrashCommand,
  setupProjectCommand,
  saveSetupCommand,
  agentsSetupCommand,
  addAgentCommand,
  agentAccountsCommand,
  agentAccountActionCommand,
  githubAccountCommand,
  githubAccountActionCommand,
  figmaAccountCommand,
  figmaAccountActionCommand,
  licensesCommand,
  aboutCommand,
  reposCommand,
  cloneCommand,
  cancelCloneCommand,
  describePullCommand,
  preparePullCommand,
  trustPullRepoCommand,
  openLauncherCommand,
] as const;
