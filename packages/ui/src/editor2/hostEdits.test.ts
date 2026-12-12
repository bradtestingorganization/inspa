// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureOffer, fromData, localeWhere, textRefusal } from "./hostEdits.js";

describe("text refusals in the new editor (OV-9)", () => {
  it("says text rendered from data comes from data", () => {
    const msg = textRefusal({ reason: "untraced", expr: "formatAmount(inv.amountCents)", message: "Inspa can't find a literal for this text" });
    expect(msg).toMatch(/^This comes from data/);
    expect(msg).toContain("{formatAmount(inv.amountCents)}");
  });

  it("keeps the daemon's message for every other refusal", () => {
    expect(textRefusal({ reason: "ambiguous", message: "Written in two places" })).toBe("Written in two places");
    expect(textRefusal({ reason: "mixed", message: "Mixed text" })).toBe("Mixed text");
  });

  it("never calls locale text data", () => {
    for (const expr of ['t("delete")', 'i18n.t("a.b")', "intl.formatMessage({ id: 'x' })", '$t("hi")']) {
      expect(fromData({ reason: "untraced", expr })).toBe(false);
      expect(textRefusal({ reason: "untraced", expr, message: "From the locale" })).toBe("From the locale");
    }
    expect(fromData({ reason: "untraced", expr: "r.id" })).toBe(true);
    expect(fromData({ reason: "untraced" })).toBe(true);
    expect(fromData({ reason: "ambiguous", expr: "r.id" })).toBe(false);
  });
});

describe("translated text names its string (OV-9, #1005)", () => {
  it("names the locale file and key for locale text, and nothing for other text", () => {
    const base = { editable: true as const, text: "Invoices", src: "Page.tsx:3:5" };
    expect(localeWhere({ ...base, kind: "locale", file: "src/locales/en.json", via: "invoices.title" })).toBe("src/locales/en.json · invoices.title");
    expect(localeWhere({ ...base, kind: "locale", file: "src/locales/en.json" })).toBe("src/locales/en.json");
    expect(localeWhere({ ...base, kind: "prop", file: "src/Page.tsx", via: "<PageHeader title>" })).toBeNull();
    expect(localeWhere({ editable: false, reason: "untraced", message: "no" })).toBeNull();
  });
});

describe("text from data offers the fixture (OV-9)", () => {
  const routes = (answers: Record<string, unknown>) => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      const key = `${init?.method ?? "GET"} ${url}`;
      if (!(key in answers)) return new Response("{}", { status: 404 });
      return new Response(JSON.stringify(answers[key]), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const open = vi.fn();
    vi.stubGlobal("open", open);
    return { calls, open };
  };
  afterEach(() => vi.unstubAllGlobals());

  it("opens the sample the frame answers from", async () => {
    const { open } = routes({
      "GET /api/fixtures/sample": { active: true, exists: true },
      "GET /api/config": { root: "/p" },
    });
    const offer = await fixtureOffer("s1", document);
    expect(offer?.label).toBe("Open the fixture");
    expect(await offer!.run()).toBe("Opened inspa/fixtures/sample.json in your code editor");
    expect(open).toHaveBeenCalledWith("vscode://file//p/inspa/fixtures/sample.json", "_self");
  });

  it("never offers to open a file the frame isn't answered from", async () => {
    routes({ "GET /api/fixtures/sample": { active: false, exists: true }, "GET /api/fixtures": { name: "default", fixtures: [{}] } });
    expect((await fixtureOffer("s1", document))?.label).toBe("Fill with sample data");
  });

  it("Fill with sample data makes the sample and the frame shows it, through the proxy", async () => {
    const { calls } = routes({
      "GET /api/fixtures/sample": { active: false, exists: false },
      "POST /api/fixtures/sample": { ok: true, active: true },
    });
    const offer = await fixtureOffer("s1", document);
    expect(offer?.label).toBe("Fill with sample data");
    expect(await offer!.run()).toBe("This frame now shows sample data from inspa/fixtures/sample.json");
    expect(calls).toContain("POST /api/fixtures/sample");
  });

  it("without the proxy, Fill says plainly that the frame still shows the app's own data", async () => {
    routes({ "GET /api/fixtures/sample": { active: false, exists: false }, "POST /api/fixtures/sample": { ok: true, active: false } });
    const offer = await fixtureOffer("s1", document);
    expect(await offer!.run()).toMatch(/^Sample data saved in inspa\/fixtures\/sample\.json, but this frame still shows your app's own data/);
  });

  it("Fill's refusal is the daemon's words", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? new Response(JSON.stringify({ ok: false, error: "Nothing recorded" }), { status: 422 })
          : new Response(JSON.stringify({ active: false }), { status: 200 }),
      ),
    );
    const offer = await fixtureOffer("s1", document);
    await expect(offer!.run()).rejects.toThrow("Nothing recorded");
  });

  it("offers nothing when the daemon has no fixtures routes", async () => {
    routes({});
    expect(await fixtureOffer("s1", document)).toBeNull();
  });
});
