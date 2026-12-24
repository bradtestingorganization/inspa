import { describe, expect, it } from "vitest";
import { reportText, reportTitle, reportUrl, takesReports, withoutHome } from "./report.js";

const answer = (status: number, body: unknown = {}) => (() => Promise.resolve(new Response(JSON.stringify(body), { status }))) as typeof fetch;

describe("a problem report", () => {
  it("is what the person wrote, with only the parts they left in", () => {
    expect(reportText({ message: " The page is blank \n", about: null, printed: null })).toBe("The page is blank");
    expect(reportText({ message: "Blank", about: "Inspa 1.0", printed: "Error: x\n  at y" })).toBe(
      "Blank\n\nAbout this computer:\nInspa 1.0\n\nWhat the app printed:\n\n    Error: x\n      at y",
    );
  });

  it("puts the same words in the address", () => {
    const r = { message: "Blank & broken\nmore", about: "Inspa 1.0", printed: null };
    const url = new URL(reportUrl(r));
    expect(url.searchParams.get("title")).toBe("Blank & broken");
    expect(url.searchParams.get("body")).toBe(reportText(r));
  });

  it("fits in an address: the app's oldest lines go first, then the end of a very long message", () => {
    const lines = Array.from({ length: 400 }, (_, i) => `line ${i} of what it printed`).join("\n");
    const long = { message: "It broke", about: "Inspa 1.0", printed: lines };
    expect(reportUrl(long).length).toBeLessThanOrEqual(7500);
    expect(reportText(long)).toContain("line 399");
    expect(reportText(long)).not.toContain("line 0 ");
    const wordy = { message: "é😀".repeat(3000), about: "Inspa 1.0", printed: null };
    expect(reportUrl(wordy).length).toBeLessThanOrEqual(7500);
    expect(reportText(wordy)).toContain("Inspa 1.0");
  });

  it("keeps a title short and leaves the person's name out of paths", () => {
    expect(reportTitle("x".repeat(200))).toHaveLength(80);
    expect(withoutHome("at /Users/ana/code/app.ts:3 and C:\\Users\\Ana\\code and /home/ana: no")).toBe("at ~/code/app.ts:3 and ~\\code and ~: no");
  });

  it("knows when nobody can open the page reports go to", async () => {
    expect(await takesReports(answer(404))).toBe(false);
    expect(await takesReports(answer(200, { has_issues: false }))).toBe(false);
    expect(await takesReports(answer(200, { has_issues: true }))).toBe(true);
    expect(await takesReports(answer(403))).toBe(true);
    expect(await takesReports((() => Promise.reject(new Error("offline"))) as typeof fetch)).toBe(true);
  });
});
