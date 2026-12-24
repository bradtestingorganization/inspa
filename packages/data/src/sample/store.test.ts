import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { makeSampleModel, readSampleModel, refreshSampleModel, writeSampleModel } from "./store.js";

it("keeps what the AI writes while the app's code is being read again", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-store-"));
  try {
    writeFileSync(path.join(root, "a.ts"), `export const all = () => fetch("/api/pets").then((r) => r.json());`);
    const dir = path.join(root, "data");
    writeSampleModel(dir, makeSampleModel(root, null));
    const reading = refreshSampleModel(dir, root);
    const written = { "Pet/1": { name: "Noodle" } };
    writeSampleModel(dir, { ...readSampleModel(dir)!, seed: 4, written, writtenBy: { agent: "claude" } });
    await reading;
    expect(readSampleModel(dir)).toMatchObject({ seed: 4, written, writtenBy: { agent: "claude" } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
