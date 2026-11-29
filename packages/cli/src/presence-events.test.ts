/** #12: the editor room on the event bus as presence.*, once per change however many relay streams hear it. */
import type { DaemonEvent } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { createEventBus } from "./event-bus.js";
import { createPresenceMirror } from "./presence-events.js";

const person = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id.toUpperCase(),
  color: "#0e9f6e",
  cursor: null,
  view: null,
  focus: null,
  ...extra,
});

function setup() {
  const events = createEventBus();
  const got: DaemonEvent[] = [];
  events.subscribe((f) => got.push(f.event));
  const errors: unknown[] = [];
  const mirror = createPresenceMirror({ events, onError: (e) => errors.push(e) });
  const said = () => got.map((e) => (e.type === "presence.leave" ? `leave ${e.id} ${e.reason}` : `${e.type.slice(9)} ${"member" in e ? e.member.id : ""}`));
  return { mirror, got, said, errors };
}

describe("presence mirror", () => {
  it("announces the first stream's hello: itself and everyone already there", () => {
    const { mirror, said } = setup();
    mirror.hello("s1", person("me"), [person("maya")]);
    expect(said()).toEqual(["join me", "join maya"]);
  });

  it("says each join, update and leave once although two streams hear it", () => {
    const { mirror, said, got } = setup();
    mirror.hello("s1", person("a"), []);
    mirror.hello("s2", person("b"), [person("a")]);
    mirror.event("s1", "join", { member: person("b") });
    mirror.event("s1", "join", { member: person("c") });
    mirror.event("s2", "join", { member: person("c") });
    mirror.event("s1", "update", { member: person("c", { cursor: { x: 0.5, y: 0.25 } }) });
    mirror.event("s2", "update", { member: person("c", { cursor: { x: 0.5, y: 0.25 } }) });
    mirror.event("s1", "leave", { id: "c", reason: "timeout" });
    mirror.event("s2", "leave", { id: "c", reason: "timeout" });
    expect(said()).toEqual(["join a", "join b", "join c", "update c", "leave c timeout"]);
    expect(got[3]).toMatchObject({ type: "presence.update", member: { id: "c", cursor: { x: 0.5, y: 0.25 } } });
  });

  it("a lagging second stream never makes the room go back to an older state", () => {
    const { mirror, said } = setup();
    mirror.hello("s1", person("a"), [person("c")]);
    mirror.hello("s2", person("b"), [person("a"), person("c")]);
    mirror.event("s1", "update", { member: person("c", { cursor: { x: 0.1, y: 0.1 } }) });
    mirror.event("s1", "update", { member: person("c", { cursor: { x: 0.2, y: 0.2 } }) });
    mirror.event("s2", "update", { member: person("c", { cursor: { x: 0.1, y: 0.1 } }) });
    expect(said().filter((s) => s.startsWith("update"))).toEqual(["update c", "update c"]);
  });

  it("a closed stream's own member leaves at once, and the next stream takes over with what changed meanwhile", () => {
    const { mirror, said } = setup();
    mirror.hello("s1", person("a"), []);
    mirror.hello("s2", person("b"), [person("a")]);
    mirror.event("s1", "join", { member: person("b") });
    // s2 hears something s1 has not passed on yet, then s1 closes.
    mirror.event("s2", "join", { member: person("d") });
    mirror.close("s1");
    expect(said()).toEqual(["join a", "join b", "leave a closed", "join d"]);
    // Cloud's own leave for a, through s2, is not said again.
    mirror.event("s2", "leave", { id: "a", reason: "closed" });
    mirror.event("s2", "update", { member: person("d", { view: { url: "/invoices", scrollX: 0, scrollY: 40 } }) });
    expect(said().slice(4)).toEqual(["update d"]);
  });

  it("with no stream left everyone announced leaves; a new stream announces the room again", () => {
    const { mirror, said } = setup();
    mirror.hello("s1", person("a"), [person("maya")]);
    mirror.close("s1");
    expect(said()).toEqual(["join a", "join maya", "leave a closed", "leave maya closed"]);
    expect(mirror.members()).toEqual([]);
    mirror.hello("s3", person("e"), [person("maya")]);
    expect(said().slice(4)).toEqual(["join e", "join maya"]);
  });

  it("leaves out members the protocol refuses, and Cloud's unknown leave reasons read as closed", () => {
    const { mirror, said, errors } = setup();
    mirror.hello("s1", person("a"), [{ id: "x" }, person("maya")]);
    mirror.event("s1", "join", { member: { id: 3 } });
    mirror.event("s1", "update", null);
    mirror.event("s1", "leave", { id: "maya", reason: "left" });
    mirror.event("nobody", "join", { member: person("z") });
    expect(said()).toEqual(["join a", "join maya", "leave maya closed"]);
    expect(errors).toEqual([]);
  });

  it("a stream closed before its hello changes nothing", () => {
    const { mirror, said } = setup();
    mirror.close("s1");
    mirror.hello("s2", person("b"), []);
    mirror.close("s2");
    mirror.close("s2");
    expect(said()).toEqual(["join b", "leave b closed"]);
  });
});
