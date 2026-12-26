import { expect, it } from "vitest";
import { partOf, stepLines } from "./steps.js";

it("names a file as the part of the app it is", () => {
  expect(partOf("src/billing/InvoicesPage.tsx")).toBe("the Invoices page");
  expect(partOf("src/components/ui/StatusPill.tsx")).toBe("the status pill");
  expect(partOf("src/routes/_authenticated/settings/index.tsx")).toBe("the Settings page");
  expect(partOf("app/(shop)/orders/[id]/page.tsx")).toBe("the Orders page");
  expect(partOf("app/page.tsx")).toBe("the home page");
  expect(partOf("app/layout.tsx")).toBe("what every page shares");
  expect(partOf("src/tokens.css")).toBe("the colors and styles");
  expect(partOf("package.json")).toBe("how the project is set up");
  expect(partOf("inspa/drafts/send-a-reminder/A.tsx")).toBe("the prototype");
  expect(partOf("inspa/drafts/send-a-reminder/prototype.json")).toBe("the prototype");
  expect(partOf("src/lib/sort.ts")).toBe("how it works");
});

it("says a run of steps in a few lines with no file, tool or command names", () => {
  const steps = [
    "Glob src/**/*.tsx",
    "Read src/billing/InvoicesPage.tsx",
    "Read src/billing/InvoicesPage.tsx",
    "Grep overdue",
    "Read src/ui/StatusPill.tsx",
    "Edited src/ui/StatusPill.tsx",
    "Run npx tsc --noEmit",
  ].map((activity) => ({ at: "", activity }));
  expect(stepLines(steps).map((l) => l.text)).toEqual(["Looked at the Invoices page and the status pill", "Changed the status pill", "Ran a quick check"]);
  expect(stepLines(steps.slice(0, 6), true).at(-1)!.text).toBe("Changing the status pill");
  expect(stepLines([{ at: "", activity: "Grep" }], true)[0]!.text).toBe("Looking at your app");
  // An added MCP server, as Claude Code and as Codex name it.
  const servers = ["mcp__my_our_notes__search_pages", "my_linear: list_issues"].map((activity) => ({ at: "", activity }));
  expect(stepLines(servers)).toEqual([{ kind: "use", text: "Used Our notes and Linear" }]);
});

it("names the saved context it read, whether from its own folder or by its full path", () => {
  const steps = [
    "Read .inspa/context/Kickoff call.transcript.md",
    "Read /work/shop/.inspa/context/this-design/Tour.mp4.frames.jpg",
    "Edited src/ui/Pill.tsx",
  ].map((activity) => ({ at: "", activity }));
  expect(stepLines(steps).map((l) => l.text)).toEqual(["Read Kickoff call and Tour from your context", "Changed the pill"]);
  expect(stepLines(steps.slice(0, 1), true)).toEqual([{ kind: "read", text: "Reading Kickoff call from your context" }]);
});
