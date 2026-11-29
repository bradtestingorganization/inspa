import { describe, expect, it } from "vitest";
import { DESIGN_SYSTEM_LEASE, isDesignSystemFile, leaseKey, LeaseTable } from "./leases.js";

describe("LeaseTable (#13)", () => {
  it("gives exclusive writes: a second writer of the same file is told who holds it", () => {
    const t = new LeaseTable();
    expect(t.acquire("a", { write: ["src/A.tsx"] }).ok).toBe(true);
    expect(t.acquire("b", { write: ["src/B.tsx"] }).ok).toBe(true);
    expect(t.acquire("c", { write: ["./src/A.tsx", "src/C.tsx"] })).toEqual({ ok: false, heldBy: ["a"] });
    expect(t.get("c")).toBeUndefined();
    t.release("a");
    expect(t.acquire("c", { write: ["src/A.tsx", "src/C.tsx"] }).ok).toBe(true);
  });

  it("shares reads, and holds a reader back from writers", () => {
    const t = new LeaseTable();
    expect(t.acquire("a", { write: ["src/A.tsx"], read: ["src/shared.ts"] }).ok).toBe(true);
    expect(t.acquire("b", { write: ["src/B.tsx"], read: ["src/shared.ts"] }).ok).toBe(true);
    expect(t.acquire("c", { write: ["src/shared.ts"] })).toEqual({ ok: false, heldBy: ["a", "b"] });
    expect(t.acquire("d", { write: ["src/D.tsx"], read: ["src/A.tsx"] })).toEqual({ ok: false, heldBy: ["a"] });
    expect(t.overlaps({ write: ["x.ts"], read: ["y.ts"] }, { write: ["z.ts"], read: ["y.ts"] })).toBe(false);
    expect(t.overlaps({ write: ["x.ts"] }, { write: ["z.ts"], read: ["x.ts"] })).toBe(true);
  });

  it("takes one write lease for every token and design-system file", () => {
    expect(isDesignSystemFile("src/tokens.css")).toBe(true);
    expect(isDesignSystemFile("tailwind.config.ts")).toBe(true);
    expect(isDesignSystemFile("src/design-system/Button.tsx")).toBe(true);
    expect(isDesignSystemFile("src/App.tsx")).toBe(false);
    const t = new LeaseTable();
    expect(t.keys({ write: ["src/tokens.css", "theme/design-tokens.json", "src/App.tsx"] })).toEqual({ write: [DESIGN_SYSTEM_LEASE, "src/App.tsx"], read: [] });
    expect(t.acquire("a", { write: ["src/tokens.css"] }).ok).toBe(true);
    expect(t.acquire("b", { write: ["tailwind.config.js"] })).toEqual({ ok: false, heldBy: ["a"] });
  });

  it("expires a lease ttl after its last heartbeat", () => {
    let now = 1_000;
    const t = new LeaseTable({ ttlMs: 30_000, now: () => now });
    t.acquire("a", { write: ["a.ts"] });
    t.acquire("b", { write: ["b.ts"] });
    now += 20_000;
    expect(t.renew("a")).toBe(true);
    now += 10_000;
    expect(t.expired()).toEqual(["b"]);
    now += 20_000;
    expect(t.expired()).toEqual(["a", "b"]);
    t.release("a");
    expect(t.renew("a")).toBe(false);
  });

  it("refuses paths that leave the root", () => {
    expect(leaseKey("src\\A.tsx")).toBe("src/A.tsx");
    for (const bad of ["", "../x.ts", "/etc/passwd", "src/../../x", "C:/x.ts"]) expect(() => leaseKey(bad)).toThrow(/root-relative/);
  });
});
