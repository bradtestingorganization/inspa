import { describe, expect, it } from "vitest";
import {
  fixtureBodyText,
  fixtureUrlKey,
  harToFixtures,
  isTokenShaped,
  matchFixture,
  mergeFixtures,
  parseFixturesFile,
  REDACTED,
  serializeFixturesFile,
  type Fixture,
  type Har,
  type HarEntry,
} from "./fixtures.js";

/** Credential-shaped values are built at run time (CLAUDE.md: never commit a literal shaped like one). */
const fakeJwt = () => ["eyJ" + "hbGciOiJIUzI1NiJ9", "eyJ" + "zdWIiOiIxMjM0NTY3ODkwIn0", "c2lnbmF0dXJlLXBhcnQtb2YtdGhlLXRva2Vu"].join(".");
const fakeStripe = () => ["sk", "live", "A1b2C3d4E5f6G7h8I9j0K1l2"].join("_");
const fakeOpaque = () => "Zx9" + "Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0LmNb";
const fakeGoogleKey = () => "AI" + "za" + "Sy" + "B1c2D3e4F5g6H7i8J9k0L1m2N3o4P5q";
const fakeGitlab = () => ["gl" + "pat", "Ab12Cd34Ef56Gh78Ij90"].join("-");
const fakeNpm = () => ["np" + "m", "Ab12Cd34Ef56Gh78Ij90Kl12Mn34Op56Qr78"].join("_");
const fakeAwsSignature = () => "9f86d081884c7d65" + "9a2feaa0c55ad015" + "a3bf4f1b2b0b822c" + "d15d6c15b0f00a08";

const ORIGIN = "https://staging.ledgerly.test";

function entry(method: string, url: string, mimeType: string, text: string, extra: Partial<HarEntry> & { headers?: { name: string; value: string }[]; status?: number } = {}): HarEntry {
  return {
    startedDateTime: "2026-11-28T10:00:00.000Z",
    _resourceType: extra._resourceType,
    request: { method, url },
    response: {
      status: extra.status ?? 200,
      headers: extra.headers ?? [{ name: "Content-Type", value: mimeType }],
      content: { mimeType, text },
    },
  };
}

function sampleHar(): Har {
  return {
    log: {
      entries: [
        entry("GET", `${ORIGIN}/invoices`, "text/html", "<!doctype html><html></html>", { _resourceType: "document" }),
        entry("GET", `${ORIGIN}/assets/app.js`, "text/javascript", "console.log(1)", { _resourceType: "script" }),
        entry("GET", `${ORIGIN}/api/invoices?status=open&page=1`, "application/json", JSON.stringify({ invoices: [{ id: "inv_1", total: 120 }] }), {
          _resourceType: "fetch",
          headers: [
            { name: "Content-Type", value: "application/json; charset=utf-8" },
            { name: "Set-Cookie", value: "sid=abc; HttpOnly" },
            { name: "Authorization", value: "Bearer whatever-it-is" },
            { name: "X-Request-Id", value: "r-1" },
          ],
        }),
        entry("GET", `${ORIGIN}/api/me`, "application/json", JSON.stringify({ name: "Ada", session: { accessToken: fakeJwt(), note: fakeStripe(), id: "u_42" } }), { _resourceType: "xhr" }),
        // The duplicate: same method + path + query in another order. The later one wins.
        entry("GET", `${ORIGIN}/api/invoices?page=1&status=open`, "application/json", JSON.stringify({ invoices: [{ id: "inv_1", total: 125 }] }), { _resourceType: "fetch" }),
        // Another origin (analytics), a stylesheet and an image: dropped.
        entry("POST", "https://analytics.example.test/collect", "application/json", "{}", { _resourceType: "fetch" }),
        entry("GET", `${ORIGIN}/assets/app.css`, "text/css", "body{}", { _resourceType: "stylesheet" }),
        entry("GET", `${ORIGIN}/logo.png`, "image/png", "", { _resourceType: "image" }),
      ],
    },
  };
}

describe("harToFixtures", () => {
  it("keeps the two same-origin JSON API calls, deduped, and nothing else", () => {
    const fixtures = harToFixtures(sampleHar());
    expect(fixtures.map((f) => `${f.method} ${f.urlPattern}`)).toEqual(["GET /api/invoices?page=1&status=open", "GET /api/me"]);
    expect(fixtures[0]!.body).toEqual({ invoices: [{ id: "inv_1", total: 125 }] });
    expect(fixtures[0]!.status).toBe(200);
    expect(fixtures[0]!.from).toBe(ORIGIN);
    expect(fixtures[0]!.recordedAt).toBe("2026-11-28T10:00:00.000Z");
  });

  it("keeps content-type as the only header: no authorization, no set-cookie", () => {
    const fixtures = harToFixtures(sampleHar());
    for (const f of fixtures) expect(Object.keys(f.headers)).toEqual(["content-type"]);
    const text = JSON.stringify(fixtures).toLowerCase();
    expect(text).not.toContain("set-cookie");
    expect(text).not.toContain("authorization");
    expect(text).not.toContain("sid=abc");
  });

  it("redacts token-shaped values in bodies and keeps ordinary ones", () => {
    const me = harToFixtures(sampleHar()).find((f) => f.urlPattern === "/api/me")!;
    expect(me.body).toEqual({ name: "Ada", session: { accessToken: REDACTED, note: REDACTED, id: "u_42" } });
    expect(JSON.stringify(me)).not.toContain(fakeJwt());
    expect(JSON.stringify(me)).not.toContain(fakeStripe());
  });

  it("redacts strings under secret-named keys, and opaque mixed-case tokens anywhere", () => {
    const har: Har = { log: { entries: [entry("GET", `${ORIGIN}/api/keys`, "application/json", JSON.stringify({ password: "hunter2", list: [fakeOpaque(), "plain words"], uuid: "3f2b8c1e-6d4a-4b7e-9c1d-2a3b4c5d6e7f" }))] } };
    const [keys] = harToFixtures(har, { origin: ORIGIN });
    expect(keys!.body).toEqual({ password: REDACTED, list: [REDACTED, "plain words"], uuid: "3f2b8c1e-6d4a-4b7e-9c1d-2a3b4c5d6e7f" });
  });

  it("redacts credentials inside longer JSON strings: a note, an Authorization line, signed URLs", () => {
    const body = {
      note: `use ${fakeStripe()} to call the API`,
      header: `Authorization: Bearer ${fakeJwt()}`,
      image: `https://cdn.ledgerly.test/a.png?token=${fakeJwt()}&w=200`,
      s3: `https://bucket.s3.test/inv.pdf?X-Amz-Expires=300&X-Amz-Signature=${fakeAwsSignature()}`,
      path: `https://app.ledgerly.test/reset/${fakeOpaque()}/done`,
      deploy: `npm token ${fakeNpm()} and ${fakeGitlab()}`,
      plain: "Invoice INV-2041 for Acme, due 2026-12-01",
      picture: "https://cdn.ledgerly.test/Images/Product42-Large.png?w=200",
    };
    const har: Har = { log: { entries: [entry("GET", `${ORIGIN}/api/notes`, "application/json", JSON.stringify(body))] } };
    const [notes] = harToFixtures(har, { origin: ORIGIN });
    const text = JSON.stringify(notes);
    for (const secret of [fakeStripe(), fakeJwt(), fakeAwsSignature(), fakeOpaque(), fakeNpm(), fakeGitlab()]) expect(text).not.toContain(secret);
    expect(notes!.body).toEqual({
      note: `use ${REDACTED} to call the API`,
      header: `Authorization: Bearer ${REDACTED}`,
      image: `https://cdn.ledgerly.test/a.png?token=${REDACTED}&w=200`,
      s3: `https://bucket.s3.test/inv.pdf?X-Amz-Expires=300&X-Amz-Signature=${REDACTED}`,
      path: `https://app.ledgerly.test/reset/${REDACTED}/done`,
      deploy: `npm token ${REDACTED} and ${REDACTED}`,
      plain: body.plain,
      picture: body.picture,
    });
  });

  it("redacts short values under camelCase secret keys", () => {
    const har: Har = { log: { entries: [entry("GET", `${ORIGIN}/api/s`, "application/json", JSON.stringify({ sessionToken: "abc123", secretKey: "s3", tokenCount: "12", author: "Ada" }))] } };
    const [s] = harToFixtures(har, { origin: ORIGIN });
    expect(s!.body).toEqual({ sessionToken: REDACTED, secretKey: REDACTED, tokenCount: "12", author: "Ada" });
  });

  it("redacts credentials in the request URL, and replay still matches the request", () => {
    const har: Har = {
      log: {
        entries: [
          entry("GET", `${ORIGIN}/api/me?access_token=${fakeJwt()}`, "application/json", JSON.stringify({ name: "Ada" })),
          entry("GET", `${ORIGIN}/api/maps?key=${fakeGoogleKey()}&q=paris`, "application/json", JSON.stringify({ lat: 48.8 })),
          entry("GET", `${ORIGIN}/api/share/${fakeOpaque()}`, "application/json", JSON.stringify({ shared: true })),
        ],
      },
    };
    const fixtures = harToFixtures(har, { origin: ORIGIN });
    const text = serializeFixturesFile("staging", fixtures);
    for (const secret of [fakeJwt(), fakeGoogleKey(), fakeOpaque()]) expect(text).not.toContain(secret);
    expect(fixtures.map((f) => f.urlPattern)).toEqual([
      `/api/me?access_token=${encodeURIComponent(REDACTED).replace(/%20/g, "+")}`,
      `/api/maps?key=${encodeURIComponent(REDACTED).replace(/%20/g, "+")}&q=paris`,
      `/api/share/${encodeURIComponent(REDACTED)}`,
    ]);
    // The same requests, with the token they carried, find their fixtures; so does a fresh token.
    expect(matchFixture(fixtures, { method: "GET", url: `/api/me?access_token=${fakeJwt()}` })?.body).toEqual({ name: "Ada" });
    expect(matchFixture(fixtures, { method: "GET", url: `/api/me?access_token=${fakeOpaque()}` })?.body).toEqual({ name: "Ada" });
    expect(matchFixture(fixtures, { method: "GET", url: `/api/maps?q=paris&key=${fakeGoogleKey()}` })?.body).toEqual({ lat: 48.8 });
    expect(matchFixture(fixtures, { method: "GET", url: `${ORIGIN}/api/share/${fakeOpaque()}` })?.body).toEqual({ shared: true });
    expect(matchFixture(fixtures, { method: "GET", url: "/api/maps?q=rome&key=x" })).toBeUndefined();
    // A key is its own key, so a stored pattern normalises to itself.
    for (const f of fixtures) expect(fixtureUrlKey(f.urlPattern)).toBe(f.urlPattern);
  });

  it("matches a hand-written pattern that still holds a raw query value", () => {
    const hand: Fixture = { method: "GET", urlPattern: "/api/maps?key=abc&q=paris", status: 200, headers: {}, body: "ok", recordedAt: "2026-11-28T10:00:00.000Z", from: "hand" };
    expect(matchFixture([hand], { method: "GET", url: "/api/maps?q=paris&key=def" })?.body).toBe("ok");
  });

  it("redacts the same way in text bodies", () => {
    const har: Har = { log: { entries: [entry("GET", `${ORIGIN}/api/t`, "text/plain", `Authorization: Bearer ${fakeJwt()}\nsee /a.png?sig=abc123`, { _resourceType: "fetch" })] } };
    const [t] = harToFixtures(har, { origin: ORIGIN });
    expect(t!.body).toBe(`Authorization: Bearer ${REDACTED}\nsee /a.png?sig=${REDACTED}`);
  });

  it("decodes base64 bodies, keeps text answers to fetch, and skips 204, 304 and failed entries", () => {
    const b64 = Buffer.from(JSON.stringify({ ok: true })).toString("base64");
    const har: Har = {
      log: {
        entries: [
          { request: { method: "GET", url: `${ORIGIN}/api/b64` }, response: { status: 200, content: { mimeType: "application/json", text: b64, encoding: "base64" } } },
          entry("GET", `${ORIGIN}/api/plain`, "text/plain", "pong", { _resourceType: "fetch" }),
          entry("GET", `${ORIGIN}/api/none`, "application/json", "", { status: 204 }),
          entry("GET", `${ORIGIN}/api/cached`, "application/json", "", { status: 304 }),
          entry("GET", `${ORIGIN}/api/failed`, "application/json", "", { status: 0 }),
          entry("GET", `${ORIGIN}/readme.txt`, "text/plain", "not an API call", { _resourceType: "other" }),
        ],
      },
    };
    const fixtures = harToFixtures(har, { origin: ORIGIN, from: "har:staging.har" });
    expect(fixtures.map((f) => f.urlPattern)).toEqual(["/api/b64", "/api/plain"]);
    expect(fixtures[0]!.body).toEqual({ ok: true });
    expect(fixtures[1]!.body).toBe("pong");
    expect(fixtures[1]!.from).toBe("har:staging.har");
  });

  it("returns nothing for a HAR without entries", () => {
    expect(harToFixtures({ log: { entries: [] } })).toEqual([]);
    expect(harToFixtures({} as Har)).toEqual([]);
  });
});

describe("matchFixture", () => {
  const fixtures = harToFixtures(sampleHar());

  it("matches on method + path + sorted query", () => {
    expect(matchFixture(fixtures, { method: "GET", url: "/api/invoices?status=open&page=1" })?.urlPattern).toBe("/api/invoices?page=1&status=open");
    expect(matchFixture(fixtures, { method: "get", url: `${ORIGIN}/api/me#x` })?.urlPattern).toBe("/api/me");
    expect(matchFixture(fixtures, { method: "HEAD", url: "/api/me" })?.urlPattern).toBe("/api/me");
  });

  it("does not match another method, path or query", () => {
    expect(matchFixture(fixtures, { method: "POST", url: "/api/me" })).toBeUndefined();
    expect(matchFixture(fixtures, { method: "GET", url: "/api/invoices" })).toBeUndefined();
    expect(matchFixture(fixtures, { method: "GET", url: "/api/unknown" })).toBeUndefined();
  });
});

describe("fixture files", () => {
  it("round-trips through the file text and merges by method + URL", () => {
    const fixtures = harToFixtures(sampleHar());
    const text = serializeFixturesFile("staging", fixtures);
    expect(text.endsWith("\n")).toBe(true);
    expect(JSON.parse(text)).toMatchObject({ version: 1, name: "staging" });
    expect(parseFixturesFile(text)).toEqual(fixtures);
    expect(parseFixturesFile("not json")).toBeNull();

    const newer: Fixture = { ...fixtures[1]!, body: { name: "Grace" } };
    const merged = mergeFixtures(fixtures, [newer]);
    expect(merged).toHaveLength(2);
    expect(merged[1]!.body).toEqual({ name: "Grace" });
  });

  it("answers JSON bodies as JSON text and text bodies as they are", () => {
    const [invoices] = harToFixtures(sampleHar());
    expect(JSON.parse(fixtureBodyText(invoices!))).toEqual({ invoices: [{ id: "inv_1", total: 125 }] });
    expect(fixtureBodyText({ ...invoices!, headers: { "content-type": "text/plain" }, body: "pong" })).toBe("pong");
  });

  it("normalises URLs and spots token shapes", () => {
    expect(fixtureUrlKey("/a?b=2&a=1&a=0#h")).toBe("/a?a=0&a=1&b=2");
    expect(isTokenShaped(fakeJwt())).toBe(true);
    expect(isTokenShaped("Bearer " + fakeOpaque())).toBe(true);
    expect(isTokenShaped("Invoice INV-2041 for Acme")).toBe(false);
  });
});
