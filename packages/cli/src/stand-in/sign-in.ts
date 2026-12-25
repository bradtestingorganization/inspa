/**
 * The sample person, signed in: what a request or a page needs to carry for the app to say so, made for the way this app
 * signs people in. Only used while sample data is on, and only by Inspa's proxy: the browser and the app's own code
 * hold nothing of it.
 *
 *   Clerk, Auth.js (NextAuth), Better Auth, Supabase   the session cookie each one reads
 *   an app's own sign-up form                          sent once, as a person would, and the cookie it answers with kept
 *   a page that looks for a token itself               the names it looks for in the browser's storage
 */
import { execFile } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { SAMPLE_PERSON, sampleToken, supabaseSession } from "@inspa/data/node";
import { firebasePerson } from "./firebase.js";
import { appFolders, standInDirOf, standInNote } from "./index.js";
import { codeFiles, readSettings } from "./settings.js";

export interface SignIn {
  cookies: Record<string, string>;
  /** What the page finds in `localStorage`. */
  storage: Record<string, string>;
  /** With Clerk: the person's id in the app's own database, which apps have Clerk's token carry, and whether it is Clerk 4. */
  clerk?: { userId: unknown; four: boolean };
}

/** Pages for a person who isn't signed in: they are shown as such. */
export const SIGN_IN_PAGE =
  /(?:^|\/)(?:sign-?(?:in|up|out)|log-?(?:in|out)|register|registration|join|forgot[\w-]*|reset[\w-]*|recover[\w-]*|auth|verify[\w-]*|(?:accept-)?invit\w*)(?:\/|$)/i;

const fileOf = (root: string) => path.join(standInDirOf(root), "sign-in.json");
const cache = new Map<string, { at: number; value: SignIn | null }>();
/** How the sample person is signed in to the app in `root`, or null. */
export function signInOf(root: string): SignIn | null {
  const file = fileOf(root);
  const at = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const had = cache.get(file);
  if (had?.at === at) return had.value;
  let value: SignIn | null = null;
  try {
    value = JSON.parse(readFileSync(file, "utf8")) as SignIn;
  } catch {
    // Nobody is.
  }
  cache.set(file, { at, value });
  return value;
}
export function forgetSignIn(root: string): void {
  rmSync(fileOf(root), { force: true });
}

/** A script run in the app's folder, with the app's own packages. */
const inApp = (dir: string, script: string, input: object): Promise<string | null> =>
  new Promise((ok) => {
    const child = execFile(
      process.execPath,
      ["--input-type=module", "-e", script],
      { cwd: dir, timeout: 15_000, env: { ...process.env, NODE_OPTIONS: "" } },
      (e, out) => ok(e ? null : out.trim() || null),
    );
    child.stdin?.end(JSON.stringify(input));
  });
const AUTH_JS = `let t="";for await(const c of process.stdin)t+=c;const o=JSON.parse(t);const m=await import("next-auth/jwt");process.stdout.write(await (m.encode??m.default.encode)(o));`;

const versionOf = (dir: string, name: string): number => {
  for (let at = dir; ; at = path.dirname(at)) {
    try {
      return Number.parseInt((JSON.parse(readFileSync(path.join(at, "node_modules", name, "package.json"), "utf8")) as { version: string }).version, 10);
    } catch {
      if (path.dirname(at) === at) return 0;
    }
  }
};

/** Names of the browser's storage and cookies the code looks for a session in. */
export function sessionNames(code: string): { storage: Record<string, "token" | "person">; cookies: string[] } {
  const storage: Record<string, "token" | "person"> = {};
  const cookies = new Set<string>();
  const named = (raw: string): string | undefined =>
    /^["'`]([^"'`$]+)["'`]$/.exec(raw)?.[1] ??
    (/^[A-Za-z_$][\w$]*$/.test(raw)
      ? new RegExp(`\\b${raw.replace(/\$/g, "\\$")}\\s*(?::\\s*string\\s*)?=\\s*["'\`]([^"'\`$]+)["'\`]`).exec(code)?.[1]
      : undefined);
  const about = /token|jwt|auth|session|(?:^|[_-])user$|currentUser|loggedIn/i;
  for (const m of code.matchAll(
    /(JSON\.parse\(\s*)?(?:window\.|globalThis\.)?(?:localStorage|\w*[sS]tor(?:e|age)\w*)(?:\.get(?:Item)?\(\s*([^),]+?)\s*\)|\.(\w+)\b(?!\())/g,
  )) {
    const name = m[3] ? (/^(?:getItem|setItem|removeItem|clear|length|key)$/.test(m[3]) ? undefined : m[3]) : named(m[2]!);
    if (name && about.test(name) && !/csrf|refresh|theme|expir/i.test(name)) storage[name] ??= m[1] || /user$|^auth$/i.test(name) ? "person" : "token";
  }
  for (const m of code.matchAll(/(?:[cC]ookies?(?:\(\))?\)?|[cC]ookieStore|Cookies)\s*\.get\(\s*([^),]+?)\s*\)|\bcookies\.(\w+)\b(?!\()/g)) {
    const name = m[2] ?? named(m[1]!);
    if (name && about.test(name) && !/csrf|refresh|theme|expir|^(?:get|set|delete|has)$/i.test(name)) cookies.add(name);
  }
  return { storage, cookies: [...cookies] };
}

/** What the stand-in database lets this do: see `fill.ts`. */
export interface People {
  /** The first person in it, by column. */
  person(): Promise<Record<string, unknown> | undefined>;
  /** Write a session for them; false when there is no table for one. */
  addSession(token: string): Promise<boolean>;
}

const settingsOf = (root: string): Record<string, string> => {
  let made: Record<string, string> = {};
  try {
    made = JSON.parse(readFileSync(path.join(standInDirOf(root), "settings.json"), "utf8")) as Record<string, string>;
  } catch {
    // Nothing was stood in for.
  }
  const folders = appFolders(root);
  return { ...readSettings([], process.env, folders).real, ...made };
};

/**
 * Sign the sample person in, after the database is filled. Nothing happens for an app that has a real database: they
 * aren't in it.
 */
export async function signIn(root: string, people: People | null, form: SignIn | null): Promise<SignIn | null> {
  const out: SignIn = form ?? { cookies: {}, storage: {} };
  const folders = appFolders(root);
  const uses = new Set<string>();
  for (const dir of folders)
    try {
      const p = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
      for (const d of Object.keys({ ...p.dependencies, ...p.devDependencies })) uses.add(d);
    } catch {
      // Not a package.
    }
  const settings = settingsOf(root);
  const code: string[] = [];
  let size = 0;
  for (const file of codeFiles(folders.length > 1 ? folders.slice(0, -1) : folders)) {
    const text = readFileSync(file, "utf8");
    if (text.length > 300_000 || !/auth|token|cookie|session|localStorage|apiKey/i.test(text)) continue;
    if ((size += text.length) > 8_000_000) break;
    code.push(text);
  }
  const all = code.join("\n");
  const secret = (...names: string[]) => [/\bsecret:\s*(?:process\.)?env\.([A-Z_]+)/.exec(all)?.[1] ?? "", ...names].map((n) => settings[n]).find(Boolean);
  const row = (await people?.person().catch(() => undefined)) ?? {};
  const id = row.id ?? row.user_id ?? SAMPLE_PERSON.id;

  if (uses.has("firebase")) {
    // The library keeps who is signed in under the app's key.
    const { firebase } = readSettings(folders, process.env);
    const name = Object.keys(firebase).find((n) => firebase[n] === "apiKey");
    const key = (name && (process.env[name] || settings[name])) || /\bapiKey["']?\s*:\s*["'`]([^"'`]+)["'`]/.exec(all)?.[1];
    if (key) Object.assign(out.storage, firebasePerson(key, Date.now()));
  }
  if ([...uses].some((d) => d.startsWith("@clerk/"))) {
    out.clerk = { userId: id, four: versionOf(folders[0]!, "@clerk/nextjs") === 4 };
    if (standInNote(root)?.settings.some((s) => /CLERK/.test(s)))
      Object.assign(out.cookies, { __clerk_db_jwt: "dvb_sample", __client_uat: String(Math.floor(Date.now() / 1000) - 60) });
  } else if (uses.has("next-auth") || uses.has("@auth/core")) {
    const old = versionOf(folders[0]!, "next-auth") === 4;
    const cookie = old ? "next-auth.session-token" : "authjs.session-token";
    const kept = randomBytes(24).toString("hex");
    if (!/strategy:\s*["']jwt["']|\bCredentials(?:Provider)?\(/.test(all) && people && (await people.addSession(kept))) out.cookies[cookie] = kept;
    else {
      const key = secret("AUTH_SECRET", "NEXTAUTH_SECRET");
      const role = typeof row.role === "string" ? row.role : "ADMIN";
      const token = {
        sub: String(id),
        id,
        name: row.name ?? SAMPLE_PERSON.name,
        email: row.email ?? SAMPLE_PERSON.email,
        picture: null,
        role,
        type: "regular",
      };
      const text = key && (await inApp(folders[0]!, AUTH_JS, { token, secret: key, maxAge: 30 * 86_400, ...(old ? {} : { salt: cookie }) }));
      if (text) out.cookies[cookie] = text;
    }
  } else if (uses.has("better-auth")) {
    const token = randomBytes(16).toString("hex");
    const key = secret("BETTER_AUTH_SECRET", "AUTH_SECRET");
    if (key && people && (await people.addSession(token))) {
      const prefix = /cookiePrefix:\s*["'`]([\w.-]+)["'`]/.exec(all)?.[1] ?? "better-auth";
      out.cookies[`${prefix}.session_token`] = encodeURIComponent(`${token}.${createHmac("sha256", key).update(token).digest("base64")}`);
    }
  }
  if ([...uses].some((d) => d.startsWith("@supabase/"))) {
    const url = Object.entries(settings).find(([n, v]) => /SUPABASE\w*URL$/.test(n) && URL.canParse(v))?.[1];
    if (url) {
      const name = `sb-${new URL(url).hostname.split(".")[0]}-auth-token`;
      const text = JSON.stringify(supabaseSession(Date.now()));
      // As it is, not as `base64-…`: every version of their library reads this one.
      out.cookies[name] = encodeURIComponent(text);
      out.storage[name] = text;
    }
  }
  // An app that keeps its own session: the names it looks for, with a token that says who it is.
  if (!Object.keys(out.cookies).length) {
    const names = code.map(sessionNames);
    const token = sampleToken(Date.now(), { id, userId: id, user: { ...SAMPLE_PERSON, id } });
    // Kept whole under one name: the person, or a store with them in it (Redux's and Zustand's own ways of saving).
    const person = { ...SAMPLE_PERSON, id, role: "admin" };
    const held = { ...person, token, accessToken: token, user: person, isLoggedIn: true, isAuthenticated: true, isLoading: false, isSuccess: true };
    for (const n of names) {
      for (const [k, kind] of Object.entries(n.storage))
        out.storage[k] ??= kind === "token" ? token : JSON.stringify({ ...held, current: held, state: held, version: 0 });
      for (const c of n.cookies) out.cookies[c] ??= token;
    }
  }
  if (!Object.keys(out.cookies).length && !Object.keys(out.storage).length) return null;
  mkdirSync(standInDirOf(root), { recursive: true });
  writeFileSync(fileOf(root), JSON.stringify(out), { mode: 0o600 });
  return out;
}

// ---- an app's own sign-up form ----

const decode = (t: string) =>
  t
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
  return m ? decode(m[1] ?? m[2] ?? "") : undefined;
};
/** The first form of a page that asks for a password and works without the page's script, filled in; null when there is none. */
export function fillForm(
  html: string,
  who: { password?: string; email?: string; username?: string } = {},
): { action: string | undefined; fields: Array<[string, string]> } | null {
  for (const m of html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)) {
    const form = m[0];
    const open = /^<form\b[^>]*>/i.exec(form)![0];
    if (!/type=["']password["']/i.test(form) || attr(open, "method")?.toLowerCase() !== "post") continue;
    const fields: Array<[string, string]> = [];
    const pass = who.password ?? `Sample-${randomBytes(6).toString("hex")}-1`;
    for (const [tag] of form.matchAll(/<(?:input|select|textarea)\b[^>]*>/gi)) {
      const name = attr(tag, "name");
      const type = (attr(tag, "type") ?? "text").toLowerCase();
      if (!name || type === "submit" || type === "button") continue;
      const given = attr(tag, "value");
      // A trap for programs: a person never sees it.
      if (type === "text" && (attr(tag, "tabindex") === "-1" || /honeypot/i.test(name))) fields.push([name, given ?? ""]);
      else if (type === "hidden") fields.push([name, given ?? ""]);
      else if (type === "checkbox") fields.push([name, given ?? "on"]);
      else if (type === "password") fields.push([name, pass]);
      else if (type === "email" || /mail/i.test(name)) fields.push([name, who.email ?? SAMPLE_PERSON.email]);
      else if (/first/i.test(name)) fields.push([name, SAMPLE_PERSON.name.split(" ")[0]!]);
      else if (/last|surname/i.test(name)) fields.push([name, SAMPLE_PERSON.name.split(" ")[1]!]);
      else if (/user_?name|handle|login|slug/i.test(name)) fields.push([name, who.username ?? who.email ?? "mayachen"]);
      else if (/company|team|org|workspace/i.test(name)) fields.push([name, "Northwind"]);
      else if (/phone|tel/i.test(name) || type === "tel") fields.push([name, "+14155550134"]);
      else fields.push([name, given || SAMPLE_PERSON.name]);
    }
    return { action: attr(open, "action"), fields };
  }
  return null;
}

interface Got {
  status: number;
  text: string;
  cookies: string[];
}
const ask = (url: string, body?: { type: string; data: Buffer; cookie: string }): Promise<Got | null> =>
  new Promise((ok) => {
    const req = http.request(
      url,
      {
        method: body ? "POST" : "GET",
        timeout: 40_000,
        headers: {
          accept: "text/html",
          origin: new URL(url).origin,
          referer: url,
          ...(body ? { "content-type": body.type, "content-length": body.data.length, ...(body.cookie ? { cookie: body.cookie } : {}) } : {}),
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (text += c));
        res.on("error", () => ok(null));
        res.on("end", () => ok({ status: res.statusCode ?? 0, text, cookies: res.headers["set-cookie"] ?? [] }));
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => ok(null));
    req.end(body?.data);
  });

const read = (file: string): string => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
/** The password everyone in the stand-in database has, and as this app's own library would keep it; null when it uses none Inspa knows. */
export async function samplePassword(root: string): Promise<{ word: string; hash: string } | null> {
  const folders = appFolders(root);
  const word = `Sample-${randomBytes(6).toString("hex")}-1`;
  for (const dir of folders) {
    const pack = read(path.join(dir, "package.json"));
    const name = /"(bcryptjs|bcrypt|bcrypt-ts|@node-rs\/bcrypt|argon2|@node-rs\/argon2)"\s*:/.exec(pack)?.[1];
    if (!name) continue;
    const hash = await inApp(
      dir,
      `let t="";for await(const c of process.stdin)t+=c;const m=await import(${JSON.stringify(name)});const h=m.hash??m.default.hash;process.stdout.write(await h(JSON.parse(t).word${name.includes("argon") ? "" : ",10"}));`,
      { word },
    );
    if (hash) return { word, hash };
  }
  return null;
}

/** Sign up through the app's own form, or in as `who`, with the stand-in database only. Null when no form took it. */
export async function signUp(appUrl: string, paths: readonly string[], who: Parameters<typeof fillForm>[1] = {}): Promise<SignIn | null> {
  for (const p of paths.slice(0, 3)) {
    const page = new URL(p, appUrl).href;
    const got = await ask(page);
    const form = got?.status === 200 ? fillForm(got.text, who) : null;
    if (!form) continue;
    const edge = `----inspa${randomBytes(8).toString("hex")}`;
    const data = Buffer.from(
      `${form.fields.map(([n, v]) => `--${edge}\r\nContent-Disposition: form-data; name="${n.replace(/"/g, "%22")}"\r\n\r\n${v}\r\n`).join("")}--${edge}--\r\n`,
    );
    const to = new URL(form.action || page, page);
    if (to.origin !== new URL(appUrl).origin) continue;
    // A server action's form is read as parts; any other server reads the plain kind for certain.
    const action = form.fields.some(([n]) => n.startsWith("$ACTION"));
    const cookie = (got?.cookies ?? []).map((c) => c.split(";")[0]).join("; ");
    const sent = await ask(
      to.href,
      action
        ? { type: `multipart/form-data; boundary=${edge}`, data, cookie }
        : { type: "application/x-www-form-urlencoded", data: Buffer.from(new URLSearchParams(form.fields).toString()), cookie },
    );
    const cookies = Object.fromEntries(
      (sent?.cookies ?? []).flatMap((c) => {
        const [, n, v] = /^([^=;]+)=([^;]*)/.exec(c) ?? [];
        return n && v && !/max-age=0|csrf|flash|toast/i.test(c) ? [[n.trim(), v]] : [];
      }),
    );
    if (Object.keys(cookies).length) return { cookies, storage: {} };
  }
  return null;
}
