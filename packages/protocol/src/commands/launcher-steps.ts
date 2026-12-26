/**
 * Commands: the launcher's set-up steps before a project opens (cli `launcher/routes/install.ts`, `env.ts`,
 * `git.ts`, `github.ts`): install its packages, give the settings its env file lacks, check git and the commit
 * identity, and sign in to GitHub.
 *
 * Every request names the project folder as `path`, a full path from the root of the disk (the JSON body of a
 * POST, the query of a GET). Refusals are {@link ErrorReplySchema}: 400 for a malformed request (the env routes
 * answer fixed words that never quote what was sent, since it may hold a secret), 422 for an install in a folder
 * that is not there, 409/500 for a git identity git can't save. The GitHub routes refuse with
 * `{ error: <code>, message }` (`not-configured` 503, `offline`, `expired`, `denied`, `failed`); `message` is the
 * sentence to show.
 *
 * Deliberately stricter than the routes: `since` of the install status must be a whole number (the route reads
 * anything else as 0), `defaults` of an env save must be a boolean (the route takes anything but `true` as
 * false), and a name or an email for git must already fit on one line (the route refuses the rest with words).
 * What a schema can't know is refused by the route alone: a folder that is not there, an email git won't take.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

/** A project folder: a full path from the root of the disk (`/Users/me/site`, `C:\Users\me\site`). */
export const LauncherFolderSchema = z
  .string()
  .trim()
  .min(1)
  .regex(/^(\/|[A-Za-z]:[\\/]|\\\\)/, "a full path from the root of the disk");

const FolderRequest = z.object({ path: LauncherFolderSchema });

/** A whole number sent in a query string. */
export const QueryCountSchema = z.string().regex(/^\d{1,9}$/);

/** Which Node.js and package manager run the project, and a sentence when it is not what the project asks for (cli `ToolchainView`). */
export const LauncherToolchainSchema = z.object({
  /** The Node.js version, or null when none was found. */
  node: z.string().nullable(),
  nodeSource: z.enum(["yours", "inspa"]).nullable(),
  manager: z.string(),
  managerVersion: z.string().nullable(),
  note: z.string().nullable(),
});

// ── install ──

/** Why the Install step is or isn't needed. `installed-above`: every package is found in a folder above (a repository installed from its top). */
const InstallReasonSchema = z.enum(["not-a-package", "installing", "no-node-modules", "lockfile-newer", "up-to-date", "installed-above"]);

/** One install, as a designer reads it (cli `InstallView`); `log` is the raw output from line `logStart` on, for Details. */
export const InstallViewSchema = z.object({
  status: z.enum(["running", "done", "failed", "cancelled", "none"]),
  /** The package manager's name as written in a sentence ("Yarn"); null when nothing was started. */
  manager: z.string().nullable(),
  phase: z.enum(["preparing", "resolving", "downloading", "linking", "building", "done", "failed"]).nullable(),
  /** The current step in plain words. */
  text: z.string(),
  done: z.number().int().nonnegative().optional(),
  total: z.number().int().nonnegative().optional(),
  /** While (and after) a missing package manager is fetched into Inspa's own folder: what, and where it goes. */
  note: z.string().optional(),
  failure: z.object({ kind: z.string(), what: z.string(), fix: z.string() }).optional(),
  warnings: z.array(z.string()).optional(),
  toolchain: LauncherToolchainSchema.optional(),
  logStart: z.number().int().nonnegative(),
  logLength: z.number().int().nonnegative(),
  log: z.array(z.string()),
});

export const installCheckCommand = defineCommand({
  name: "launcher.installCheck",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/install/check",
  summary: "Does the project need the Install step? True while an install of it runs; false when its packages are in place or it has no package.json.",
  request: FolderRequest,
  response: z.object({ needed: z.boolean(), reason: InstallReasonSchema }),
});

export const installStartCommand = defineCommand({
  name: "launcher.installStart",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/install/start",
  summary: "Install the project's packages (one install per install root: a second start joins it, a start after it ended retries). Answers at once.",
  request: FolderRequest,
  response: InstallViewSchema,
});

export const installFixCommand = defineCommand({
  name: "launcher.installFix",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/install/fix",
  summary: "After a failed install: the person's AI picks a package manager version and options, and the packages are installed that way. Answers at once.",
  request: FolderRequest,
  response: InstallViewSchema,
});

export const installStatusCommand = defineCommand({
  name: "launcher.installStatus",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/install/status",
  summary: "The install's state, with its output from line `since` on.",
  request: z.object({ path: LauncherFolderSchema, since: QueryCountSchema.optional() }),
  response: InstallViewSchema,
});

export const installCancelCommand = defineCommand({
  name: "launcher.installCancel",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/install/cancel",
  summary: "Stop the install and every process it started; answers its state once they are gone.",
  request: FolderRequest,
  response: InstallViewSchema,
});

// ── env ──

/** Why an env write was refused; answered with 200, so the page shows `message` and the `.gitignore` line (cli `EnvRefusal`). */
const EnvRefusalSchema = z.object({
  ok: z.literal(false),
  reason: z.enum(["not-a-folder", "bad-target", "symlink", "tracked", "not-ignored", "git-unavailable", "too-large", "io"]),
  /** A plain sentence. Never holds a value. */
  message: z.string(),
  /** With `not-ignored`: the line to add to `.gitignore`. */
  ignoreLine: z.string().optional(),
  missing: z.array(z.string()),
});

/** A key name an env file can hold. */
const EnvKeyNames = z.array(z.string()).max(500);

export const envStatusCommand = defineCommand({
  name: "launcher.envStatus",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/env/status",
  summary: "Which keys the project's example env file names and which no env file sets. Key names and booleans only, never a value.",
  request: FolderRequest,
  response: z.object({
    status: z.enum(["unknown", "missing", "ready"]),
    /** The file values are written to (`.env.local`). */
    file: z.string(),
    exampleFiles: z.array(z.string()),
    keys: z.array(z.object({ key: z.string(), comment: z.string().nullable(), hasDefault: z.boolean(), set: z.boolean() })),
    missing: z.array(z.string()),
    /** The env file the project already has, which `launcher.envOpen` opens. */
    openable: z.string().nullable(),
  }),
});

export const envOpenCommand = defineCommand({
  name: "launcher.envOpen",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/env/open",
  summary: "Open the project's own env file (`openable` in the status, and no other file) in the computer's text editor. `ok` is false when it could not.",
  request: FolderRequest,
  response: z.object({ ok: z.boolean() }),
});

export const envSaveCommand = defineCommand({
  name: "launcher.envSave",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/env/save",
  summary: "Write pasted values to the env file; a value already there is never replaced. `defaults`: also the example's value for every key still unset.",
  request: z.object({
    path: LauncherFolderSchema,
    values: z.record(z.string(), z.string()).refine((v) => Object.keys(v).length <= 500, "at most 500 values"),
    defaults: z.boolean().optional(),
  }),
  response: z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      file: z.string(),
      written: z.array(z.string()),
      /** Left alone: the file already has a value. */
      skipped: z.array(z.string()),
      /** Not a valid name, or a value no env file can hold. */
      rejected: z.array(z.string()),
      missing: z.array(z.string()),
    }),
    EnvRefusalSchema,
  ]),
});

export const envImportCommand = defineCommand({
  name: "launcher.envImport",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/env/import",
  summary: "Take the text of an env file an engineer sent. Keys the example doesn't name are only listed in `unknown`; naming them in `include` writes them.",
  request: z.object({ path: LauncherFolderSchema, text: z.string(), include: EnvKeyNames.optional() }),
  response: z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      file: z.string(),
      set: z.array(z.string()),
      skipped: z.array(z.string()),
      unknown: z.array(z.string()),
      /** In the text with no value. */
      empty: z.array(z.string()),
      rejected: z.array(z.string()),
      missing: z.array(z.string()),
    }),
    EnvRefusalSchema,
  ]),
});

// ── git ──

const GitStateSchema = z.enum(["ok", "missing", "apple-tools", "too-old", "broken"]);

/** What the git step shows (cli `GitPreflight`). `ok`: git works and the step is skipped, though a problem that doesn't block may remain. */
export const GitPreflightSchema = z.object({
  ok: z.boolean(),
  platform: z.enum(["mac", "windows", "linux"]),
  git: z.object({ state: GitStateSchema, version: z.string().nullable(), minVersion: z.string() }),
  identity: z.object({
    state: z.enum(["ok", "missing", "skipped"]),
    name: z.string().nullable(),
    email: z.string().nullable(),
    /** The folder is in a git repository, so the identity can be kept for this project only. */
    inRepo: z.boolean(),
  }),
  problem: z
    .object({
      code: z.enum(["missing", "apple-tools", "too-old", "broken", "identity"]),
      title: z.string(),
      message: z.string(),
      action: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("apple-install"), label: z.string() }),
        z.object({ kind: z.literal("link"), label: z.string(), url: z.string() }),
        z.object({ kind: z.literal("identity") }),
        z.object({ kind: z.literal("recheck") }),
      ]),
      /** False for what the project opens without (a missing name and email). */
      blocking: z.boolean(),
    })
    .nullable(),
});

/** A name or an email git can store: one line, not empty, no `<` or `>`, not read as an option. */
const IdentityValue = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\r\n\0<>]*$/)
  .refine((s) => !s.startsWith("-"), "must not start with a dash");

export const gitCheckCommand = defineCommand({
  name: "launcher.gitCheck",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/git/check",
  summary: "Is git there, new enough, and does it know who signs commits? Starts nothing and opens no dialog, so it can be asked again and again.",
  request: FolderRequest,
  response: GitPreflightSchema,
});

export const gitIdentityCommand = defineCommand({
  name: "launcher.gitIdentity",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/git/identity",
  summary: "Save the name and email commits are signed with, for this project or for every project on the computer (no default), and answer the check again.",
  request: z.object({
    path: LauncherFolderSchema,
    name: IdentityValue,
    email: IdentityValue.pipe(z.string().regex(/^[^\s@]+@[^\s@]+$/)),
    scope: z.enum(["project", "computer"]),
  }),
  response: GitPreflightSchema,
});

export const gitAppleToolsCommand = defineCommand({
  name: "launcher.gitAppleTools",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/git/apple-tools",
  summary: "On a Mac, open Apple's installer for the developer tools; answers at once (400 elsewhere). Then ask the check until git is there.",
  request: NoRequestSchema,
  response: z.object({ started: z.boolean(), message: z.string() }),
});

// ── GitHub sign-in ──

/** Where the GitHub sign-in stands (cli `GithubStatus`). Never carries the token. */
export const GithubStatusSchema = z.object({
  signedIn: z.boolean(),
  login: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  /** A sign-in is waiting for the designer to enter the code. */
  pending: z.boolean(),
  /** With `pending`: why it is slow. Without: why the last sign-in ended. */
  error: z.enum(["not-configured", "offline", "slow-down", "expired", "denied", "failed"]).optional(),
  message: z.string().optional(),
});

export const githubSignInCommand = defineCommand({
  name: "launcher.githubSignIn",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/github/login",
  summary: "Start a GitHub sign-in (device flow): the code to show and the page to open it on.",
  request: NoRequestSchema,
  response: z.object({
    userCode: z.string(),
    verificationUri: z.string(),
    /** Seconds until the code stops working. */
    expiresIn: z.number(),
    /** Seconds GitHub wants between two checks. */
    interval: z.number(),
  }),
});

export const githubSignInStatusCommand = defineCommand({
  name: "launcher.githubSignInStatus",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/github/login",
  summary: "Check on the sign-in; asked every few seconds, GitHub no more often than it allows.",
  request: NoRequestSchema,
  response: GithubStatusSchema,
});

export const githubCancelSignInCommand = defineCommand({
  name: "launcher.githubCancelSignIn",
  group: "launcher",
  method: "DELETE",
  path: "/api/launcher/github/login",
  summary: "Cancel a sign-in that is still waiting; a stored sign-in stays.",
  request: NoRequestSchema,
  response: GithubStatusSchema,
});

export const githubSignOutCommand = defineCommand({
  name: "launcher.githubSignOut",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/github/logout",
  summary: "Cancel any sign-in and forget the stored one.",
  request: NoRequestSchema,
  response: GithubStatusSchema,
});

export const launcherStepCommands = [
  installCheckCommand,
  installStartCommand,
  installFixCommand,
  installStatusCommand,
  installCancelCommand,
  envStatusCommand,
  envOpenCommand,
  envSaveCommand,
  envImportCommand,
  gitCheckCommand,
  gitIdentityCommand,
  gitAppleToolsCommand,
  githubSignInCommand,
  githubSignInStatusCommand,
  githubCancelSignInCommand,
  githubSignOutCommand,
] as const;
