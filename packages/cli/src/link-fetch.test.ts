/**
 * #1750: the link fetch's private-address filter holds for every IPv6 spelling of a private IPv4 address, and the
 * request connects only to the address that was checked (no DNS rebinding between the check and the connect).
 * No test touches the network: names resolve through a stub, and the only server is a loopback fixture.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fetchLinkPage, isPrivateAddress, type LinkLookup, parseIPv6 } from "./link-fetch.js";

/** The hex form `URL` normalises an IPv6 literal to, brackets stripped (what `fetchLinkPage` actually checks). */
const normalised = (ip: string) => new URL(`http://[${ip}]/`).hostname.replace(/^\[|\]$/g, "");

// Private and loopback IPv4 addresses, each carried inside IPv6 in every way the ticket names.
const EMBEDDED_PRIVATE = [
  "::ffff:127.0.0.1", // mapped, dotted
  "::ffff:7f00:1", // mapped, hex
  "::ffff:10.0.0.1",
  "::ffff:a9fe:a9fe", // mapped 169.254.169.254 (cloud metadata)
  "::ffff:0:127.0.0.1", // translated
  "::127.0.0.1", // compatible, dotted
  "::7f00:1", // compatible, hex
  "::c0a8:1", // compatible 192.168.0.1
  "64:ff9b::127.0.0.1", // NAT64, dotted
  "64:ff9b::7f00:1", // NAT64, hex
  "64:ff9b::a00:1", // NAT64 10.0.0.1
  "64:ff9b:1::1", // local-use NAT64
  "2002:7f00:1::", // 6to4 127.0.0.1
  "2002:c0a8:101::1", // 6to4 192.168.1.1
  "2002:a9fe:a9fe::", // 6to4 169.254.169.254
  "2001:0:4136:e378:8000:63bf:80ff:fffe", // Teredo (client 127.0.0.1)
  "2001::1",
];

const OTHER_PRIVATE = ["::", "::1", "0:0:0:0:0:0:0:1", "fc00::1", "fd12:3456::1", "fe80::1", "fe80::1%eth0", "febf::1", "fec0::1", "ff02::1", "100::1"];

const PUBLIC = [
  "2606:4700:4700::1111",
  "2001:4860:4860::8888",
  "::ffff:93.184.216.34",
  "::ffff:5db8:d822",
  "64:ff9b::808:808",
  "2002:808:808::1",
  "93.184.216.34",
  "1.1.1.1",
];

describe("isPrivateAddress (#1750)", () => {
  it("is true for a private or loopback v4 address in every IPv6 embedding, literal and URL-normalised", () => {
    for (const ip of EMBEDDED_PRIVATE) {
      expect(isPrivateAddress(ip), ip).toBe(true);
      expect(isPrivateAddress(normalised(ip)), `${ip} as ${normalised(ip)}`).toBe(true);
    }
    // The ticket's case: URL turns the dotted mapped form into hex groups, which the old regex classed as public.
    expect(normalised("::ffff:127.0.0.1")).toBe("::ffff:7f00:1");
  });

  it("is true for loopback, unspecified, unique-local, link-local, site-local, multicast and discard v6", () => {
    for (const ip of OTHER_PRIVATE) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of OTHER_PRIVATE.filter((i) => !i.includes("%"))) expect(isPrivateAddress(normalised(ip)), ip).toBe(true);
  });

  it("is false for public addresses, embedded ones included, and true for anything that isn't an IP", () => {
    for (const ip of PUBLIC) expect(isPrivateAddress(ip), ip).toBe(false);
    for (const s of ["", "localhost", "example.com", "1::2::3", "::ffff:999.0.0.1"]) expect(isPrivateAddress(s), s).toBe(true);
  });

  it("parses IPv6 into eight groups", () => {
    expect(parseIPv6("::ffff:127.0.0.1")).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]);
    expect(parseIPv6("2001:db8::1")).toEqual([0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]);
    expect(parseIPv6("1:2:3:4:5:6:7:8")).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(parseIPv6("1.2.3.4")).toBeNull();
  });
});

let server: Server;
let port: number;
let hits: { url: string; host: string }[] = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    hits.push({ url: req.url ?? "", host: req.headers.host ?? "" });
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname === "/brief") return void res.writeHead(200, { "content-type": "text/html" }).end("<title>Brief</title><p>Calm invoices.</p>");
    if (u.pathname === "/gz")
      return void res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" }).end(gzipSync("Calm invoices, zipped."));
    if (u.pathname === "/gz-stall")
      return void res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" }).write(gzipSync("x".repeat(5000)).subarray(0, 10));
    if (u.pathname === "/stall") return void res.writeHead(200, { "content-type": "text/plain" }).write("first chunk, then nothing");
    if (u.pathname === "/go") return void res.writeHead(302, { location: u.searchParams.get("to") ?? "/" }).end();
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections();
  return new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  hits = [];
});

/** A resolver that answers each call with the next list (the last one repeats), counting the calls. */
function stubLookup(...answers: string[][]): LinkLookup & { calls: number } {
  const fn = Object.assign(
    async () => {
      const list = answers[Math.min(fn.calls, answers.length - 1)] ?? [];
      fn.calls++;
      return list.map((address) => ({ address, family: address.includes(":") ? (6 as const) : (4 as const) }));
    },
    { calls: 0 },
  );
  return fn;
}

describe("fetchLinkPage pins the connection to the checked address (#1750)", () => {
  it("connects to the address the stub resolved, with the name kept in the Host header", async () => {
    // Positive control: the request goes through the injected resolver (system DNS can't resolve this name at all).
    const name = `rebind.test:${port}`;
    const look = stubLookup(["127.0.0.1"]);
    const page = await fetchLinkPage(`http://${name}/brief`, { allowHosts: [name], lookup: look });
    expect(page).toMatchObject({ ok: true, title: "Brief" });
    expect(look.calls).toBe(1);
    expect(hits).toEqual([{ url: "/brief", host: name }]);
  });

  it("never connects to loopback when the name answers public on the check and loopback after", async () => {
    // 203.0.113.5 (TEST-NET-3) is public to the filter but routes nowhere, so the pinned connect just times out.
    const look = stubLookup(["203.0.113.5"], ["127.0.0.1"]);
    const page = await fetchLinkPage(`http://rebind.test:${port}/brief`, { lookup: look, timeoutMs: 400 });
    expect(page.ok).toBe(false);
    expect(look.calls).toBe(1);
    expect(hits).toEqual([]);
  });

  it("refuses a name with any private address among its answers, hex-mapped loopback included", async () => {
    for (const answer of [["::ffff:7f00:1"], ["93.184.216.34", "10.0.0.1"], ["64:ff9b::7f00:1"], []]) {
      const look = stubLookup(answer);
      expect(await fetchLinkPage(`http://rebind.test:${port}/brief`, { lookup: look }), answer.join(",")).toEqual({ ok: false, reason: "blocked" });
    }
    expect(hits).toEqual([]);
  });

  it("refuses a redirect to any embedded private address, or to a name that resolves to one", async () => {
    const start = `127.0.0.1:${port}`;
    const targets = [
      ...EMBEDDED_PRIVATE.map((ip) => `http://[${ip}]:${port}/brief`),
      `http://[::1]:${port}/brief`,
      `http://[fe80::1]:${port}/brief`,
      `http://rebind.test:${port}/brief`,
    ];
    for (const to of targets) {
      hits = [];
      const look = stubLookup(["::ffff:127.0.0.1"]);
      const page = await fetchLinkPage(`http://${start}/go?to=${encodeURIComponent(to)}`, { allowHosts: [start], lookup: look });
      expect(page, to).toEqual({ ok: false, reason: "blocked" });
      expect(
        hits.map((h) => h.url.split("?")[0]),
        to,
      ).toEqual(["/go"]);
    }
  });
});

describe("fetchLinkPage reads the body without fetch (#1750)", () => {
  const allow = () => ({ allowHosts: [`127.0.0.1:${port}`] });
  it("decodes a gzipped body a server sends despite accept-encoding: identity", async () => {
    expect(await fetchLinkPage(`http://127.0.0.1:${port}/gz`, allow())).toMatchObject({ ok: true, text: "Calm invoices, zipped." });
  });

  it("times out on a body that stalls part way, compressed or not", async () => {
    for (const path of ["/gz-stall", "/stall"]) {
      expect(await fetchLinkPage(`http://127.0.0.1:${port}${path}`, { ...allow(), timeoutMs: 300 }), path).toEqual({ ok: false, reason: "timeout" });
    }
  });
});
