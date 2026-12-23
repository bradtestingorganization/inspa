// @vitest-environment jsdom
import { sampleData, setSampleData, takeSampleReport } from "@inspa/editor";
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

describe("text from data offers its data (OV-9)", () => {
  const page = (report: object) => {
    document.body.innerHTML = '<div data-frame="s1"><iframe></iframe></div>';
    takeSampleReport({ type: "inspa:sample", on: false, failed: [], used: [], ok: 0, ...report }, document.querySelector("iframe")!.contentWindow);
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    setSampleData({ on: false, editing: null });
  });

  it("offers nothing on a page whose data works", () => {
    page({ ok: 3 });
    expect(fixtureOffer("s1", document)).toBeNull();
    page({ ok: 5, failed: ["/v1/flags"] });
    expect(fixtureOffer("s1", document)).toBeNull();
  });

  it("fills a page that is missing its data, or gives the daemon's words", async () => {
    page({ failed: ["/v1/customers"] });
    const answer = vi.fn(async () => new Response(JSON.stringify({ ok: true, on: true }), { status: 200 }));
    vi.stubGlobal("fetch", answer);
    const offer = fixtureOffer("s1", document)!;
    expect(offer.label).toBe("Fill with sample data");
    await offer.run();
    expect(answer).toHaveBeenCalledWith("/api/fixtures/sample", expect.objectContaining({ method: "POST" }));
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ ok: false, error: "Couldn't read it" }), { status: 500 }));
    await expect(offer.run()).rejects.toThrow("Couldn't read it");
  });

  it("opens sample data to change it", async () => {
    setSampleData({ on: true });
    page({ on: true, used: ["/v1/customers"] });
    const offer = fixtureOffer("s1", document)!;
    expect(offer.label).toBe("Change sample data");
    await offer.run();
    expect(sampleData().editing).toEqual(["/v1/customers"]);
  });
});
