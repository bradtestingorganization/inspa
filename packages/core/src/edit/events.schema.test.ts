/**
 * #1771: core's `EditEvent` is inferred from `@inspa/protocol`'s `EditEventSchema`, so a real stream from `runEdit`
 * parses with the schema and keeps every field. Before, `done.author` was in core's hand-written type but not in the
 * schema, and zod stripped it on parse.
 */
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EditEventSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, runEdit, type EditEvent } from "../index.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));
let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-edit-schema-"));
  await cp(FIXTURE, dir, { recursive: true });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("EditEvent is the protocol's EditEventSchema (#1771)", () => {
  it("parses every event of a fake-agent run, and done.author survives the parse", async () => {
    const events: EditEvent[] = [];
    for await (const e of runEdit({ root: dir, selection: { src: "src/App.tsx:7:7", component: "App" }, prompt: "make it pop", agent: new FakeAgent() })) {
      events.push(e);
    }
    const done = events.at(-1)!;
    expect(done.type).toBe("done");
    // A JSON round trip first: the stream reaches the editor as NDJSON.
    const parsed = events.map((e) => EditEventSchema.parse(JSON.parse(JSON.stringify(e))));
    expect(parsed.map((e) => e.type)).toEqual(events.map((e) => e.type));
    const last = parsed.at(-1)!;
    if (last.type !== "done" || done.type !== "done") throw new Error("expected done");
    expect(done.author).toMatchObject({ agent: "fake" });
    expect(last.author).toEqual(done.author);
    // Nothing core sent on `done` is stripped by the schema.
    expect(Object.keys(last).sort()).toEqual(Object.keys(JSON.parse(JSON.stringify(done))).sort());
  });
});
