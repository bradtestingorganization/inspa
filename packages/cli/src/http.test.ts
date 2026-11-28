import { createServer, request, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { BAD_JSON_MESSAGE, BadJsonError, BodyTooLargeError, bodyErrorStatus, parseJsonText, readBody, readJsonBody, sendJson } from "./http.js";
import { fakeSecret } from "../test-secrets.js";

/** A fake request whose body arrives as exactly these Buffer chunks. */
const fakeReq = (chunks: Buffer[]) => Readable.from(chunks, { objectMode: false }) as unknown as IncomingMessage;

describe("readBody / readJsonBody (#956)", () => {
  it("decodes a multi-byte character split across two chunks intact", async () => {
    const bytes = Buffer.from(JSON.stringify({ replace: "Café 日本 🎉" }), "utf8");
    // Split inside "é" (2 bytes), inside "日" (3 bytes) and inside the emoji (4 bytes).
    const e = bytes.indexOf(Buffer.from("é")) + 1;
    const ri = bytes.indexOf(Buffer.from("日")) + 2;
    const em = bytes.indexOf(Buffer.from("🎉")) + 3;
    const chunks = [bytes.subarray(0, e), bytes.subarray(e, ri), bytes.subarray(ri, em), bytes.subarray(em)];
    const body = (await readJsonBody(fakeReq(chunks), { maxBytes: 1024 })) as { replace: string };
    expect(body.replace).toBe("Café 日本 🎉");
    expect(body.replace).not.toContain("�");
  });

  it("counts bytes, not characters: under the limit in characters but over it in bytes is too large", async () => {
    const text = "é".repeat(60); // 60 characters, 120 bytes
    expect(text.length).toBeLessThan(100);
    await expect(readBody(fakeReq([Buffer.from(text, "utf8")]), { maxBytes: 100 })).rejects.toBeInstanceOf(BodyTooLargeError);
    await expect(readBody(fakeReq([Buffer.from(text, "utf8")]), { maxBytes: 120 })).resolves.toBe(text);
  });

  it("malformed JSON throws BadJsonError (400); empty body uses `empty` when given", async () => {
    const err = await readJsonBody(fakeReq([Buffer.from("{nope")]), { maxBytes: 100 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadJsonError);
    expect(bodyErrorStatus(err)).toBe(400);
    expect(bodyErrorStatus(new BodyTooLargeError(1))).toBe(413);
    expect(bodyErrorStatus(new Error("target is required"))).toBe(400);
    await expect(readJsonBody(fakeReq([]), { maxBytes: 100, empty: {} })).resolves.toEqual({});
    await expect(readJsonBody(fakeReq([]), { maxBytes: 100 })).rejects.toBeInstanceOf(BadJsonError);
  });
});

describe("malformed JSON never comes back in the error (#1572)", () => {
  const MARKER = fakeSecret("stripe-live", "QAPASTED_771a");
  it.each([`{"values":{"K":${MARKER}}}`, MARKER, `{"a":1}${MARKER}`, `{"k":"${MARKER}`])("%s", async (body) => {
    // What V8 says about this body does quote it: the reason the message can't be passed on.
    const v8 = (() => {
      try {
        return JSON.parse(body) as never;
      } catch (e) {
        return (e as Error).message;
      }
    })();
    if (body.startsWith('{"values"')) expect(v8).toContain(MARKER.slice(0, 10));
    for (const err of [await readJsonBody(fakeReq([Buffer.from(body)]), { maxBytes: 1000 }).catch((e: unknown) => e), (() => { try { return parseJsonText(body); } catch (e) { return e; } })()]) {
      expect(err).toBeInstanceOf(BadJsonError);
      const e = err as BadJsonError & { cause?: unknown };
      expect(e.message).toBe(BAD_JSON_MESSAGE);
      expect(e.cause).toBeUndefined();
      for (let i = 0; i + 4 <= MARKER.length; i++) expect(`${e.message}\n${e.stack}\n${JSON.stringify(e)}`).not.toContain(MARKER.slice(i, i + 4));
    }
  });
});

describe("over a real socket", () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

  const start = async () => {
    server = createServer((req, res) => {
      readJsonBody(req, { maxBytes: 64 })
        .then((body) => sendJson(res, 200, { ok: true, body }))
        .catch((e: unknown) => sendJson(res, bodyErrorStatus(e), { ok: false, error: (e as Error).message }));
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    return (server.address() as AddressInfo).port;
  };

  const post = (port: number, chunks: Buffer[]) =>
    new Promise<{ status: number; body: { ok: boolean; body?: unknown; error?: string } }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, method: "POST", path: "/", headers: { "content-type": "application/json" } }, (res) => {
        const got: Buffer[] = [];
        res.on("data", (c: Buffer) => got.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(got).toString("utf8")) }));
      });
      req.on("error", reject);
      let i = 0;
      const next = () => {
        if (i < chunks.length) req.write(chunks[i++], () => setTimeout(next, 5));
        else req.end();
      };
      next();
    });

  it("answers 413 to a body over the byte limit, 400 to malformed JSON, and keeps split characters intact", async () => {
    const port = await start();
    const big = await post(port, [Buffer.from(JSON.stringify({ t: "€".repeat(30) }), "utf8")]); // ~40 chars, ~100 bytes
    expect(big.status).toBe(413);
    expect(big.body).toMatchObject({ ok: false, error: "Request body is too large" });

    const bad = await post(port, [Buffer.from("{oops")]);
    expect(bad.status).toBe(400);

    const bytes = Buffer.from(JSON.stringify({ t: "né" }), "utf8");
    const cut = bytes.indexOf(Buffer.from("é")) + 1;
    const good = await post(port, [bytes.subarray(0, cut), bytes.subarray(cut)]);
    expect(good).toEqual({ status: 200, body: { ok: true, body: { t: "né" } } });
  });
});
