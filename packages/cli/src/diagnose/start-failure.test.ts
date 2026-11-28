/**
 * Tests for diagnoseStartFailure (#1446).
 *
 * ./fixtures/*.txt are real outputs, recorded on 2026-11-14 (macOS, Node 22.23.4, npm) by provoking each
 * failure in a throwaway app outside the repo and capturing stdout + stderr of `npm run <script>` the way
 * spawnDevServer does (FORCE_COLOR=0, both streams in one buffer). Nothing in them is edited except the
 * app's folder, rewritten to /Users/dev/team-app. Versions: vite 7, next 15, prisma 6.19, drizzle-orm with
 * pg, pg, postgres, mysql2, mongodb, mongoose, ioredis, redis, zod 4, @t3-oss/env-core; the old-Node runs
 * used `npx node@18`.
 *
 * Not recorded: Docker's "Cannot connect to the Docker daemon" (Docker is not installed on the recording
 * machine; only `sh: docker: command not found` is real), and the yarn / pnpm / npm engine errors and the
 * Windows wordings. Those are in the "transcribed" block below and say so.
 */
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  diagnoseStartFailure,
  memoryProjectFiles,
  nodeProjectFiles,
  UNKNOWN_TAIL_LINES,
  type StartFailureDiagnosis,
  type StartFailureKind,
} from "./index.js";
import { fakeCredentialUrl, fakeSecret } from "../../test-secrets.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const fixture = (name: string) => readFileSync(join(FIXTURES, `${name}.txt`), "utf8");

const PKG = JSON.stringify({
  name: "team-app",
  scripts: { dev: "vite" },
  dependencies: { express: "^5", pg: "^8", "@prisma/client": "^6" },
  devDependencies: { vite: "^7", prisma: "^6" },
});
const ENV_EXAMPLE =
  `# copy to .env\nDATABASE_URL=${fakeCredentialUrl("postgresql", "app", "app", "localhost:5432/app")}\nNEXTAUTH_SECRET=\nSTRIPE_SECRET_KEY=${fakeSecret("stripe-test", "xxx")}\n`;
const SECRET_URL = fakeCredentialUrl("postgresql", "app", "s3cretpw", "localhost:5432/app");
const ENV = `DATABASE_URL=${SECRET_URL}\nNEXTAUTH_SECRET=hunter2hunter2hunter2\nSTRIPE_SECRET_KEY=${fakeSecret("stripe-live", "51Habcdefgh")}\n`;
const COMPOSE_PG = 'services:\n  db:\n    image: postgres:16\n    ports:\n      - "5432:5432"\n';

/** An installed project with its env file in place. */
const INSTALLED = { "package.json": PKG, "package-lock.json": "{}", "node_modules/.package-lock.json": "{}" };
const WITH_ENV = { ...INSTALLED, ".env.example": ENV_EXAMPLE, ".env": ENV };
/** Cloned, installed, but nobody copied .env.example. */
const NO_ENV = { ...INSTALLED, ".env.example": ENV_EXAMPLE };
/** Cloned, never installed. */
const NOT_INSTALLED = { "package.json": PKG, "package-lock.json": "{}" };

interface Recorded {
  /** ./fixtures/<name>.txt */
  name: string;
  exitCode: number;
  files: Record<string, string>;
  kind: StartFailureKind;
  /** Facts the diagnosis must carry. */
  expect?: Partial<StartFailureDiagnosis>;
  /** Substrings of what + why + fix. */
  says?: string[];
}

const RECORDED: Recorded[] = [
  // database: every client, default ports
  { name: "pg", exitCode: 1, files: WITH_ENV, kind: "database-unreachable", expect: { database: "postgres", port: 5432, host: "127.0.0.1" }, says: ["PostgreSQL", "127.0.0.1:5432"] },
  { name: "pg-url", exitCode: 1, files: WITH_ENV, kind: "database-unreachable", expect: { database: "postgres", port: 5432 }, says: ["`DATABASE_URL`"] },
  { name: "postgresjs", exitCode: 1, files: INSTALLED, kind: "database-unreachable", expect: { database: "postgres", port: 5432 } },
  { name: "mysql", exitCode: 1, files: INSTALLED, kind: "database-unreachable", expect: { database: "mysql", port: 3306 }, says: ["MySQL"] },
  { name: "mongo", exitCode: 1, files: INSTALLED, kind: "database-unreachable", expect: { database: "mongodb", port: 27017 }, says: ["MongoDB"] },
  { name: "mongoose", exitCode: 1, files: INSTALLED, kind: "database-unreachable", expect: { database: "mongodb", port: 27017 } },
  { name: "redis", exitCode: 1, files: INSTALLED, kind: "database-unreachable", expect: { database: "redis", port: 6379 }, says: ["Redis"] },
  { name: "ioredis", exitCode: 1, files: INSTALLED, kind: "database-unreachable", expect: { database: "redis" } },
  { name: "drizzle", exitCode: 1, files: WITH_ENV, kind: "database-unreachable", expect: { database: "postgres", port: 5432 } },
  { name: "prisma-p1001", exitCode: 1, files: WITH_ENV, kind: "database-unreachable", expect: { database: "postgres", port: 5432, host: "localhost" } },
  { name: "prisma-push-p1001", exitCode: 1, files: { ...WITH_ENV, "docker-compose.yml": COMPOSE_PG }, kind: "database-unreachable", expect: { database: "postgres", fixCommand: "docker compose up -d" }, says: ["Docker Desktop", "docker-compose.yml"] },
  // env file
  { name: "env-zod", exitCode: 1, files: NO_ENV, kind: "missing-env", expect: { variables: ["DATABASE_URL", "NEXTAUTH_SECRET", "STRIPE_SECRET_KEY"], fixCommand: "cp .env.example .env" } },
  { name: "env-t3", exitCode: 1, files: NO_ENV, kind: "missing-env", expect: { variables: ["DATABASE_URL", "NEXTAUTH_SECRET", "STRIPE_SECRET_KEY"] }, says: ["`.env.example`"] },
  { name: "env-throw", exitCode: 1, files: NO_ENV, kind: "missing-env", expect: { variables: ["DATABASE_URL"] } },
  { name: "prisma-noenv", exitCode: 1, files: NO_ENV, kind: "missing-env", expect: { variables: ["DATABASE_URL"] } },
  { name: "prisma-push-noenv", exitCode: 1, files: NO_ENV, kind: "missing-env", expect: { variables: ["DATABASE_URL"] } },
  // port
  { name: "port-vite-strict", exitCode: 1, files: WITH_ENV, kind: "port-in-use", expect: { port: 5173 }, says: ["5173"] },
  { name: "port-node-http", exitCode: 1, files: WITH_ENV, kind: "port-in-use", expect: { port: 3987 } },
  { name: "port-next", exitCode: 0, files: WITH_ENV, kind: "port-in-use", expect: { port: 3987 } },
  // dependencies
  { name: "deps-vite-not-found", exitCode: 127, files: NOT_INSTALLED, kind: "dependencies-missing", expect: { packageName: "vite", fixCommand: "npm install" }, says: ["node_modules"] },
  { name: "deps-prisma", exitCode: 127, files: NOT_INSTALLED, kind: "dependencies-missing", expect: { packageName: "prisma" } },
  { name: "deps-esm", exitCode: 1, files: NOT_INSTALLED, kind: "dependencies-missing", expect: { packageName: "express" } },
  { name: "deps-cjs", exitCode: 1, files: { ...NOT_INSTALLED, "pnpm-lock.yaml": "" }, kind: "dependencies-missing", expect: { packageName: "express", fixCommand: "pnpm install" } },
  // node
  { name: "node18-vite", exitCode: 1, files: { ...WITH_ENV, ".nvmrc": "v22\n" }, kind: "wrong-node-version", expect: { nodeVersion: { current: "18.20.8", required: "22" } }, says: ["18.20.8", "20.19+ or 22.12+"] },
  { name: "node18-next", exitCode: 1, files: WITH_ENV, kind: "wrong-node-version", expect: { nodeVersion: { current: "18.17.0", required: "^18.18.0 || ^19.8.0 || >= 20.0.0" } } },
  // docker
  { name: "docker-missing", exitCode: 127, files: { ...WITH_ENV, "docker-compose.yml": COMPOSE_PG }, kind: "docker-not-running", says: ["not installed", "docker-compose.yml"] },
  // not ours to name
  { name: "unknown-api", exitCode: 1, files: WITH_ENV, kind: "unknown" },
  { name: "unknown-config", exitCode: 1, files: WITH_ENV, kind: "unknown" },
];

const ANSI_COLOUR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const run = (name: string, exitCode: number, files: Record<string, string>) =>
  diagnoseStartFailure({ output: fixture(name), exitCode, files: memoryProjectFiles(files) });
const texts = (d: StartFailureDiagnosis) => [d.what, d.why, d.fix, ...d.evidence].join("\n");

describe("diagnoseStartFailure on recorded output", () => {
  it("has a row for every fixture, and at least 15 of them", () => {
    const onDisk = readdirSync(FIXTURES)
      .filter((f) => f.endsWith(".txt"))
      .map((f) => f.slice(0, -4))
      .sort();
    expect(RECORDED.map((r) => r.name).sort()).toEqual(onDisk);
    expect(onDisk.length).toBeGreaterThanOrEqual(15);
  });

  for (const r of RECORDED) {
    it(`${r.name} -> ${r.kind}`, () => {
      const d = run(r.name, r.exitCode, r.files);
      expect(d.kind).toBe(r.kind);
      expect(d).toMatchObject(r.expect ?? {});
      for (const s of r.says ?? []) expect(`${d.what} ${d.why} ${d.fix}`).toContain(s);
      for (const field of [d.what, d.why, d.fix]) expect(field.trim()).not.toBe("");
      if (r.kind !== "unknown") expect(d.evidence.length).toBeGreaterThan(0);
    });
  }

  it("never puts an env value in any text, for any fixture and project", () => {
    const values = [SECRET_URL, "s3cretpw", "hunter2hunter2hunter2", fakeSecret("stripe-live", "51Habcdefgh"), fakeSecret("stripe-test", "xxx"), "app:app@"];
    for (const r of RECORDED) {
      for (const files of [r.files, WITH_ENV, { ...NO_ENV, "docker-compose.yml": COMPOSE_PG }]) {
        const all = texts(run(r.name, r.exitCode, files));
        for (const v of values) expect(all, `${r.name}: ${v}`).not.toContain(v);
      }
    }
  });

  it("is pure: same input, same result, and the input is not changed", () => {
    const input = { output: fixture("pg"), exitCode: 1, files: memoryProjectFiles(WITH_ENV) };
    const before = JSON.stringify(input);
    expect(diagnoseStartFailure(input)).toEqual(diagnoseStartFailure(input));
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe("unknown", () => {
  it("returns the last 20 lines and guesses nothing", () => {
    const d = run("unknown-config", 1, WITH_ENV);
    const all = fixture("unknown-config").trimEnd().split("\n");
    expect(d.evidence).toEqual(all.slice(-UNKNOWN_TAIL_LINES).map((l) => l.replace(ANSI_COLOUR, "")));
    const long = Array.from({ length: 45 }, (_, i) => `line ${i + 1}`).join("\n") + "\n\n";
    const tail = diagnoseStartFailure({ output: long, exitCode: 1, files: memoryProjectFiles(WITH_ENV) }).evidence;
    expect(tail).toHaveLength(UNKNOWN_TAIL_LINES);
    expect([tail[0], tail.at(-1)]).toEqual(["line 26", "line 45"]);
    expect(d.why).toContain("code 1");
    expect(d.fixCommand).toBeNull();
  });

  it("a refused connection to a port that is not a database's stays unknown", () => {
    const d = run("unknown-api", 1, { ...WITH_ENV, "docker-compose.yml": COMPOSE_PG });
    expect(d.kind).toBe("unknown");
    expect(d.evidence.join("\n")).toContain("ECONNREFUSED 127.0.0.1:8080");
  });

  it("redacts env values and URL credentials that the output itself printed", () => {
    const output = `Error: could not connect using ${SECRET_URL}\n  tried ${fakeCredentialUrl("mysql", "root", "pw", "db.internal/x")} too\n`;
    const d = diagnoseStartFailure({ output, exitCode: 1, files: memoryProjectFiles(WITH_ENV) });
    expect(d.kind).toBe("unknown");
    expect(d.evidence[0]).toBe("Error: could not connect using <DATABASE_URL>");
    expect(d.evidence[1]).toContain("mysql://***:***@db.internal/x");
  });

  it("handles empty output, a null exit code and files that throw", () => {
    const throwing = {
      readFile: () => {
        throw new Error("EACCES");
      },
      exists: () => {
        throw new Error("EACCES");
      },
    };
    const d = diagnoseStartFailure({ output: "", exitCode: null, files: throwing });
    expect(d).toMatchObject({ kind: "unknown", evidence: [] });
    expect(d.why).toContain("without printing anything");
  });

  it("does not call a relative import that is missing a dependency problem", () => {
    const output = "Error: Cannot find module './routes/users'\nRequire stack:\n- /Users/dev/team-app/server.js\n";
    expect(diagnoseStartFailure({ output, exitCode: 1, files: memoryProjectFiles(WITH_ENV) }).kind).toBe("unknown");
  });

  it("does not call a missing system command a dependency problem when packages are installed", () => {
    const output = "\n> dev\n> python manage.py runserver\n\nsh: python: command not found\n";
    expect(diagnoseStartFailure({ output, exitCode: 127, files: memoryProjectFiles(WITH_ENV) }).kind).toBe("unknown");
  });

  it("ignores Vite's and Next's 'port is in use, trying another one'", () => {
    const output = "Port 5173 is in use, trying another one...\nTypeError: boom\n";
    expect(diagnoseStartFailure({ output, exitCode: 1, files: memoryProjectFiles(WITH_ENV) }).kind).toBe("unknown");
  });
});

describe("project files change the answer", () => {
  it("missing-env: names only the variables .env does not set", () => {
    const files = { ...INSTALLED, ".env.example": ENV_EXAMPLE, ".env": `DATABASE_URL=${SECRET_URL}\n` };
    const d = run("env-t3", 1, files);
    expect(d.kind).toBe("missing-env");
    expect(d.variables).toEqual(["NEXTAUTH_SECRET", "STRIPE_SECRET_KEY"]);
    expect(d.what).toContain("`.env` is missing");
    expect(d.fixCommand).toBeNull();
  });

  it("missing-env without an example file still names the variable the output names", () => {
    const d = run("prisma-push-noenv", 1, INSTALLED);
    expect(d).toMatchObject({ kind: "missing-env", variables: ["DATABASE_URL"], fixCommand: null });
    expect(d.fix).toContain("Create a file named `.env`");
  });

  it("a bare ZodError is not called an env problem when the project has no example file", () => {
    expect(run("env-zod", 1, INSTALLED).kind).toBe("unknown");
  });

  it("database: a custom port is recognised from the env file's database URL", () => {
    const output = fixture("pg-url").replaceAll("5432", "54322");
    const files = { ...INSTALLED, ".env": `DIRECT_URL=${fakeCredentialUrl("postgresql", "postgres", "postgrespw", "127.0.0.1:54322/postgres")}\n` };
    const d = diagnoseStartFailure({ output, exitCode: 1, files: memoryProjectFiles(files) });
    expect(d).toMatchObject({ kind: "database-unreachable", database: "postgres", port: 54322 });
    expect(d.fix).toContain("`DIRECT_URL`");
    expect(diagnoseStartFailure({ output, exitCode: 1, files: memoryProjectFiles(INSTALLED) }).kind).toBe("unknown");
  });

  it("database: a remote host gets a network fix, not 'start the database'", () => {
    const output = fixture("prisma-push-p1001").replaceAll("localhost:5432", "db.acme.internal:5432");
    const d = diagnoseStartFailure({
      output,
      exitCode: 1,
      files: memoryProjectFiles({ ...WITH_ENV, "docker-compose.yml": COMPOSE_PG }),
    });
    expect(d).toMatchObject({ kind: "database-unreachable", host: "db.acme.internal", fixCommand: null });
    expect(d.fix).toContain("VPN");
  });

  it("database: a compose file that runs another service does not promise docker compose fixes it", () => {
    const files = { ...INSTALLED, "compose.yaml": "services:\n  mail:\n    image: axllent/mailpit\n" };
    const d = run("mysql", 1, files);
    expect(d.fixCommand).toBeNull();
    expect(d.fix).toContain("ask a developer");
  });

  it("dependencies: with node_modules present, says the install is out of date", () => {
    const d = run("deps-esm", 1, { ...INSTALLED, "yarn.lock": "" });
    expect(d).toMatchObject({ kind: "dependencies-missing", packageName: "express", fixCommand: "yarn install" });
    expect(d.what).toContain("`express` is not installed");
  });

  it("dependencies: packageManager in package.json wins over the lockfile", () => {
    const pkg = JSON.stringify({ ...JSON.parse(PKG), packageManager: "bun@1.2.0" });
    expect(run("deps-vite-not-found", 127, { "package.json": pkg, "package-lock.json": "{}" }).fixCommand).toBe("bun install");
  });

  it("node: package.json engines is the wanted version when there is no .nvmrc", () => {
    const pkg = JSON.stringify({ ...JSON.parse(PKG), engines: { node: ">=22.12" } });
    expect(run("node18-vite", 1, { ...INSTALLED, "package.json": pkg }).nodeVersion).toEqual({
      current: "18.20.8",
      required: ">=22.12",
    });
  });

  it("nodeProjectFiles reads a real folder, relative to it", () => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-diagnose-"));
    try {
      writeFileSync(join(dir, ".env.example"), ENV_EXAMPLE);
      writeFileSync(join(dir, "package.json"), PKG);
      mkdirSync(join(dir, "node_modules"));
      const files = nodeProjectFiles(dir);
      expect(files.exists("node_modules")).toBe(true);
      expect(files.readFile(".env")).toBeNull();
      const d = diagnoseStartFailure({ output: fixture("env-throw"), exitCode: 1, files });
      expect(d).toMatchObject({ kind: "missing-env", fixCommand: "cp .env.example .env" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Wordings we could not record on the Mac the fixtures come from. They are transcribed from the tools'
// own messages, not captured; replace them with recordings when someone has the setup.
describe("transcribed (not recorded) output", () => {
  const diag = (output: string, files: Record<string, string> = WITH_ENV) =>
    diagnoseStartFailure({ output, exitCode: 1, files: memoryProjectFiles(files) });

  it("Docker daemon not running, with a compose file", () => {
    const output =
      "\n> dev\n> docker compose up -d && vite\n\nCannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n";
    const d = diag(output, { ...WITH_ENV, "docker-compose.yml": COMPOSE_PG });
    expect(d).toMatchObject({ kind: "docker-not-running", what: "Docker is not running.", fixCommand: "docker compose up -d" });
    expect(d.fix).toContain("Open Docker Desktop");
  });

  it("Docker daemon not running, without a compose file", () => {
    const d = diag("docker: Cannot connect to the Docker daemon at unix:///Users/dev/.docker/run/docker.sock. Is the docker daemon running?\n");
    expect(d).toMatchObject({ kind: "docker-not-running", fixCommand: null });
  });

  it("Docker on Windows", () => {
    const d = diag(
      'error during connect: Get "http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.47/containers/json": open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.\n',
    );
    expect(d.kind).toBe("docker-not-running");
  });

  it("Windows: command not recognized, packages not installed", () => {
    const d = diag("'vite' is not recognized as an internal or external command,\noperable program or batch file.\n", NOT_INSTALLED);
    expect(d).toMatchObject({ kind: "dependencies-missing", packageName: "vite" });
  });

  it("yarn engine error", () => {
    const d = diag('error team-app@1.0.0: The engine "node" is incompatible with this module. Expected version ">=20". Got "18.19.0"\n');
    expect(d).toMatchObject({ kind: "wrong-node-version", nodeVersion: { current: "18.19.0", required: ">=20" } });
  });

  it("npm EBADENGINE error", () => {
    const output =
      "npm error code EBADENGINE\nnpm error engine Unsupported engine\nnpm error notsup Required: {\"node\":\">=20\"}\nnpm error notsup Actual:   {\"npm\":\"10.2.4\",\"node\":\"v18.19.0\"}\n";
    expect(diag(output)).toMatchObject({
      kind: "wrong-node-version",
      nodeVersion: { current: "18.19.0", required: ">=20" },
    });
  });
});

// #1447 (QA): a cause is only stated when it rests on the error that ended the command.
describe("the error that ended it decides", () => {
  const diagnose = (output: string, files: Record<string, string> = INSTALLED) => diagnoseStartFailure({ output, exitCode: 1, files: memoryProjectFiles(files), env: {} });

  it("a warning about an env variable before the real error is not the cause", () => {
    const d = diagnose("warn: environment variable SENTRY_DSN is not set, error reporting disabled\nTypeError: Cannot read properties of undefined (reading 'map')\n");
    expect(d.kind).toBe("unknown");
    expect(d.evidence).toContain("TypeError: Cannot read properties of undefined (reading 'map')");
    expect(d.lastError).toEqual(["TypeError: Cannot read properties of undefined (reading 'map')"]);
  });

  it("a note about Docker before the real error is not the cause", () => {
    const d = diagnose(
      "info: skipping optional container healthcheck: Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\nError: license key expired\n",
    );
    expect(d.kind).toBe("unknown");
    expect(d.lastError).toEqual(["Error: license key expired"]);
  });

  it("a warning on its own, with no error after it, is still not stated as the cause", () => {
    expect(diagnose("warn: environment variable SENTRY_DSN is not set\n").kind).toBe("unknown");
  });

  it("an error-level line about one cause, followed by a different error, is not the cause either", () => {
    const d = diagnose("Error: Missing required environment variable: ANALYTICS_KEY\n    at optional (file:///app/env.mjs:4:17)\nrecovered, continuing\nReferenceError: window is not defined\n    at render (file:///app/ssr.mjs:9:3)\n");
    expect(d.kind).toBe("unknown");
    expect(d.lastError[0]).toBe("ReferenceError: window is not defined");
  });

  it("the next candidate is taken when it is the terminal one", () => {
    const d = diagnose("info: skipping healthcheck: Cannot connect to the Docker daemon. Is the docker daemon running?\nError: listen EADDRINUSE: address already in use :::3987\n    at Server.setupListenHandle [as _listen2] (node:net:1908:16)\n");
    expect(d).toMatchObject({ kind: "port-in-use", port: 3987 });
  });

  it("the same cause said twice is one cause (the list, then the error that throws it)", () => {
    const d = run("env-t3", 1, NO_ENV);
    expect(d.kind).toBe("missing-env");
    expect(d.lastError.length).toBeGreaterThan(0);
  });

  it("a known end of a cause does not hide it (ioredis gives up after refused connections)", () => {
    const d = run("ioredis", 1, WITH_ENV);
    expect(d.kind).toBe("database-unreachable");
    expect(d.lastError[0]).toContain("MaxRetriesPerRequestError");
  });

  it("the tool's own statement about Node.js is kept, and the crash after it is the last error", () => {
    const d = run("node18-vite", 1, WITH_ENV);
    expect(d.kind).toBe("wrong-node-version");
    expect(d.lastError[0]).toBe("TypeError: crypto.hash is not a function");
  });

  it("the last error leaves out stack frames and the package manager's trailer", () => {
    const d = diagnose("> app@1.0.0 dev\n> node server.mjs\n\nstarting\nTypeError: boom\n    at main (file:///app/server.mjs:3:9)\n  code: 'E_BOOM'\n\nNode.js v22.12.0\nnpm error Lifecycle script `dev` failed with error:\nnpm error code 1\n");
    expect(d.lastError).toEqual(["TypeError: boom", "  code: 'E_BOOM'"]);
  });

  it("with no line that reads as an error, the last error is the last lines printed", () => {
    expect(diagnose("> dev\n> vite\n\nsh: vite: command not found\n", NOT_INSTALLED).lastError).toEqual(["sh: vite: command not found"]);
  });
});
