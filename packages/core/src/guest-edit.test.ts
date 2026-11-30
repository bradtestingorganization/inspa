import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { editJsxStructure } from "./edit/duplicate.js";
import { moveJsxElement } from "./edit/move.js";
import { changedHunk, GuestLockedError, guestTouchedLocks, runGuestDirectEdit } from "./guest-edit.js";
import { editRequests, newEditRequest } from "./source-resolve.js";

// Line numbers below are 1-based lines of PAGE.
const PAGE = `export function Page() {
  return (
    <main>
      <section className="hero">
        <h1>Invoices</h1>
        <p>Paid this month</p>
      </section>
      <section className="list">
        <ul>
          <li>One</li>
        </ul>
      </section>
      <footer>Footer</footer>
    </main>
  );
}
`;

const OTHER = `export function Side() {
  return (
    <aside>
      <nav>
        <a href="/">Home</a>
      </nav>
      <div>Extra</div>
    </aside>
  );
}
`;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "inspa-guest-edit-"));
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src/Page.tsx"), PAGE);
  await writeFile(join(root, "src/Side.tsx"), OTHER);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const page = () => readFile(join(root, "src/Page.tsx"), "utf8");
const side = () => readFile(join(root, "src/Side.tsx"), "utf8");

describe("changedHunk", () => {
  it("is one hunk from the first changed line to the last", () => {
    expect(changedHunk("a\nb\nc\nd\n", "a\nc\nd\n")).toBe("@@ -2,1 +1,0 @@\n-b");
    expect(changedHunk("a\nb\n", "a\nx\ny\nb\n")).toBe("@@ -1,0 +2,2 @@\n+x\n+y");
    expect(changedHunk("a\n", "a\n")).toBe("");
  });
  it("gives no diff for a file too long to diff, so every lock in it counts", () => {
    expect(changedHunk("a\n".repeat(60_000), "b")).toBeNull();
  });
});

describe("guestTouchedLocks", () => {
  const commit = (after: string) => ({ file: "src/Page.tsx", abs: join(root, "src/Page.tsx"), before: PAGE, after });
  it("names the locked child of a removed parent, as the host saved it", () => {
    const after = PAGE.split("\n")
      .filter((_, i) => i < 3 || i > 6)
      .join("\n");
    expect(guestTouchedLocks(root, ["./src/Page.tsx:5:9", "src/Page.tsx:13"], commit(after))).toEqual(["./src/Page.tsx:5:9"]);
  });
  it("leaves locks in other files and on untouched lines alone", () => {
    const after = PAGE.replace("<footer>Footer</footer>", "<footer>Foot</footer>");
    expect(guestTouchedLocks(root, ["src/Side.tsx:5", "src/Page.tsx:5", "../outside.tsx:1"], commit(after))).toEqual([]);
    expect(guestTouchedLocks(root, ["SRC/page.tsx:13"], commit(after))).toEqual(["SRC/page.tsx:13"]);
  });
});

describe("runGuestDirectEdit", () => {
  it("refuses a delete of a locked element's parent and writes nothing (QA's repro)", async () => {
    const edit = runGuestDirectEdit(root, ["src/Page.tsx:5"], () => editJsxStructure(root, { op: "delete", srcs: ["src/Page.tsx:4:7"] }));
    await expect(edit).rejects.toBeInstanceOf(GuestLockedError);
    await expect(
      runGuestDirectEdit(root, ["src/Page.tsx:5"], () => editJsxStructure(root, { op: "delete", srcs: ["src/Page.tsx:4:7"] })),
    ).rejects.toMatchObject({
      code: "locked",
      lock: "src/Page.tsx:5",
    });
    expect(await page()).toBe(PAGE);
  });

  it("refuses a move of a locked element's parent and writes nothing (QA's repro)", async () => {
    const edit = runGuestDirectEdit(root, ["src/Page.tsx:6"], () =>
      moveJsxElement(root, { src: "src/Page.tsx:4:7", target: "src/Page.tsx:13:7", where: "after" }),
    );
    await expect(edit).rejects.toMatchObject({ code: "locked", lock: "src/Page.tsx:6" });
    expect(await page()).toBe(PAGE);
  });

  it("puts back an earlier file when a later file of the same edit is locked", async () => {
    // Deleting <footer> in Page.tsx is free; deleting <nav> in Side.tsx takes the locked link with it.
    const edit = runGuestDirectEdit(root, ["src/Side.tsx:5"], () => editJsxStructure(root, { op: "delete", srcs: ["src/Page.tsx:13:7", "src/Side.tsx:4:7"] }));
    await expect(edit).rejects.toMatchObject({ code: "locked", lock: "src/Side.tsx:5" });
    expect(await page()).toBe(PAGE);
    expect(await side()).toBe(OTHER);
  });

  it("still refuses, and puts back, when the edit catches the refusal and carries on", async () => {
    const edit = runGuestDirectEdit(root, ["src/Side.tsx:5"], async () => {
      await editJsxStructure(root, { op: "delete", srcs: ["src/Page.tsx:13:7"] });
      try {
        await editJsxStructure(root, { op: "delete", srcs: ["src/Side.tsx:4:7"] });
      } catch {
        /* a route that swallows the error */
      }
      return "ok";
    });
    await expect(edit).rejects.toMatchObject({ code: "locked", lock: "src/Side.tsx:5" });
    expect(await page()).toBe(PAGE);
    expect(await side()).toBe(OTHER);
  });

  it("lets an edit that touches no lock land", async () => {
    const res = await runGuestDirectEdit(root, ["src/Page.tsx:5", "src/Side.tsx:5"], () =>
      editJsxStructure(root, { op: "delete", srcs: ["src/Page.tsx:13:7"] }),
    );
    expect(res.files).toEqual(["src/Page.tsx"]);
    expect(await page()).not.toContain("<footer>");
    expect(await side()).toBe(OTHER);
  });

  it("uses the edit request it runs in, and gives its hook back after", async () => {
    const context = newEditRequest();
    await editRequests.run(context, async () => {
      await expect(
        runGuestDirectEdit(root, ["src/Page.tsx:5"], () => editJsxStructure(root, { op: "delete", srcs: ["src/Page.tsx:4:7"] })),
      ).rejects.toBeInstanceOf(GuestLockedError);
      expect(context.beforeCommit).toBeUndefined();
      // Outside the guard the same request writes as before.
      await editJsxStructure(root, { op: "delete", srcs: ["src/Page.tsx:13:7"] });
    });
    expect(context.commits.map((c) => c.file)).toEqual(["src/Page.tsx"]);
    expect(await page()).not.toContain("<footer>");
  });
});
