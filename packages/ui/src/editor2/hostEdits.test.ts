// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureOffer, fromData, textRefusal } from "./hostEdits.js";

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
      "GET /api/fixtures": { name: "default", fixtures: [{}] },
      "GET /api/config": { root: "/p" },
    });
    const offer = await fixtureOffer("s1", document);
    expect(offer?.label).toBe("Open the fixture");
    expect(await offer!.run()).toBe("Opened inspa/fixtures/sample.json in your code editor");
    expect(open).toHaveBeenCalledWith("vscode://file//p/inspa/fixtures/sample.json", "_self");
  });

  it("opens this run's recorded fixtures when the frame isn't on the sample", async () => {
    const { open } = routes({
      "GET /api/fixtures/sample": { active: false, exists: true },
      "GET /api/fixtures": { name: "default", fixtures: [{}] },
      "GET /api/config": { root: "/p" },
    });
    const offer = await fixtureOffer("s1", document);
    await offer!.run();
    expect(open).toHaveBeenCalledWith("vscode://file//p/inspa/fixtures/default.json", "_self");
  });

  it("with no fixture yet, offers Fill with sample data, which makes one", async () => {
    const { calls } = routes({
      "GET /api/fixtures/sample": { active: false, exists: false },
      "GET /api/fixtures": { name: "default", fixtures: [] },
      "POST /api/fixtures/sample": { ok: true, active: false },
    });
    const offer = await fixtureOffer("s1", document);
    expect(offer?.label).toBe("Fill with sample data");
    expect(await offer!.run()).toBe("Sample data saved in inspa/fixtures/sample.json");
    expect(calls).toContain("POST /api/fixtures/sample");
  });

  it("offers nothing when the daemon has no fixtures routes", async () => {
    routes({});
    expect(await fixtureOffer("s1", document)).toBeNull();
  });
});
