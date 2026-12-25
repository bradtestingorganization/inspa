// What Inspa puts in place of what an app needs and this computer doesn't have.
import { X509Certificate } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hashRouted } from "../proxy/hash-routes.js";
import { serverOnly } from "../server-only.js";
import { clerkSettings } from "./clerk.js";
import { findDatabase, statements } from "./database.js";
import { selfSigned } from "./self-signed.js";
import { readSettings, readUses, standInValue } from "./settings.js";
import { fillForm, sessionNames } from "./sign-in.js";

const made: string[] = [];
function app(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "inspa-stand-in-"));
  made.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
}
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("settings an app can't start without", () => {
  it("tells them from those it can do without", () => {
    const { needed, seen, kinds } = readUses(`
      const db = postgres(process.env.DATABASE_URL!);
      const key = process.env.AUTH_SECRET as string;
      if (process.env.SENTRY_DSN) init(process.env.SENTRY_DSN);
      const redis = new Redis({ url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN });
      switch (process.env.PLAID_ENV) { case "sandbox": break; }
    `);
    expect([...needed].sort()).toEqual(["AUTH_SECRET", "DATABASE_URL", "KV_REST_API_TOKEN", "KV_REST_API_URL"]);
    expect(seen.has("SENTRY_DSN")).toBe(true);
    expect(kinds.PLAID_ENV).toBe("=sandbox");
  });

  it("leaves Redis out when the code checks for it first", () => {
    expect([...readUses(`const redis = process.env.KV_URL ? new Redis({ url: process.env.KV_URL }) : null;`).needed]).toEqual([]);
  });

  it("asks for what the code needs and no file gives", () => {
    const dir = app({
      "package.json": "{}",
      ".env": "AUTH_SECRET=mine\n",
      "src/env.ts": `import { z } from "zod";\nexport const env = z.object({\n  AUTH_SECRET: z.string(),\n  API_URL: z.string().url(),\n  EXTRA_KEY: z.string().optional(),\n});\n`,
    });
    const s = readSettings([dir], {});
    expect(s.needed).toEqual(["API_URL"]);
    expect(s.kinds.API_URL).toBe("url");
    expect(s.real.AUTH_SECRET).toBe("mine");
  });

  it("finds the app's own sign-in page, also in a folder that is called app itself", () => {
    const page = "export default () => null;\n";
    const dir = app({
      "app/package.json": "{}",
      "app/src/app/(auth)/auth/sign-in/[[...sign-in]]/page.tsx": page,
      "app/src/app/app/sign-up/[[...sign-up]]/page.tsx": page,
    });
    expect(clerkSettings(dir, "", [path.join(dir, "app")])).toMatchObject({
      NEXT_PUBLIC_CLERK_SIGN_IN_URL: "/auth/sign-in",
      NEXT_PUBLIC_CLERK_SIGN_UP_URL: "/app/sign-up",
    });
  });

  it("gives each one a value of its kind, the same every time", () => {
    const c = { salt: "s", appUrl: "http://localhost:4000", databaseUrl: null };
    expect(standInValue("NEXT_PUBLIC_APP_URL", c)).toBe("http://localhost:4000");
    expect(standInValue("PLAID_ENV", c, "=sandbox")).toBe("sandbox");
    expect(standInValue("UPSTASH_REDIS_REST_URL", c)).toBe("https://stand-in.upstash.io");
    expect(standInValue("STRIPE_PRICE_ID", c)).toMatch(/^price_/);
    expect(standInValue("AUTH_SECRET", c)).toBe(standInValue("AUTH_SECRET", c));
    expect(standInValue("AUTH_SECRET", c)).not.toBe(standInValue("AUTH_SECRET", { ...c, salt: "other" }));
  });
});

describe("the stand-in database", () => {
  it("knows which one a project uses", () => {
    const dir = app({
      "package.json": `{"dependencies":{"@prisma/client":"5"}}`,
      "prisma/schema.prisma": `datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\n`,
    });
    expect(findDatabase([dir])?.engine).toBe("postgres");
    expect(findDatabase([app({ "package.json": "{}" })])).toBeNull();
  });

  it("splits SQL where statements end, not inside text or a function's body", () => {
    expect(statements(`insert into a values ('x;y'); create function f() as $$ begin; end $$; -- done;\n`)).toEqual([
      "insert into a values ('x;y')",
      "create function f() as $$ begin; end $$",
    ]);
  });

  it("has a certificate for apps that only connect over TLS", () => {
    const { cert, key } = selfSigned();
    const x = new X509Certificate(cert);
    expect(x.verify(x.publicKey)).toBe(true);
    expect(x.checkHost("localhost")).toBe("localhost");
    expect(new Date(x.validTo).getTime()).toBeGreaterThan(Date.now());
    expect(key).toContain("PRIVATE KEY");
  });
});

describe("a dev script that sets things up first", () => {
  const next = { "node_modules/next/package.json": `{"bin":{"next":"./cli.js"}}`, "node_modules/next/cli.js": "" };
  it("runs only its server", () => {
    const dir = app({
      ...next,
      "package.json": JSON.stringify({ scripts: { dev: "npm run db:up && cross-env FOO=1 next dev --turbo", "db:up": "docker compose up -d" } }),
    });
    const run = serverOnly(dir, "dev");
    expect(run?.argv.slice(1)).toEqual([path.join(dir, "node_modules/next/cli.js"), "dev", "--turbo"]);
    expect(run?.env).toEqual({ FOO: "1" });
  });
  it("is left alone when it only starts a server", () => {
    expect(serverOnly(app({ ...next, "package.json": JSON.stringify({ scripts: { dev: "next dev" } }) }), "dev")).toBeNull();
  });
});

describe("getting past a sign-in", () => {
  it("finds where the code keeps its session", () => {
    const got = sessionNames(
      `const KEY = "app-token";\nlocalStorage.getItem(KEY); JSON.parse(localStorage.getItem("user")); cookies().get("session"); localStorage.getItem("theme");`,
    );
    expect(got).toEqual({ storage: { "app-token": "token", user: "person" }, cookies: ["session"] });
  });

  it("fills an app's own form, and leaves a trap for programs empty", () => {
    const form = fillForm(
      `<form method="get"><input name="q"></form><form method="POST" action="/login"><input type="hidden" name="csrf" value="a&amp;b"><input name="name__confirm" tabindex="-1"><input name="email" type="email"><input name="password" type="password"><button type="submit" name="intent">Go</button></form>`,
      { email: "me@example.com", password: "word" },
    );
    expect(form).toEqual({
      action: "/login",
      fields: [
        ["csrf", "a&b"],
        ["name__confirm", ""],
        ["email", "me@example.com"],
        ["password", "word"],
      ],
    });
    expect(fillForm(`<form method="post"><input name="email"></form>`)).toBeNull();
  });
});

describe("an app that keeps its page behind the #", () => {
  const pack = `{"dependencies":{"react-router-dom":"6"}}`;
  it("is told by its router", () => {
    expect(hashRouted(app({ "package.json": pack, "src/main.tsx": `createHashRouter([])` }))).toBe(true);
    expect(hashRouted(app({ "package.json": pack, "src/main.tsx": `createBrowserRouter([])` }))).toBe(false);
    expect(hashRouted(app({ "package.json": `{"dependencies":{"react-admin":"5"}}`, "src/App.tsx": `<Admin />` }))).toBe(true);
  });
});
