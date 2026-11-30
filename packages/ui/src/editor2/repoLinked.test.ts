// The editor's depth follows the file (#722; Decisions › "Files, not modes"): the host reads whether the canvas is
// linked to a repo from the daemon, and keeps a repo file's depth when the daemon doesn't say.
import { describe, expect, it } from "vitest";
import { readRepoLinked } from "./EditorHost.js";

const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("readRepoLinked", () => {
  it("is the daemon's fact", async () => {
    expect(await readRepoLinked(reply(200, { repoLinked: true }))).toBe(true);
    expect(await readRepoLinked(reply(200, { repoLinked: false }))).toBe(false);
  });

  it("is null when the daemon doesn't say, so the host keeps a repo file's depth", async () => {
    expect(await readRepoLinked(reply(404, { error: "No such route." }))).toBeNull();
    expect(await readRepoLinked(reply(200, { repoLinked: "yes" }))).toBeNull();
    const down = (async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch;
    expect(await readRepoLinked(down)).toBeNull();
  });
});
