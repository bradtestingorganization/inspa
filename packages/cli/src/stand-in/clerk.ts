/** Clerk's settings and tokens for an app without its keys: what its services answer is in `@inspa/data`'s `sample/clerk.ts`. */
import { createPrivateKey, generateKeyPairSync, sign as signWith } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CLERK_ORG, CLERK_SESSION, CLERK_USER, SAMPLE_TEAM } from "@inspa/data/node";
import { CLERK_HOST, codeFiles } from "./settings.js";

interface ClerkKeys {
  host: string;
  key: string;
  jwks: { keys: object[] };
}
/** Clerk's settings, for an app without its secret key: a made-up instance whose tokens this project's own key signs. */
export function clerkSettings(dir: string, publishableKey: string, folders: readonly string[] = []): Record<string, string> {
  const file = path.join(dir, "clerk.json");
  const old = keysOf(dir);
  const host =
    Buffer.from(publishableKey.split("_")[2] ?? "", "base64")
      .toString()
      .replace(/\$$/, "") || CLERK_HOST;
  if (old?.host !== host) {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const keys: ClerkKeys = {
      host,
      key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
      jwks: { keys: [{ ...publicKey.export({ format: "jwk" }), use: "sig", kid: "ins_sample", alg: "RS256" }] },
    };
    writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  }
  // The app's own pages to sign in and up on, which it names in settings it left out here.
  const pages: Record<string, string> = {};
  for (const f of codeFiles(folders)) {
    // From the project down: a folder above it may be called "app" too.
    const own = folders.map((folder) => path.relative(folder, f)).find((rel) => !rel.startsWith("..") && !path.isAbsolute(rel)) ?? f;
    const at =
      /[\\/](?:app|pages)((?:[\\/][^\\/[]+)*[\\/]((?:sign|log)-?(?:in|up)|register))[\\/]\[{1,2}\.\.\.[^\\/]*$|[\\/](?:app|pages)((?:[\\/][^\\/[]+)*[\\/]((?:sign|log)-?(?:in|up)|register))[\\/]\[{1,2}\.\.\.[^\\/]*[\\/]page\.[jt]sx?$/i.exec(
        `/${own}`,
      );
    const page = at?.[1] ?? at?.[3];
    if (!page) continue;
    const to = page.replace(/[\\/]\([^)]*\)/g, "").replaceAll("\\", "/");
    pages[/up$|register$/i.test(page) ? "NEXT_PUBLIC_CLERK_SIGN_UP_URL" : "NEXT_PUBLIC_CLERK_SIGN_IN_URL"] ??= to;
  }
  return {
    ...pages,
    INSPA_STAND_IN_CLERK: file,
    NEXT_PUBLIC_CLERK_PROXY_URL: CLERK_PATH,
    CLERK_TELEMETRY_DISABLED: "1",
    NEXT_PUBLIC_CLERK_TELEMETRY_DISABLED: "1",
  };
}
/** Where Clerk's own script asks, on the proxy. */
export const CLERK_PATH = "/__inspa/clerk";

function signed(dir: string, claims: object): string | null {
  const keys = keysOf(dir);
  if (!keys) return null;
  const now = Math.floor(Date.now() / 1000);
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  // `cat` is what Clerk marks a session's token with.
  const text = `${part({ alg: "RS256", typ: "JWT", kid: "ins_sample", cat: "cl_B7d4PD111AAA" })}.${part({ iss: `https://${keys.host}`, iat: now - 5, nbf: now - 15, exp: now + 86_400, ...claims })}`;
  return `${text}.${signWith("RSA-SHA256", Buffer.from(text), createPrivateKey(keys.key)).toString("base64url")}`;
}
/** The sample person's session, for the page at `origin`. */
export const clerkToken = (dir: string, origin: string, more?: { userId: unknown; four: boolean }): string | null =>
  signed(dir, {
    ...(more ? { userId: more.userId, role: "admin", metadata: { role: "admin" } } : {}),
    // Clerk 4 only takes the address it works out itself, or none, and has its own words for a team.
    ...(more?.four ? { iss: undefined, org_id: CLERK_ORG, org_slug: SAMPLE_TEAM.slug, org_role: "admin" } : {}),
    azp: origin,
    sub: CLERK_USER,
    sid: CLERK_SESSION,
    v: 2,
    sts: "active",
    fva: [0, -1],
    o: { id: CLERK_ORG, rol: "admin", slg: SAMPLE_TEAM.slug },
  });
/** The answer to a server that asks who is there ("handshake"): nobody it doesn't know of. */
export function clerkHandshake(dir: string, back: string): string {
  const to = new URL(back);
  to.searchParams.delete("__clerk_db_jwt");
  to.searchParams.set("__clerk_handshake", signed(dir, { handshake: [] }) ?? "");
  return to.href;
}
/** The made-up instance's address, or null for an app that needs none. */
export const clerkHost = (dir: string): string | null => keysOf(dir)?.host ?? null;

function keysOf(dir: string): ClerkKeys | null {
  try {
    return JSON.parse(readFileSync(path.join(dir, "clerk.json"), "utf8")) as ClerkKeys;
  } catch {
    return null;
  }
}
