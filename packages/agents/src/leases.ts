/**
 * Leases (#13, docs/architecture.md › Agents: runs, leases and lanes; master doc › AG-Runtime › Lease rules): what a
 * run may write while it runs. The run scheduler (`@inspa/core`'s agent/scheduler.ts) takes a lease before a run starts and gives it
 * back when the run ends; a run whose lease is held by another one waits in the queue.
 *
 * - Files, root-relative. Elements within a file (two runs in one file on separate AST ranges) come later.
 * - Reads are shared, writes exclusive: a write conflicts with any other lease on the file, a read only with a write.
 * - Tokens and design-system files take a single write lease: writing any of them holds them all.
 * - A lease renews on its run's heartbeat and expires `ttlMs` (30 s) after the last one; the scheduler then ends the
 *   run as failed (its commits stay on its ref).
 *
 * Pure bookkeeping: no I/O, and the clock is injectable, so tests don't wait 30 s.
 */
import { isTokenFile } from "./token-files.js";

export const DEFAULT_LEASE_TTL_MS = 30_000;

/** The one key every token and design-system file is leased under. */
export const DESIGN_SYSTEM_LEASE = "<design-system>";

/** What a run asks to hold: files it writes, and (optionally) files it only reads. Root-relative paths. */
export interface LeaseScope {
  write: readonly string[];
  read?: readonly string[];
}

export interface Lease {
  /** The run holding it. */
  holder: string;
  /** Lease keys written (root-relative files, or {@link DESIGN_SYSTEM_LEASE}). */
  write: string[];
  read: string[];
  /** Epoch ms the lease expires at unless renewed. */
  expiresAt: number;
}

export interface LeaseTableOptions {
  /** How long a lease lives without a heartbeat. Default 30 s. */
  ttlMs?: number;
  /** The clock (epoch ms). Default `Date.now`. */
  now?: () => number;
  /** Files leased together under {@link DESIGN_SYSTEM_LEASE}. Default: {@link isDesignSystemFile}. */
  isDesignSystemFile?: (file: string) => boolean;
}

/** Design tokens (`tokens.json`, `design-tokens.ts`, a Tailwind config, `tokens.css`) and the design-system folder. */
export function isDesignSystemFile(file: string): boolean {
  const base = file.slice(file.lastIndexOf("/") + 1);
  return isTokenFile(file) || /^(?:design-)?tokens?\.(?:css|scss|less)$/i.test(base) || /(^|\/)design-system\//i.test(file);
}

/** A root-relative path as a lease key: forward slashes, no leading `./`. Throws on a path that leaves the root. */
export function leaseKey(file: string): string {
  const p = file
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "")
    .replace(/\/{2,}/g, "/");
  if (!p || p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.split("/").includes("..")) throw new Error(`Not a root-relative file: ${JSON.stringify(file)}`);
  return p;
}

export class LeaseTable {
  readonly ttlMs: number;
  private readonly now: () => number;
  private readonly designSystem: (file: string) => boolean;
  private readonly leases = new Map<string, Lease>();

  constructor(opts: LeaseTableOptions = {}) {
    this.ttlMs = opts.ttlMs ?? DEFAULT_LEASE_TTL_MS;
    this.now = opts.now ?? Date.now;
    this.designSystem = opts.isDesignSystemFile ?? isDesignSystemFile;
  }

  /** The lease keys a scope asks for, deduplicated; a file both read and written is a write. */
  keys(scope: LeaseScope): { write: string[]; read: string[] } {
    const key = (f: string) => {
      const k = leaseKey(f);
      return this.designSystem(k) ? DESIGN_SYSTEM_LEASE : k;
    };
    const write = [...new Set(scope.write.map(key))].sort();
    const read = [...new Set((scope.read ?? []).map(key))].filter((k) => !write.includes(k)).sort();
    return { write, read };
  }

  /** The runs whose leases stand in the way of `scope` (other than `self`), oldest first. */
  blockers(scope: LeaseScope, self?: string): string[] {
    const { write, read } = this.keys(scope);
    const out: string[] = [];
    for (const l of this.leases.values()) {
      if (l.holder === self) continue;
      if (write.some((k) => l.write.includes(k) || l.read.includes(k)) || read.some((k) => l.write.includes(k))) out.push(l.holder);
    }
    return out;
  }

  /** Two scopes that could not be held at the same time. */
  overlaps(a: LeaseScope, b: LeaseScope): boolean {
    const x = this.keys(a);
    const y = this.keys(b);
    return x.write.some((k) => y.write.includes(k) || y.read.includes(k)) || x.read.some((k) => y.write.includes(k));
  }

  /** Take the lease for `holder`, or return the runs holding it (and take nothing). A holder has one lease. */
  acquire(holder: string, scope: LeaseScope): { ok: true; lease: Lease } | { ok: false; heldBy: string[] } {
    if (this.leases.has(holder)) throw new Error(`Run ${holder} already holds a lease`);
    const heldBy = this.blockers(scope, holder);
    if (heldBy.length) return { ok: false, heldBy };
    const lease: Lease = { holder, ...this.keys(scope), expiresAt: this.now() + this.ttlMs };
    this.leases.set(holder, lease);
    return { ok: true, lease: { ...lease } };
  }

  /** Heartbeat: push the holder's expiry out by `ttlMs`. False when it holds no lease (released, or expired and swept). */
  renew(holder: string): boolean {
    const l = this.leases.get(holder);
    if (!l) return false;
    l.expiresAt = this.now() + this.ttlMs;
    return true;
  }

  release(holder: string): boolean {
    return this.leases.delete(holder);
  }

  /** Holders whose lease has expired (still held: the caller releases them). */
  expired(): string[] {
    const t = this.now();
    return [...this.leases.values()].filter((l) => l.expiresAt <= t).map((l) => l.holder);
  }

  get(holder: string): Lease | undefined {
    const l = this.leases.get(holder);
    return l && { ...l, write: [...l.write], read: [...l.read] };
  }

  list(): Lease[] {
    return [...this.leases.keys()].map((h) => this.get(h)!);
  }
}
