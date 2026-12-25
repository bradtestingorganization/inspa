/** Redis over the web (Upstash), as far as an app without its own needs it: what it stores while it runs, it can read back. */

type Value = string | Map<string, string> | string[] | Set<string>;
export type SampleRedis = (path: string, body: unknown, base64: boolean) => unknown;

const glob = (p: string) =>
  new RegExp(
    `^${p
      .replace(/[.+^${}()|\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".")}$`,
  );

export function sampleRedis(): SampleRedis {
  const all = new Map<string, Value>();
  const text = (k: string) => (typeof all.get(k) === "string" ? (all.get(k) as string) : null);
  const kept = <T extends Value>(k: string, make: () => T): T => {
    const had = all.get(k);
    if (had !== undefined) return had as T;
    const made = make();
    all.set(k, made);
    return made;
  };
  const flat = (m: Map<string, string>) => [...m].flat();
  const run = (words: unknown[]): unknown => {
    const [name = "", ...a] = words.map((w) => (typeof w === "string" ? w : JSON.stringify(w)));
    const k = a[0] ?? "";
    const hash = () => (all.get(k) instanceof Map ? (all.get(k) as Map<string, string>) : new Map<string, string>());
    const many = () => [...((all.get(k) as Iterable<string> | undefined) ?? [])];
    const add = (by: number) => {
      const n = Number(text(k) ?? 0) + by;
      all.set(k, String(n));
      return n;
    };
    switch (name.toUpperCase()) {
      case "PING":
        return "PONG";
      case "GET":
        return text(k);
      case "MGET":
        return a.map(text);
      case "SET":
        if (a.some((w) => /^nx$/i.test(w)) && all.has(k)) return null;
        all.set(k, a[1] ?? "");
        return "OK";
      case "SETEX":
        all.set(k, a[2] ?? "");
        return "OK";
      case "MSET":
        for (let i = 0; i < a.length; i += 2) all.set(a[i]!, a[i + 1] ?? "");
        return "OK";
      case "DEL":
      case "UNLINK":
        return a.filter((x) => all.delete(x)).length;
      case "EXISTS":
        return a.filter((x) => all.has(x)).length;
      case "KEYS":
        return [...all.keys()].filter((x) => glob(k).test(x));
      case "SCAN": {
        const at = a.findIndex((w) => /^match$/i.test(w));
        return ["0", [...all.keys()].filter((x) => at < 0 || glob(a[at + 1]!).test(x))];
      }
      case "INCR":
        return add(1);
      case "DECR":
        return add(-1);
      case "INCRBY":
        return add(Number(a[1]));
      case "TTL":
        return -1;
      case "EXPIRE":
      case "PEXPIRE":
        return all.has(k) ? 1 : 0;
      case "HSET": {
        const h = kept(k, () => new Map<string, string>());
        for (let i = 1; i < a.length; i += 2) h.set(a[i]!, a[i + 1] ?? "");
        return (a.length - 1) / 2;
      }
      case "HGET":
        return hash().get(a[1]!) ?? null;
      case "HGETALL":
        return flat(hash());
      case "LPUSH":
        return kept<string[]>(k, () => []).unshift(...a.slice(1));
      case "RPUSH":
        return kept<string[]>(k, () => []).push(...a.slice(1));
      case "LRANGE":
      case "SMEMBERS":
      case "ZRANGE":
        return many();
      case "SADD":
        for (const w of a.slice(1)) kept(k, () => new Set<string>()).add(w);
        return a.length - 1;
      case "LLEN":
      case "SCARD":
      case "ZCARD":
        return many().length;
      // A rate limit's script: there is always some left.
      case "EVAL":
      case "EVALSHA":
        return [1, 1];
      default:
        return null;
    }
  };
  const encode = (v: unknown): unknown => (typeof v === "string" && v !== "OK" ? Buffer.from(v).toString("base64") : Array.isArray(v) ? v.map(encode) : v);
  return (path, body, base64) => {
    const one = (words: unknown) => ({ result: base64 ? encode(run(words as unknown[])) : run(words as unknown[]) });
    if (/^\/(?:pipeline|multi-exec)/.test(path)) return (body as unknown[]).map(one);
    return one(Array.isArray(body) ? body : path.split("/").slice(1).map(decodeURIComponent));
  };
}
