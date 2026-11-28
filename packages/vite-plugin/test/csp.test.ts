/** Whether the client's `<script src>` runs under a page's Content-Security-Policy (#1631, ../src/csp.ts). */
import { describe, expect, it } from "vitest";
import { clientCsp, policiesOf } from "../src/csp.js";

const SRC = "/@inspa/client";
const run = (...enforced: string[]) => clientCsp(enforced, SRC, "localhost:5173", "http");

describe("clientCsp", () => {
  it("no policy, or one without a script directive: allowed as is", () => {
    expect(run()).toEqual({ allowed: true });
    expect(run("img-src 'none'; frame-ancestors 'self'")).toEqual({ allowed: true });
  });

  it("a nonce: allowed with it, with or without 'strict-dynamic', in script-src-elem, script-src or default-src", () => {
    expect(run("script-src 'nonce-n0nce' 'strict-dynamic'")).toEqual({ allowed: true, nonce: "n0nce" });
    expect(run("script-src 'self' 'nonce-n0nce'")).toEqual({ allowed: true, nonce: "n0nce" });
    expect(run("default-src 'nonce-d'")).toEqual({ allowed: true, nonce: "d" });
    // script-src-elem governs <script src>, over script-src
    expect(run("script-src 'none'; script-src-elem 'nonce-e'")).toEqual({ allowed: true, nonce: "e" });
    // two policies, one nonce: fine
    expect(run("script-src 'nonce-a'", "default-src 'self'")).toEqual({ allowed: true, nonce: "a" });
    expect(run("script-src 'nonce-a', script-src 'nonce-a' 'strict-dynamic'")).toEqual({ allowed: true, nonce: "a" });
  });

  it("the page's own origin by 'self', *, scheme or host source", () => {
    for (const p of ["script-src 'self'", "script-src *", "script-src http:", "script-src localhost:5173", "script-src http://localhost:*", "script-src http://localhost:5173/@inspa/"]) {
      expect([p, run(p).allowed]).toEqual([p, true]);
    }
    for (const p of ["script-src https://cdn.example.com", "script-src localhost:3000", "script-src http://localhost:5173/other/"]) {
      expect([p, run(p).allowed]).toEqual([p, false]);
    }
  });

  it("blocked: 'strict-dynamic' without a nonce, hash only, 'none', different nonces", () => {
    expect(run("script-src 'self' 'strict-dynamic' 'sha256-x='")).toMatchObject({ allowed: false, directive: "script-src" });
    expect(run("script-src 'sha256-abc='")).toMatchObject({ allowed: false, why: "it allows scripts only by hash" });
    expect(run("default-src 'none'")).toMatchObject({ allowed: false, directive: "default-src" });
    expect(run("script-src 'nonce-a'", "script-src 'nonce-b'")).toMatchObject({ allowed: false, fix: "use the same nonce in every enforced policy" });
  });

  it("parses several policies in one header, and the first of a repeated directive", () => {
    expect(policiesOf(["script-src 'self'; script-src 'none', img-src *"]).map((p) => Object.fromEntries(p))).toEqual([
      { "script-src": ["'self'"] },
      { "img-src": ["*"] },
    ]);
  });
});
