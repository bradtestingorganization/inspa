/**
 * What an app needs that this computer doesn't have, stood in for so that its pages can be seen: its missing settings
 * (`settings.ts`) and its database (`database.ts`). `standIns` is asked by whatever starts the app's own server, and
 * answers with the environment to start it in. An app that has everything gets nothing.
 *
 * It writes only in `<project>/.inspa/stand-in/` (git-ignored) and in what the project's own packages keep in
 * node_modules, and it never replaces a setting the person gave, except the address of a database on this computer that
 * nobody answers.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ensureScratchDir, SCRATCH_DIR } from "@inspa/core";
import { designHome } from "../next-root.js";
import { nodeWorkspaceFs } from "../workspace/index.js";
import { findWorkspace } from "../workspace/workspace.js";
import { certificateFile, databaseHere, type Engine, findDatabase, preparePrisma, standInDatabase } from "./database.js";
import { clerkSettings } from "./clerk.js";
import { appwriteValue } from "./appwrite.js";
import { codeFiles, databasePiece, databaseValue, isDatabaseSetting, newSalt, OWN_URL, readSettings, standInValue } from "./settings.js";

export interface StandInNote {
  /** The settings the app runs without the real values of. */
  settings: string[];
  /** Its database is Inspa's own, on this computer. */
  database: Engine | null;
  /** The app needs a database Inspa has no stand-in for. */
  noDatabase?: Engine;
  /** The app has no Firebase project of its own: its page never asks for one. */
  firebase?: boolean;
}
export interface StandIns {
  env: Record<string, string>;
  note: StandInNote;
}

/** `<project>/.inspa/stand-in`, one for the project and all its designs. */
export const standInDirOf = (root: string): string => path.join(designHome(root)?.project ?? root, SCRATCH_DIR, "stand-in");

/** What was stood in for when the app was last started, or null. */
export function standInNote(root: string): StandInNote | null {
  try {
    return JSON.parse(readFileSync(path.join(standInDirOf(root), "note.json"), "utf8")) as StandInNote;
  } catch {
    return null;
  }
}

/** The app's folder, then the packages of its workspace it uses, then the workspace's top. */
export function appFolders(root: string): string[] {
  try {
    const ws = findWorkspace(root, nodeWorkspaceFs);
    if (ws.single || path.resolve(ws.root) === path.resolve(root)) return [root];
    const depsOf = (dir: string): string[] => {
      try {
        const p = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
        return Object.keys({ ...p.dependencies, ...p.devDependencies });
      } catch {
        return [];
      }
    };
    const used: string[] = [];
    const todo = [root];
    for (let dir = todo.shift(); dir !== undefined; dir = todo.shift())
      for (const name of depsOf(dir)) {
        const pkg = ws.packages.find((p) => p.name === name);
        if (pkg && !used.includes(pkg.dir) && path.resolve(pkg.dir) !== path.resolve(root)) {
          used.push(pkg.dir);
          todo.push(pkg.dir);
        }
      }
    return [root, ...used, ws.root];
  } catch {
    return [root];
  }
}

/** The port the app's own script or framework gives it. */
function usualPort(root: string): number {
  const read = (f: string) => {
    try {
      return readFileSync(path.join(root, f), "utf8");
    } catch {
      return "";
    }
  };
  const dev = /"dev"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(read("package.json"))?.[1] ?? "";
  const said =
    /(?:--port[= ]|-p |PORT=)(\d+)/.exec(dev)?.[1] ?? /\bport\s*:\s*(\d+)/.exec(["vite.config.ts", "vite.config.js", "vite.config.mts"].map(read).join())?.[1];
  return said ? Number(said) : /\bvite\b/.test(dev) ? 5173 : 3000;
}

function saltOf(dir: string): string {
  const file = path.join(dir, "salt");
  try {
    return readFileSync(file, "utf8");
  } catch {
    const salt = newSalt();
    writeFileSync(file, salt, { mode: 0o600 });
    return salt;
  }
}

/**
 * The environment that stands in for what the app in `root` lacks. Never throws: an app that can't be helped starts as
 * it would have.
 */
export async function standIns(
  root: string,
  opts: { port?: number | string | undefined; say?: (text: string) => void; env?: NodeJS.ProcessEnv } = {},
): Promise<StandIns> {
  const nothing: StandIns = { env: {}, note: { settings: [], database: null } };
  if (process.env.INSPA_NO_STAND_INS) return nothing;
  try {
    return (await make(root, opts)) ?? nothing;
  } catch {
    return nothing;
  }
}

/** What the person has not said themselves. */
const unset = (made: Record<string, string>, said: NodeJS.ProcessEnv) => Object.fromEntries(Object.entries(made).filter(([n]) => !said[n]));

/** Not another database's: an app may name several. */
const isOf = (name: string, engine: Engine): boolean => {
  const said = /MONGO|MYSQL|MARIA|POSTGRES|(?:^|_)PG|SQLITE/.exec(name)?.[0];
  return (
    !said ||
    { mongodb: /MONGO/, mysql: /MYSQL|MARIA/, postgres: /POSTGRES|PG/, sqlite: /SQLITE/, firebase: /FIREBASE/, appwrite: /APPWRITE/ }[engine].test(said)
  );
};

/** What only a page's Firebase has, not its server's. */
const WEB_CONFIG = /^(?:apiKey|appId|authDomain|messagingSenderId)$/;

async function make(
  root: string,
  { port, say = () => {}, env = process.env }: { port?: number | string | undefined; say?: (text: string) => void; env?: NodeJS.ProcessEnv },
): Promise<StandIns | null> {
  const folders = appFolders(root);
  // The workspace's top holds env files; its code is the other apps'.
  const settings = readSettings(folders.length > 1 ? folders.slice(0, -1) : folders, env, folders.length > 1 ? [folders.at(-1)!] : []);
  const project = findDatabase(folders);
  const absent = !!project && (await databaseHere(settings, project.engine, folders, env)) === "absent";
  const appUrl = `http://localhost:${port ?? 3000}`;
  // Its own address as it was written down, on the port the app has when nobody picks one: it is on another one here.
  const usual = usualPort(root);
  const moved = Object.fromEntries(
    Object.entries({ ...settings.example, ...settings.real }).flatMap(([n, v]) => {
      const at = OWN_URL.test(n) && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::(\d+))?(\/.*)?$/.exec(v);
      return at && (at[1] === String(usual) || !settings.real[n]) && !env[n] ? [[n, `${appUrl}${(at[2] ?? "").replace(/^\/$/, "")}`]] : [];
    }),
  );
  if (!settings.needed.length && !absent) return Object.keys(moved).length ? { env: moved, note: { settings: [], database: null } } : null;

  const home = designHome(root)?.project ?? root;
  const dir = standInDirOf(root);
  await ensureScratchDir(home);
  mkdirSync(dir, { recursive: true });
  const salt = saltOf(dir);
  const isAppwrite = project?.engine === "appwrite";
  const databaseKeys =
    !absent || project.engine === "firebase"
      ? []
      : isAppwrite
        ? Object.keys(settings.appwrite)
        : [...new Set([...settings.needed, ...settings.seen, ...Object.keys(settings.real), ...Object.keys(settings.example)])].filter(
            (n) => (isDatabaseSetting(n) || databasePiece(n)) && isOf(n, project.engine),
          );
  const given = [...new Set([...settings.needed, ...databaseKeys])];
  const values = (databaseUrl: string | null) =>
    Object.fromEntries(
      given.map((n) => [
        n,
        databaseKeys.includes(n)
          ? ((databaseUrl && (isAppwrite ? appwriteValue(n, settings.appwrite[n] ?? null, databaseUrl) : databaseValue(n, databaseUrl))) ??
            settings.real[n] ??
            standInValue(n, { salt, appUrl, databaseUrl }))
          : (settings.example[n] ?? standInValue(n, { salt, appUrl, databaseUrl }, settings.kinds[n])),
      ]),
    );
  let made: Awaited<ReturnType<typeof standInDatabase>> = null;
  if (project) await preparePrisma(project, values(null)).catch(() => undefined);
  // An app that has the address written in its code looks for one at its usual port.
  if (project && absent && (databaseKeys.length || project.engine !== "postgres"))
    made = await standInDatabase(project, dir, { given: new Set(databaseKeys), envFor: values }, say).catch(() => null);
  const out = { ...values(made?.url || null), ...moved };
  if (project && made?.tables) await preparePrisma(project, out, true).catch(() => undefined);
  const publishable = [...given, ...Object.keys(settings.real)].find((n) => /CLERK\w*PUBLISHABLE/.test(n)) ?? "";
  writeFileSync(path.join(dir, "settings.json"), JSON.stringify(out), { mode: 0o600 });
  // Placeholders the app started with before Inspa looked are not worth telling.
  const note: StandInNote = {
    settings: settings.needed.filter((n) => !databaseKeys.includes(n) && !isDatabaseSetting(n) && !(n in settings.example)),
    database: made?.engine ?? null,
    ...(settings.needed.some((n) => WEB_CONFIG.test(settings.firebase[n] ?? "")) ? { firebase: true } : {}),
    ...(project && absent && !made ? { noDatabase: project.engine } : {}),
  };
  writeFileSync(path.join(dir, "note.json"), `${JSON.stringify(note)}\n`);
  return {
    env: {
      ...out,
      ...(given.some((n) => /CLERK\w*SECRET_KEY$/.test(n))
        ? unset(clerkSettings(dir, { ...settings.real, ...out }[publishable] ?? "", codeFiles(folders)), { ...settings.real, ...env })
        : {}),
      // For the preload (@inspa/data's register-sample): where the web's Postgres drivers go, and that keys may be made up.
      ...(made?.engine === "mysql" ? { INSPA_STAND_IN_DATABASE: path.join(dir, "database.json") } : {}),
      ...(made?.engine === "postgres"
        ? { INSPA_STAND_IN_DATABASE: path.join(dir, "database.json"), ...(env.NODE_EXTRA_CA_CERTS ? {} : { NODE_EXTRA_CA_CERTS: certificateFile(dir) }) }
        : {}),
      // Its server has no Firebase either.
      ...(made?.env && settings.needed.some((n) => settings.firebase[n]) ? unset(made.env, env) : {}),
      ...(note.settings.length ? { INSPA_STAND_IN_SETTINGS: "1" } : {}),
    },
    note,
  };
}
