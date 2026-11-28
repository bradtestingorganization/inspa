import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectedWrite } from "./write-expect.js";

let dir: string;
let file: string;
const TEXT = "a b a\nc\n";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-write-expect-"));
  file = join(dir, "f.tsx");
  writeFileSync(file, TEXT);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("expectedWrite (#1780): what a Claude tool call will leave in the file, or nothing when that is not certain", () => {
  it("Write: its content", () => {
    expect(expectedWrite("Write", { file_path: file, content: "new\n" }, file)).toEqual({ text: "new\n" });
    expect(expectedWrite("Write", { file_path: file }, file)).toBeUndefined();
  });

  it("Edit: the one occurrence replaced, with the text it was worked out from", () => {
    expect(expectedWrite("Edit", { old_string: "c", new_string: "C" }, file)).toEqual({ text: "a b a\nC\n", base: TEXT });
  });

  it("Edit: every occurrence with replace_all; an ambiguous, missing or empty old_string gives nothing", () => {
    expect(expectedWrite("Edit", { old_string: "a", new_string: "x", replace_all: true }, file)).toEqual({ text: "x b x\nc\n", base: TEXT });
    expect(expectedWrite("Edit", { old_string: "a", new_string: "x" }, file)).toBeUndefined();
    expect(expectedWrite("Edit", { old_string: "zzz", new_string: "x" }, file)).toBeUndefined();
    expect(expectedWrite("Edit", { old_string: "", new_string: "x" }, file)).toBeUndefined();
    expect(expectedWrite("Edit", { old_string: "c", new_string: "C" }, join(dir, "missing.tsx"))).toBeUndefined();
  });

  it("MultiEdit: the edits one after the other; one that cannot apply gives nothing", () => {
    expect(expectedWrite("MultiEdit", { edits: [{ old_string: "b", new_string: "B" }, { old_string: "B a", new_string: "B A" }] }, file)).toEqual({ text: "a B A\nc\n", base: TEXT });
    expect(expectedWrite("MultiEdit", { edits: [{ old_string: "b", new_string: "B" }, { old_string: "b", new_string: "x" }] }, file)).toBeUndefined();
    expect(expectedWrite("MultiEdit", { edits: [] }, file)).toBeUndefined();
  });

  it("other tools: nothing", () => {
    expect(expectedWrite("Read", { file_path: file }, file)).toBeUndefined();
  });
});
