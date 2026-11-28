import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addNote } from "../session/notes.js";
import { checkpoint, createSession, undo, type Session } from "../session/session.js";
import { shotsDir } from "../session/shots.js";
import { buildReviewPacket, escapeHtml, pickShareSession, renderReviewHtml, ShareError } from "./packet.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

// A 1x1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

let root: string;
let s: Session;

function writeShots(n: number, sha: string, sides: { before?: boolean; after?: boolean; element?: boolean; skipped?: string }) {
  const dir = shotsDir(root, s.id);
  mkdirSync(dir, { recursive: true });
  const m: Record<string, unknown> = { n, sha, selector: "[data-x]" };
  for (const side of ["before", "after"] as const) {
    if (sides[side]) {
      writeFileSync(join(dir, `${n}-${side}-page.png`), PNG);
      const v: Record<string, string> = { page: `${n}-${side}-page.png`, at: "2026-11-09T10:00:00.000Z" };
      if (sides.element) {
        writeFileSync(join(dir, `${n}-${side}-element.png`), PNG);
        v.element = `${n}-${side}-element.png`;
      }
      m[side] = v;
    } else if (sides.skipped) {
      m[side] = { skipped: sides.skipped, at: "2026-11-09T10:00:00.000Z" };
    }
  }
  writeFileSync(join(dir, `${n}.json`), JSON.stringify(m));
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "inspa-share-"));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "T");
  writeFileSync(join(root, ".gitignore"), ".inspa/\n");
  writeFileSync(join(root, "App.tsx"), "export const App = () => <h1>Hi</h1>;\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "init");
  s = await createSession(root, { name: "Invoice <polish> & co" });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function step(prompt: string, extra: Partial<Parameters<typeof checkpoint>[1]> = {}) {
  writeFileSync(join(root, "App.tsx"), `export const App = () => <h1>${prompt.length}${Math.random()}</h1>;\n`);
  return checkpoint(s, { kind: "prompt", prompt, ...extra });
}

describe("review packet (#575)", () => {
  it("renders every step with prompt, element, summary, inlined shots and notes", async () => {
    const one = await step("Make the <b>header</b> stand out", {
      src: "src/App.tsx:1:30",
      component: "App",
      summary: "Header is yellow",
      route: "/invoices",
    });
    writeShots(1, one.sha, { before: true, after: true, element: true });
    const two = await step("give me 3 options", { kind: "variant", summary: "option B (Bold)", component: "Header" });
    writeShots(2, two.sha, { before: true, after: true });
    await addNote(s, { src: "src/App.tsx:1:30", component: "App", route: "/", text: "kept 16px <script>alert(1)</script>" });

    const p = await buildReviewPacket(s, { now: new Date("2026-11-09T12:00:00Z") });
    expect(p.steps).toBe(2);
    expect(p.shots).toBe(6);
    expect(p.notes).toBe(1);
    expect(p.bytes).toBe(Buffer.byteLength(p.html));
    const html = p.html;
    expect(html).toContain("Make the &#60;b&#62;header&#60;/b&#62; stand out");
    expect(html).toContain("Invoice &#60;polish&#62; &#38; co");
    expect(html).toContain("App · src/App.tsx:1:30");
    expect(html).toContain("Header is yellow");
    expect(html).toContain("/invoices");
    expect(html).toContain("Picked option");
    expect(html).toContain("option B (Bold)");
    expect(html).toContain("kept 16px &#60;script&#62;alert(1)&#60;/script&#62;");
    expect(html).not.toContain("<script>alert");
    expect(html.match(/src="data:image\/png;base64,/g)).toHaveLength(6);
    expect(html).toContain('data-show="before"');
    expect(html).toContain('aria-label="Open Step 1, after: element close-up full screen"');
    expect(html).not.toContain("This session has no screenshots");
    expect(html).toContain(".side[hidden]{display:none}");
  });

  it("shows every option of a variant step with its summary, the picked one marked (#671)", async () => {
    const one = await step("give me 3 options", { kind: "variant", summary: "option B (Bold)" });
    const dir = shotsDir(root, s.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "1-option-a.png"), PNG);
    writeFileSync(join(dir, "1-option-b.png"), PNG);
    writeFileSync(
      join(dir, "1.json"),
      JSON.stringify({
        n: 1,
        sha: one.sha,
        options: [
          { letter: "a", label: "Option A (Calm)", summary: "Soft <grey> header", page: "1-option-a.png" },
          { letter: "b", label: "Option B (Bold)", summary: "Big yellow header", picked: true, page: "1-option-b.png" },
          { letter: "c", label: "Option C", summary: "Outlined", skipped: "the screenshot browser wasn't set up yet" },
          { letter: "d", label: "Option D", page: "../../secret.png" },
        ],
      }),
    );
    const p = await buildReviewPacket(s);
    expect(p.shots).toBe(2);
    expect(p.data.steps[0]!.options!.map((o) => [o.letter, !!o.page, !!o.picked])).toEqual([
      ["a", true, false],
      ["b", true, true],
      ["c", false, false],
      ["d", false, false],
    ]);
    const html = p.html;
    expect(html).toContain("All options");
    expect(html).toContain("Soft &#60;grey&#62; header");
    expect(html).toContain("Big yellow header");
    expect(html).toContain('alt="Step 1, Option B (Bold) (picked)"');
    expect(html).toMatch(/class="option picked"><p class="olabel">Option B \(Bold\) <span class="tag">Picked<\/span>/);
    expect(html).toContain("No screenshot: the screenshot browser wasn&#39;t set up yet.");
    expect(html).not.toContain("secret");
    expect(html).not.toContain("No screenshots for this step");
    expect(html).not.toContain("This session has no screenshots");
  });

  it("makes no network requests and carries no source code", async () => {
    const one = await step("Bigger", { src: "src/App.tsx:1:30" });
    writeShots(1, one.sha, { before: true, after: true });
    const { html } = await buildReviewPacket(s);
    expect(html).toContain(`content="default-src 'none'; img-src data:;`);
    // Every src/href is a data: URI; no external URLs anywhere.
    for (const m of html.matchAll(/\b(?:src|href)="([^"]*)"/g)) expect(m[1]).toMatch(/^data:/);
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toContain("export const App");
    expect(html).not.toContain("diff --git");
  });

  it("still produces a useful file when there are no screenshots, and says so", async () => {
    const one = await step("Bigger header", { summary: "Done" });
    writeShots(1, one.sha, { skipped: "no screenshot browser (offline)" });
    await step("Rounder corners");
    const p = await buildReviewPacket(s);
    expect(p.shots).toBe(0);
    expect(p.steps).toBe(2);
    expect(p.html).toContain("This session has no screenshots");
    expect(p.html).toContain("No screenshots for this step: no screenshot browser (offline).");
    expect(p.html).toContain("Rounder corners");
  });

  it("leaves out undone steps and stale shots", async () => {
    const one = await step("first");
    writeShots(1, one.sha, { before: true, after: true });
    await step("second");
    writeShots(2, "0000000000000000000000000000000000000000", { before: true, after: true });
    const p1 = await buildReviewPacket(s);
    expect(p1.shots).toBe(2); // step 2's manifest points at another checkpoint
    await undo(s);
    const p2 = await buildReviewPacket(s);
    expect(p2.steps).toBe(1);
    expect(p2.html).not.toContain(">second<");
  });

  it("says when the session has no steps", () => {
    const html = renderReviewHtml({ sessionId: "x", name: "Empty", createdAt: "2026-11-09T10:00:00Z", generatedAt: "2026-11-09T10:00:00Z", steps: [], notes: [] });
    expect(html).toContain("This session has no steps yet");
  });

  it("escapes quotes and backticks for attributes", () => {
    expect(escapeHtml(`"a' \`b\` <c> &`)).toBe("&#34;a&#39; &#96;b&#96; &#60;c&#62; &#38;");
  });

  it("picks the given session, else the newest on HEAD, and errors clearly", async () => {
    expect((await pickShareSession(root)).id).toBe(s.id);
    expect((await pickShareSession(root, s.id)).id).toBe(s.id);
    await expect(pickShareSession(root, "nope")).rejects.toBeInstanceOf(ShareError);
    const empty = mkdtempSync(join(tmpdir(), "inspa-share-empty-"));
    try {
      await expect(pickShareSession(empty)).rejects.toThrow(/No design session/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
