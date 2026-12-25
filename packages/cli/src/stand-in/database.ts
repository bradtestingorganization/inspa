/**
 * A stand-in database for an app whose own is not here: no address for it, or one on this computer where nothing answers.
 *
 * Postgres is a real one, made to run inside Node (PGlite), fetched once into Inspa's own tools folder. SQLite needs only
 * a file. Its tables are made by the project's own tool (Prisma, Drizzle) or from its SQL migrations, so whatever the app
 * asks works; the rows come from sample data (`fill.ts`). Everything is kept in `<project>/.inspa/stand-in/`.
 *
 * It never touches a database of the person's: the tools only run with every database setting pointing here, and not at
 * all while the person has given one that is somewhere else.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";
import path from "node:path";
import { ensurePackageManager, spawnLines, toolsDir } from "../launcher/package-manager.js";
import { recordGroup } from "../launcher/owned.js";
import { DATABASE_HELPER } from "./database-helper.js";
import { selfSigned } from "./self-signed.js";
import { codeFiles, isDatabaseSetting, type AppSettings } from "./settings.js";

export type Engine = "postgres" | "sqlite" | "mysql" | "mongodb";
export interface ProjectDatabase {
  engine: Engine;
  /** Who makes the tables: a tool run in `dir`, or SQL files. */
  maker: { tool: "prisma" | "drizzle"; dir: string; file: string } | null;
  /** Folders of `.sql` migrations, for when there is no tool or it fails. */
  migrations: string[];
  /** Where its code is. */
  dirs: readonly string[];
}

const PACKAGES = ["@electric-sql/pglite@0.6.4", "@electric-sql/pglite-socket@0.3.5", "@electric-sql/pglite-pgvector@0.2.0"];
const read = (file: string): string => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
const names = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};
const engineOf = (word: string): Engine | null =>
  /postgres|neon|cockroach|pglite|vercel/i.test(word)
    ? "postgres"
    : /sqlite|libsql|turso|d1/i.test(word)
      ? "sqlite"
      : /mysql|maria|planetscale|singlestore/i.test(word)
        ? "mysql"
        : /mongo/i.test(word)
          ? "mongodb"
          : null;

/** The database this app is written for, from its Prisma schema, Drizzle config or packages. */
export function findDatabase(dirs: readonly string[]): ProjectDatabase | null {
  const migrations = dirs
    .flatMap((d) => ["supabase/migrations", "migrations", "db/migrations", "drizzle", "src/db/migrations", "sql"].map((m) => path.join(d, m)))
    .filter((d) => names(d).some((f) => f.endsWith(".sql")));
  for (const dir of dirs) {
    const pkg = read(path.join(dir, "package.json"));
    const set = /"schema"\s*:\s*"([^"]+\.prisma|[^"]*prisma[^"]*)"/.exec(pkg)?.[1];
    const file = [set, "prisma/schema.prisma", "schema.prisma", "prisma/schema", "src/prisma/schema.prisma", "db/schema.prisma"].find(
      (f) => f && existsSync(path.join(dir, f)),
    );
    if (file) {
      const at = path.join(dir, file);
      const text = statSync(at).isDirectory()
        ? names(at)
            .map((f) => read(path.join(at, f)))
            .join("\n")
        : read(at);
      const engine = engineOf(/datasource\s+\w+\s*\{[^}]*?provider\s*=\s*"([^"]+)"/.exec(text)?.[1] ?? "");
      if (engine) return { engine, maker: { tool: "prisma", dir, file }, migrations, dirs };
    }
    const config = names(dir).find((f) => /^drizzle\.config\.[cm]?[jt]s$/.test(f));
    if (config) {
      const text = read(path.join(dir, config));
      const engine = engineOf(/(?:dialect|driver)\s*:\s*["'`]([\w-]+)/.exec(text)?.[1] ?? "");
      const out = /\bout\s*:\s*["'`]([^"'`]+)/.exec(text)?.[1];
      if (engine) return { engine, maker: { tool: "drizzle", dir, file: config }, migrations: [...(out ? [path.join(dir, out)] : []), ...migrations], dirs };
    }
  }
  for (const dir of dirs) {
    let deps: string[] = [];
    try {
      const p = JSON.parse(read(path.join(dir, "package.json"))) as Record<string, Record<string, string> | undefined>;
      deps = Object.keys(p.dependencies ?? {});
    } catch {
      /* no package here */
    }
    const engine = deps.some((d) => /^(?:pg|postgres|@neondatabase\/serverless|@vercel\/postgres|slonik)$/.test(d))
      ? "postgres"
      : deps.some((d) => /^(?:mysql2?|@planetscale\/database)$/.test(d))
        ? "mysql"
        : deps.some((d) => /^(?:mongoose|mongodb)$/.test(d))
          ? "mongodb"
          : deps.some((d) => /^(?:better-sqlite3|@libsql\/client|sqlite3)$/.test(d))
            ? "sqlite"
            : null;
    if (engine) return { engine, maker: null, migrations, dirs };
  }
  return null;
}

const LOCAL = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[?::1\]?|db|postgres|mysql|mongo|database|host\.docker\.internal)$/i;
const answers = (port: number): Promise<boolean> =>
  new Promise((ok) => {
    const s = connect({ port, host: "127.0.0.1", timeout: 800 });
    const end = (yes: boolean) => (s.destroy(), ok(yes));
    s.once("connect", () => end(true))
      .once("error", () => end(false))
      .once("timeout", () => end(false));
  });

/**
 * Whether the person's own database is there: `own` (one somewhere else, or one that answers here: hands off), or
 * `absent` (no address at all, or one on this computer that nobody answers).
 */
export async function databaseHere(
  settings: AppSettings,
  engine: Engine,
  dirs: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<"own" | "absent"> {
  const urls = [...new Set([...Object.keys(settings.real), ...Object.keys(env)])].filter(isDatabaseSetting).map((k) => env[k] || settings.real[k] || "");
  if (engine === "sqlite") {
    const file = (u: string) => u.replace(/^file:(?:\/\/)?/, "").replace(/\?.*$/, "");
    const there = (u: string) =>
      dirs.flatMap((d) => [d, path.join(d, "prisma")]).some((d) => (statSync(path.resolve(d, file(u)), { throwIfNoEntry: false })?.size ?? 0) > 0);
    return urls.some((u) => u && (/^(?:libsql|https?|wss?):/.test(u) ? !settings.example[u] : there(u))) ? "own" : "absent";
  }
  for (const u of urls.filter(Boolean)) {
    let at: URL;
    try {
      at = new URL(u);
    } catch {
      continue; // a placeholder that is no address
    }
    if (
      !/^(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|https?|libsql):$/.test(at.protocol) ||
      /^(?:host|hostname|example\.com|your.*|user.*)$/i.test(at.hostname)
    )
      continue;
    if (settings.example[Object.keys(settings.real).find((k) => settings.real[k] === u) ?? ""] === u && !LOCAL.test(at.hostname)) continue;
    if (!LOCAL.test(at.hostname)) return "own";
    if (await answers(Number(at.port) || { postgres: 5432, mysql: 3306, mongodb: 27017 }[engine])) return "own";
  }
  return "absent";
}

interface Running {
  pid: number;
  port: number;
  http: number;
  key: string;
}
/** The helper lets anyone in; a client still wants a name and a word to send. */
const OWNER = "postgres";
const stateFile = (dir: string) => path.join(dir, "database.json");
function running(dir: string): Running | null {
  try {
    const s = JSON.parse(readFileSync(stateFile(dir), "utf8")) as Running;
    process.kill(s.pid, 0);
    return s;
  } catch {
    return null;
  }
}

/** Ask the stand-in Postgres something, from any of Inspa's processes. Null when it isn't running. */
export async function askDatabase(dir: string, sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; error?: string } | null> {
  const s = running(dir);
  if (!s) return null;
  try {
    const r = await fetch(`http://127.0.0.1:${s.http}/`, {
      method: "POST",
      headers: { "x-stand-in": s.key },
      body: JSON.stringify({ sql, ...(params ? { params } : {}) }),
      signal: AbortSignal.timeout(30_000),
    });
    const got = (await r.json()) as { rows?: Array<Record<string, unknown>>; error?: string };
    return { rows: got.rows ?? [], ...(got.error ? { error: got.error } : {}) };
  } catch {
    return null;
  }
}

/** The folder PGlite is in, fetched the first time. Null when it can't be. */
async function databaseProgram(say: (text: string) => void): Promise<string | null> {
  const dir = path.join(toolsDir(), "stand-in-database", createHash("sha256").update(PACKAGES.join()).digest("hex").slice(0, 8));
  if (existsSync(path.join(dir, "done"))) return dir;
  say("Getting a small database, once");
  const npm = await ensurePackageManager("npm");
  if (!npm.ok) return null;
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "package.json"), '{"private":true}\n');
  const done = await spawnLines(npm.bin, ["install", "--prefix", dir, "--no-audit", "--no-fund", "--ignore-scripts", ...PACKAGES], {
    cwd: dir,
    env: { ...process.env, ...npm.env },
    timeoutMs: 180_000,
  }).done;
  if (done.code !== 0) return null;
  writeFileSync(path.join(dir, "done"), "");
  return dir;
}

/** The stand-in's own certificate, for the app to trust (NODE_EXTRA_CA_CERTS). */
export const certificateFile = (dir: string): string => path.join(dir, "database.crt");
function certificate(dir: string): { key: string; cert: string } {
  const file = path.join(dir, "database.key");
  const had = { key: read(file), cert: read(certificateFile(dir)) };
  if (had.key && had.cert) return had;
  const made = selfSigned();
  writeFileSync(file, made.key, { mode: 0o600 });
  writeFileSync(certificateFile(dir), made.cert);
  return made;
}

const helpers = new Map<string, { child: ChildProcess; ready: Promise<Running | null> }>();
/** The stand-in Postgres of the project, started when it isn't running. It ends with this process. */
async function startPostgres(dir: string, say: (text: string) => void): Promise<Running | null> {
  const now = running(dir);
  if (now) return now;
  const mine = helpers.get(dir);
  if (mine && mine.child.exitCode === null) return mine.ready;
  const tools = await databaseProgram(say);
  if (!tools) return null;
  const after = Date.now();
  const child = spawn(process.execPath, ["--input-type=module", "-e", DATABASE_HELPER], {
    cwd: dir,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
    env: {
      ...process.env,
      NODE_OPTIONS: "",
      INSPA_STAND_IN: JSON.stringify({
        tools,
        data: path.join(dir, "postgres"),
        state: stateFile(dir),
        key: randomBytes(16).toString("hex"),
        tls: certificate(dir),
      }),
    },
  });
  recordGroup(child, after, "stand-in database");
  child.stdin?.on("error", () => undefined);
  const ready = new Promise<Running | null>((ok) => {
    const late = setTimeout(() => ok(null), 30_000);
    const end = (r: Running | null) => (clearTimeout(late), ok(r));
    child.stdout!.on("data", (b: Buffer) => /ready/.test(b.toString()) && end(running(dir)));
    child.once("error", () => end(null));
    child.once("exit", () => end(null));
  });
  helpers.set(dir, { child, ready });
  // It must not keep this process alive; it ends when the pipe to it closes.
  child.unref();
  (child.stdin as unknown as { unref?: () => void }).unref?.();
  (child.stdout as unknown as { unref?: () => void }).unref?.();
  return ready;
}

/** The project's own copy of a tool (`prisma`), as a file Node can run. */
function toolOf(dir: string, name: string): string | null {
  try {
    const at = createRequire(path.join(dir, "package.json")).resolve(`${name}/package.json`);
    const bin = (JSON.parse(readFileSync(at, "utf8")) as { bin?: string | Record<string, string> }).bin;
    const file = typeof bin === "string" ? bin : bin?.[name];
    return file ? path.join(path.dirname(at), file) : null;
  } catch {
    // A package that doesn't export its package.json.
    for (let d = dir; ; d = path.dirname(d)) {
      const file = path.join(d, "node_modules", name, "bin.cjs");
      if (existsSync(file)) return file;
      if (path.dirname(d) === d) return null;
    }
  }
}

const schemaStamp = (db: ProjectDatabase): string => {
  const h = createHash("sha256");
  const add = (at: string, depth = 0): void => {
    const st = statSync(at, { throwIfNoEntry: false });
    if (!st) return;
    if (!st.isDirectory()) return void h.update(`${at}${st.mtimeMs}`);
    if (depth < 5)
      for (const f of names(at))
        if (f !== "node_modules" && !f.startsWith(".") && (depth > 0 || /schema|db|database|prisma|drizzle|src|lib|server|migrations/i.test(f)))
          add(path.join(at, f), depth + 1);
  };
  if (db.maker?.tool === "prisma") add(path.join(db.maker.dir, db.maker.file), 1);
  else if (db.maker) add(db.maker.dir);
  for (const m of db.migrations) add(m, 1);
  return h.digest("hex");
};

/**
 * Whether the project's own tool would go to the stand-in and nowhere else: every database setting its config names is one
 * Inspa gives (`given`), and there is no address written in it.
 */
export function toolGoesHere(maker: NonNullable<ProjectDatabase["maker"]>, given: ReadonlySet<string>): boolean {
  const at = path.join(maker.dir, maker.file);
  let text: string;
  if (maker.tool === "prisma") {
    const schema = statSync(at).isDirectory()
      ? names(at)
          .map((f) => read(path.join(at, f)))
          .join("\n")
      : read(at);
    text = /datasource\s+\w+\s*\{[^}]*\}/.exec(schema)?.[0] ?? "";
    if (!/\burl\s*=/.test(text))
      text += names(maker.dir)
        .filter((f) => /^prisma\.config\./.test(f))
        .map((f) => read(path.join(maker.dir, f)))
        .join("\n");
  } else text = read(at);
  if (/["'`][a-z+]+:\/\/[^"'`$]/i.test(text)) return false;
  const used = [...text.matchAll(/env(?:\.([A-Z][A-Z0-9_]+)|\(\s*["'`]([A-Z][A-Z0-9_]+)|\[\s*["'`]([A-Z][A-Z0-9_]+))/g)].map((m) => (m[1] ?? m[2] ?? m[3])!);
  const about = used.filter((n) => /DB|DATABASE|PG|POSTGRES|SQL|NEON|DIRECT|URL|HOST|TURSO/.test(n));
  return about.length > 0 && about.every((n) => given.has(n));
}

export interface StandInDatabase {
  engine: "postgres" | "sqlite";
  url: string;
  /** Its tables are there. */
  tables: boolean;
}

/** Start the stand-in database and make its tables. `settings` are those the project's own tool runs with. */
export async function standInDatabase(
  db: ProjectDatabase,
  dir: string,
  settings: { given: ReadonlySet<string>; envFor: (url: string) => NodeJS.ProcessEnv },
  say: (text: string) => void = () => {},
): Promise<StandInDatabase | null> {
  mkdirSync(dir, { recursive: true });
  let url: string;
  if (db.engine === "sqlite") url = `file:${path.join(dir, "app.db").split(path.sep).join("/")}`;
  else if (db.engine === "postgres") {
    const pg = await startPostgres(dir, say);
    if (!pg) return null;
    // `localhost` by name: @vercel/postgres refuses any other address of a plain database.
    url = `postgresql://${OWNER}:${OWNER}@localhost:${pg.port}/postgres?sslmode=disable${db.maker?.tool === "prisma" ? "&pgbouncer=true&connection_limit=5" : ""}`;
  } else return null;

  const stampFile = path.join(dir, "tables");
  const stamp = schemaStamp(db);
  const engine = db.engine;
  if (read(stampFile) === stamp && (engine === "postgres" || existsSync(path.join(dir, "app.db")))) return { engine, url, tables: true };
  say("Making the app's tables");
  const env = { ...process.env, ...settings.envFor(url), CI: "1", NO_COLOR: "1", PRISMA_HIDE_UPDATE_MESSAGE: "1", CHECKPOINT_DISABLE: "1", NODE_OPTIONS: "" };
  const log: string[] = [];
  const run = async (cwd: string, args: string[]): Promise<boolean> => {
    const exit = await spawnLines(process.execPath, args, { cwd, env, timeoutMs: 90_000, onLine: (l) => log.push(l) }).done;
    return exit.code === 0;
  };
  let tables = false;
  if (engine === "postgres") {
    for (const x of ["uuid_ossp", "pgcrypto", "citext", "pg_trgm", "vector"])
      await askDatabase(dir, `create extension if not exists "${x === "uuid_ossp" ? "uuid-ossp" : x}"`);
  }
  if (db.maker && toolGoesHere(db.maker, settings.given)) {
    const bin = toolOf(db.maker.dir, db.maker.tool === "prisma" ? "prisma" : "drizzle-kit");
    if (bin) {
      const args =
        db.maker.tool === "prisma" ? [bin, "db", "push", "--accept-data-loss", "--schema", db.maker.file] : [bin, "push", "--force", "--config", db.maker.file];
      tables = await run(db.maker.dir, args);
      // A schema that no longer fits the rows already there: they are only made up.
      if (!tables && engine === "postgres" && read(stampFile)) {
        await emptyDatabase(dir);
        tables = await run(db.maker.dir, args);
      }
    }
  }
  if (engine === "postgres" && (!tables || !(await hasTables(dir)))) {
    if (db.migrations.length && !(await hasTables(dir))) tables = await runMigrations(dir, db.migrations[0]!, log);
    else tables = await hasTables(dir);
    if (!tables) tables = await tablesInCode(dir, db.dirs);
  }
  writeFileSync(path.join(dir, "tables.log"), log.slice(-400).join("\n"));
  if (tables) writeFileSync(stampFile, stamp);
  else rmSync(stampFile, { force: true });
  return { engine, url, tables };
}

const emptyDatabase = (dir: string) => askDatabase(dir, "drop schema if exists drizzle cascade; drop schema public cascade; create schema public;");
const hasTables = async (dir: string): Promise<boolean> =>
  Number(
    (
      await askDatabase(
        dir,
        "select count(*)::int as n from information_schema.tables where table_schema not in ('pg_catalog','information_schema') and table_type = 'BASE TABLE'",
      )
    )?.rows[0]?.n ?? 0,
  ) > 0;

/** Tables an app without a tool for them makes itself, in SQL written in its code (a seed page or script). */
async function tablesInCode(dir: string, dirs: readonly string[]): Promise<boolean> {
  const made: string[] = [];
  for (const file of codeFiles([...dirs, ...dirs.map((d) => path.join(d, "scripts"))])) {
    const code = read(file);
    if (!/create\s+table/i.test(code)) continue;
    for (const m of code.matchAll(/(["'`])\s*(create\s+table\b(?:(?!\1)[^\\]|\\.)*)\1/gi)) if (!m[2]!.includes("${")) made.push(...statements(m[2]!));
  }
  // One that links to another may be written before it.
  for (let round = 0, left = [...new Set(made)]; round < 4 && left.length; round++) {
    const failed: string[] = [];
    for (const one of left) if ((await askDatabase(dir, one))?.error) failed.push(one);
    left = failed;
  }
  return hasTables(dir);
}

/** The project's `.sql` files, oldest first, each statement on its own: one that doesn't work here (a role, a policy) is passed over. */
async function runMigrations(dir: string, folder: string, log: string[]): Promise<boolean> {
  // What a Supabase project counts on being there.
  await askDatabase(
    dir,
    `create schema if not exists auth; create table if not exists auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}', created_at timestamptz default now());
     create or replace function auth.uid() returns uuid language sql stable as $$ select id from auth.users order by created_at limit 1 $$;
     create or replace function auth.role() returns text language sql stable as $$ select 'authenticated'::text $$;
     create or replace function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
     do $$ begin create role anon; exception when others then null; end $$; do $$ begin create role authenticated; exception when others then null; end $$; do $$ begin create role service_role; exception when others then null; end $$;`,
  );
  for (const f of names(folder)
    .filter((n) => n.endsWith(".sql") && !/down\.sql$/.test(n))
    .sort()) {
    const sql = read(path.join(folder, f)).replace(/-->\s*statement-breakpoint/g, "");
    const whole = await askDatabase(dir, sql);
    if (!whole?.error) continue;
    log.push(`${f}: ${whole.error}`);
    for (const one of statements(sql)) {
      const r = await askDatabase(dir, one);
      if (r?.error) log.push(`  ${one.slice(0, 80).replace(/\s+/g, " ")}: ${r.error}`);
    }
  }
  return hasTables(dir);
}

/** Split SQL at the semicolons that end a statement: not those in a string, a comment or a `$$` body. */
export function statements(sql: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (const m of sql.matchAll(/'(?:[^']|'')*'|"[^"]*"|--[^\n]*|\/\*[\s\S]*?\*\/|\$(\w*)\$[\s\S]*?\$\1\$|;/g)) {
    if (m[0] !== ";") continue;
    out.push(sql.slice(from, m.index).trim());
    from = m.index + 1;
  }
  out.push(sql.slice(from).trim());
  return out.filter((s) => s.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, "").trim());
}

/** Prisma's client is code its tool writes, often skipped when packages are installed without their scripts. */
export async function preparePrisma(db: ProjectDatabase, env: NodeJS.ProcessEnv, tables = false): Promise<void> {
  if (db.maker?.tool !== "prisma") return;
  const { dir, file } = db.maker;
  const at = path.join(dir, file);
  const text = statSync(at).isDirectory()
    ? names(at)
        .map((f) => read(path.join(at, f)))
        .join("\n")
    : read(at);
  const output =
    /generator\s+\w+\s*\{[^}]*?provider\s*=\s*"prisma-client[^"]*"[^}]*?output\s*=\s*"([^"]+)"/.exec(text)?.[1] ??
    /generator\s+\w+\s*\{[^}]*?output\s*=\s*"([^"]+)"/.exec(text)?.[1];
  let made: boolean;
  if (output) made = names(path.resolve(statSync(at).isDirectory() ? at : path.dirname(at), output)).length > 0;
  else
    try {
      const req = createRequire(path.join(dir, "package.json"));
      const client = createRequire(req.resolve("@prisma/client/package.json")).resolve(".prisma/client/default");
      made = !/did not initialize yet/.test(readFileSync(client, "utf8"));
    } catch {
      made = false;
    }
  // Queries of its own written in `.sql` files: they are checked against the tables, so only once those are there.
  const sql = tables && /typedSql/.test(text) && names(path.join(path.dirname(at), "sql")).some((f) => f.endsWith(".sql"));
  if (made && !sql) return;
  const bin = toolOf(dir, "prisma");
  if (bin)
    await spawnLines(process.execPath, [bin, "generate", ...(sql ? ["--sql"] : []), "--schema", file], {
      cwd: dir,
      env: { ...process.env, ...env, NODE_OPTIONS: "", CI: "1" },
      timeoutMs: 90_000,
    }).done;
}
