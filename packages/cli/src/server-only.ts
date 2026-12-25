/**
 * A `dev` script that sets things up first (`docker compose up -d && prisma migrate dev && next dev`), run without that:
 * while the database is Inspa's own, its tables are made already, and those steps would wait for a program or a database
 * that isn't there. Only what starts a server Inspa knows is taken out of the script.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** Each server's command, and the package it is in. */
const SERVERS: Record<string, string> = {
  next: "next",
  vite: "vite",
  "react-router": "@react-router/dev",
  remix: "@remix-run/dev",
  astro: "astro",
  nuxt: "nuxt",
  vinxi: "vinxi",
};
const SETUP =
  /docker|podman|compose|prisma|drizzle|supabase|migrat|seed|(?:^|[\s:_-])(?:db|database|postgres|pg|studio|mail\w*|stripe|inngest|ngrok)(?=$|[\s:_-])/i;

/** The file of a package's command, looked for from `dir` up. */
export function commandFile(dir: string, pkg: string, name: string): string | null {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const at = path.join(d, "node_modules", pkg);
    try {
      const { bin } = JSON.parse(readFileSync(path.join(at, "package.json"), "utf8")) as { bin?: string | Record<string, string> };
      const file = typeof bin === "string" ? bin : bin?.[name];
      if (file && existsSync(path.join(at, file))) return path.join(at, file);
    } catch {
      /* not here */
    }
    if (path.dirname(d) === d) return null;
  }
}

/** Every command a script comes down to, in order, through the scripts it runs. */
function commandsOf(scripts: Record<string, string>, name: string, seen: readonly string[] = []): string[] {
  const text = scripts[name];
  if (!text || seen.includes(name)) return [];
  const into = (n: string) => commandsOf(scripts, n, [...seen, name]);
  return text.split(/&&|;|\|\||(?<!&)&(?!&)/).flatMap((part) => {
    const c = part.trim();
    const many = /^(?:npx\s+)?(run-s|run-p|npm-run-all)\s+(.*)$/.exec(c)?.[2];
    if (many)
      return many
        .split(/\s+/)
        .filter((w) => !w.startsWith("-"))
        .flatMap((w) =>
          w.includes("*")
            ? Object.keys(scripts).filter((s) => new RegExp(`^${w.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, "[^:]+")}$`).test(s))
            : [w],
        )
        .flatMap(into);
    if (/^(?:npx\s+)?concurrently\b/.test(c))
      return [...c.matchAll(/"([^"]+)"|'([^']+)'/g)].flatMap((m) => commandsOf({ ...scripts, " ": (m[1] ?? m[2])! }, " ", [...seen, name]));
    const one = /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([\w:.-]+)$/.exec(c)?.[1];
    return one && scripts[one] ? into(one) : [c];
  });
}

/** The server of `dir`'s script alone, or null when the script does nothing else, or it can't be told. */
export function serverOnly(dir: string, script: string): { argv: string[]; env: Record<string, string> } | null {
  let scripts: Record<string, string>;
  try {
    scripts = (JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
  } catch {
    return null;
  }
  const all = commandsOf(scripts, script);
  const server = all.flatMap((c) => {
    const env: Record<string, string> = {};
    const words = c.replace(/^(?:npx|cross-env|env|dotenv(?:\s+-\S+(?:\s+[^\s-]\S*)?)*(?:\s+--)?)\s+/, "").split(/\s+/);
    while (words[0] === "cross-env" || /^[A-Za-z_]\w*=/.test(words[0] ?? "")) {
      const [, k, v] = /^(\w+)=["']?(.*?)["']?$/.exec(words.shift()!) ?? [];
      if (k) env[k] = v!;
    }
    const name = words[0] ?? "";
    const file =
      SERVERS[name] &&
      !/["'$|<>]/.test(words.join(" ")) &&
      (name === "vite" ? !/^(?:build|preview)$/.test(words[1] ?? "") : words[1] === "dev" || (name === "nuxt" && !words[1]))
        ? commandFile(dir, SERVERS[name], name)
        : null;
    return file ? [{ argv: [process.execPath, file, ...words.slice(1)], env }] : [];
  });
  return server.length === 1 && all.some((c) => SETUP.test(c) && !/^\s*(?:next|vite)\b/.test(c)) ? server[0]! : null;
}
