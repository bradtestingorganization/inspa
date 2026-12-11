import { describe, expect, it } from "vitest";
import { HOME_RECENTS_PATH, loadRecent } from "./homeHost.js";

const reply = (status: number, body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

describe("loadRecent (#1087): the project popover's Switch to", () => {
  it("lists the launcher's recent projects by folder, newest first, without the open one or folders that are gone", async () => {
    const seen: string[] = [];
    const f = (async (path: string) => {
      seen.push(path);
      return new Response(
        JSON.stringify({
          projects: [
            { path: "/work/ledgerly", name: "ledgerly", framework: "vite", lastOpened: "2026-12-11T05:00:00Z", missing: false },
            { path: "/work/acme", name: "acme", framework: "next", lastOpened: "2026-12-10T05:00:00Z", missing: false },
            { path: "/work/gone", name: "gone", framework: "vite", lastOpened: "2026-12-09T05:00:00Z", missing: true },
            { path: "/sites/spring", name: "spring", framework: "static", lastOpened: "2026-12-08T05:00:00Z" },
            { name: "no-path" },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    expect(await loadRecent({ name: "Ledgerly" }, f)).toEqual([
      { id: "/work/acme", name: "acme", kind: "Next.js" },
      { id: "/sites/spring", name: "spring", kind: "HTML/CSS" },
    ]);
    expect(seen).toEqual([HOME_RECENTS_PATH]);
    // The open project by its folder when the daemon says it: another folder of the same name stays on the list.
    expect((await loadRecent({ name: "acme", root: "/work/ledgerly" }, f)).map((r) => r.id)).toEqual(["/work/acme", "/sites/spring"]);
  });
  it("is empty when the daemon doesn't serve the route yet, or can't be reached", async () => {
    expect(await loadRecent({ name: "ledgerly" }, reply(404, { error: "not found" }))).toEqual([]);
    expect(await loadRecent({ name: null }, (async () => Promise.reject(new Error("offline"))) as unknown as typeof fetch)).toEqual([]);
  });
});
