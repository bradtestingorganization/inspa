// The composer's pure parts (#609, master doc › E10 Composer): the store (CM-3e permission mode, CM-7 ×3, drafts and
// the last prompt), the command list (CM-3b) and the suggestions (CM-11, SY-6 under 50 ms), and no git words.
import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import { BUILT_IN_COMMANDS, commandList, registerCommand } from "./commands.js";
import { createComposerStore, nextMode, PERMISSION_LABEL, promptAgent } from "./store.js";
import { activeIndex, GIT_WORDS, MAX_ROWS, suggestions } from "./suggest.js";
import { inputKey } from "./useComposerKeys.js";
import { AGENTS, agentName, dropQuery, MAX_MENTIONS, mentionables, mentionQuery, mentionRows } from "./mentions.js";
import { composerRect, setComposerRect } from "./anchor.js";
import { chipLabel, offlineNote, placeholderFor, SECTION_PLACEHOLDER, targetsFor, type ComposerPrompt, type PromptTarget } from "./Composer.js";
import { proposes, REVIEWER_PLACEHOLDER, reviewerHint, reviewerNotes, reviewerSendLabel } from "./review.js";
import type { ElementRef } from "../overlay/selection.js";
import { activeTool, TOOLS } from "./tools.js";

const frame = (id: string, name: string, route = `/${id}`): Frame => ({ id, name, route, x: 0, y: 0, w: 100, h: 100, src: null });
const FRAMES = [frame("inv", "Invoices"), frame("ovd", "Invoices · Overdue"), frame("set", "Settings")];

describe("the composer store", () => {
  it("starts on Visual only with ×3 off (Decisions 29 Nov, Defaults; P0-3)", () => {
    const s = createComposerStore().getState();
    expect(s.mode).toBe("visual");
    expect(s.x3).toBe(false);
  });

  it("⇧Tab cycles Ask → Visual only → Auto → Ask, and Auto reverts after its run (CM-3e)", () => {
    expect([nextMode("ask"), nextMode("visual"), nextMode("auto")]).toEqual(["visual", "auto", "ask"]);
    const st = createComposerStore();
    st.getState().cycleMode();
    expect(st.getState().mode).toBe("auto");
    st.getState().afterRun();
    expect(st.getState().mode).toBe("visual");
    st.getState().setMode("ask");
    st.getState().afterRun();
    expect(st.getState().mode).toBe("ask");
  });

  it("sending clears the input and remembers the prompt; blur keeps the draft", () => {
    const st = createComposerStore();
    st.getState().setOpen(true);
    st.getState().setText("Make overdue rows louder");
    st.getState().setOpen(false);
    expect(st.getState().text).toBe("Make overdue rows louder");
    st.getState().sent("Make overdue rows louder");
    expect(st.getState().text).toBe("");
    expect(st.getState().lastPrompt).toBe("Make overdue rows louder");
  });

  it("Go to mode puts the draft aside and gives it back after a pick or Esc", () => {
    const st = createComposerStore();
    st.getState().setText("a draft");
    st.getState().setGoTo(true);
    expect(st.getState().text).toBe("");
    st.getState().setText("invo");
    st.getState().clear();
    expect(st.getState()).toMatchObject({ goTo: false, text: "a draft" });
    st.getState().setGoTo(true);
    st.getState().setGoTo(false);
    expect(st.getState().text).toBe("a draft");
  });
});

describe("commands (CM-3b)", () => {
  it("lists the built-ins, then what other slices register, and takes them off again", () => {
    const off = registerCommand({ name: "make-component", description: "from the selection", key: "⌥⌘K" });
    expect(commandList().map((c) => c.name)).toEqual(["tidy", "states", "a11y", "go-to", "compare", "make-component"]);
    off();
    expect(commandList().map((c) => c.name)).toEqual(["tidy", "states", "a11y", "go-to", "compare"]);
  });

  it("has no git words: /compare is with the live version (Decisions 29 Nov, No git words)", () => {
    for (const c of BUILT_IN_COMMANDS) expect(`${c.name} ${c.description}`).not.toMatch(GIT_WORDS);
    for (const l of Object.values(PERMISSION_LABEL)) expect(l).not.toMatch(GIT_WORDS);
    expect(BUILT_IN_COMMANDS.find((c) => c.name === "compare")!.description).toBe("this screen with the live version");
  });
});

describe("suggestions (CM-11)", () => {
  const commands = [...BUILT_IN_COMMANDS, { name: "make-component", description: "from the selection", key: "⌥⌘K" }];

  it("typing /make lists the command with its key, highlighted; no row repeats the prompt (#1310)", () => {
    const rows = suggestions({ text: "/make", goTo: false, commands, frames: FRAMES });
    expect(rows).toEqual([{ kind: "command", command: commands.at(-1) }]);
    expect(activeIndex(rows, -1, false, "/make")).toBe(0);
  });

  it('"/st" narrows to /states: a name hit wins over a description that contains the word (V3-08 state C)', () => {
    const rows = suggestions({ text: "/st", goTo: false, commands, frames: FRAMES });
    expect(rows.map((r) => r.kind === "command" && r.command.name)).toEqual(["states"]);
    // No name starts with "contrast": the description finds /a11y.
    const desc = suggestions({ text: "/contrast", goTo: false, commands, frames: FRAMES });
    expect(desc.map((r) => r.kind === "command" && r.command.name)).toEqual(["a11y"]);
  });

  it("a bare / lists the board's commands first, at most 6", () => {
    const rows = suggestions({ text: "/", goTo: false, commands, frames: FRAMES });
    expect(rows.slice(0, 3).map((r) => r.kind === "command" && r.command.name)).toEqual(["tidy", "states", "a11y"]);
    expect(rows.length).toBeLessThanOrEqual(MAX_ROWS);
    expect(MAX_ROWS).toBe(6);
  });

  it("a screen's name offers Go to, not highlighted, so ↵ still sends the words", () => {
    const rows = suggestions({ text: "invoices", goTo: false, commands, frames: FRAMES });
    expect(rows.map((r) => r.kind)).toEqual(["place", "place"]);
    expect(rows[0]).toMatchObject({ frame: { id: "inv" } });
    expect(activeIndex(rows, -1, false, "invoices")).toBe(-1);
    expect(activeIndex(rows, 1, false, "invoices")).toBe(1);
  });

  it("plain words never list commands", () => {
    expect(suggestions({ text: "states please", goTo: false, commands, frames: FRAMES })).toEqual([]);
  });

  it("go-to mode (⌘P) offers only places, the first highlighted", () => {
    expect(suggestions({ text: "", goTo: true, commands, frames: FRAMES }).map((r) => r.kind)).toEqual(["place", "place", "place"]);
    const rows = suggestions({ text: "sett", goTo: true, commands, frames: FRAMES });
    expect(rows).toEqual([{ kind: "place", frame: FRAMES[2] }]);
    expect(activeIndex(rows, -1, true)).toBe(0);
  });

  it("never shows more than 6 rows", () => {
    const many = Array.from({ length: 40 }, (_, i) => frame(`f${i}`, `Invoices ${i}`));
    const rows = suggestions({ text: "invoices", goTo: false, commands, frames: many });
    expect(rows).toHaveLength(MAX_ROWS);
  });

  it("an empty input suggests nothing", () => {
    expect(suggestions({ text: "  ", goTo: false, commands, frames: FRAMES })).toEqual([]);
  });

  it("is well under 50 ms a key on a 500-frame canvas (SY-6)", () => {
    const many = Array.from({ length: 500 }, (_, i) => frame(`f${i}`, `Screen ${i}`, `/route/${i}`));
    const t0 = performance.now();
    for (const text of ["s", "sc", "scr", "scre", "/go", "screen 49"]) suggestions({ text, goTo: false, commands, frames: many });
    expect((performance.now() - t0) / 6).toBeLessThan(50);
  });
});

describe("the input's keys", () => {
  const k = (key: string, mods: Partial<KeyboardEvent> = {}, text = "x", atStart = false) =>
    inputKey({ key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...mods }, text, atStart);

  it("↵ sends, ⇧↵ is a new line, ⌘↵ sends as ×3, ⇧Tab is the next mode, ↑ in an empty input recalls", () => {
    expect(k("Enter")).toBe("send");
    expect(k("Enter", { shiftKey: true })).toBe("newline");
    expect(k("Enter", { metaKey: true })).toBe("send-x3");
    expect(k("Enter", { ctrlKey: true })).toBe("send-x3");
    expect(k("Tab", { shiftKey: true })).toBe("mode");
    expect(k("Tab")).toBe("accept");
    expect(k("ArrowUp", {}, "")).toBe("recall");
    expect(k("ArrowUp")).toBe("up");
    expect(k("Escape")).toBe("leave");
    expect(k("Backspace", {}, "x", true)).toBe("untarget");
    expect(k("Backspace")).toBe(null);
    expect(k("a")).toBe(null);
  });
});

describe("the @ list (CM-3c, CM-5) and the agents (CM-8)", () => {
  const all = mentionables(FRAMES, [
    { kind: "token", id: "color.danger", label: "color.danger" },
    { kind: "component", id: "StatusPill", label: "StatusPill" },
    { kind: "file", id: "src/pages/invoices.tsx", label: "invoices.tsx" },
  ]);

  it("finds the @word at the caret, anywhere in the text", () => {
    expect(mentionQuery("make @inv", 9)).toEqual({ query: "inv", start: 5 });
    expect(mentionQuery("@", 1)).toEqual({ query: "", start: 0 });
    expect(mentionQuery("mail@x", 6)).toBeNull();
    expect(mentionQuery("make it", 7)).toBeNull();
  });

  it("offers tokens, components, screens, files and agents, best matches first", () => {
    const { rows } = mentionRows(all, "inv");
    expect(rows.map((m) => `${m.kind}:${m.label}`)).toEqual(["file:invoices.tsx", "screen:Invoices", "screen:Invoices · Overdue"]);
    expect(mentionRows(all, "").rows.map((m) => m.kind)).toEqual(
      ["token", "component", "file", "screen", "screen", "screen", "agent", "agent", "agent"].slice(0, MAX_MENTIONS),
    );
    expect(mentionRows(all, "codex").rows).toEqual([{ kind: "agent", id: "codex", label: "Codex" }]);
  });

  it("a kind prefix narrows it, and picked mentions are not offered again", () => {
    const f = mentionRows(all, "file:");
    expect(f.kind).toBe("file");
    expect(f.rows.map((m) => m.kind)).toEqual(["file"]);
    expect(mentionRows(all, "token:dan").rows.map((m) => m.id)).toEqual(["color.danger"]);
    expect(mentionRows(all, "sett", [{ kind: "screen", id: "set", label: "Settings" }]).rows).toEqual([]);
  });

  it("the pick takes the @word out of the text", () => {
    expect(dropQuery("make @inv louder", 5, 9)).toBe("make louder");
  });

  it("a picked agent mention routes the prompt to that agent; sending clears the chips", () => {
    const st = createComposerStore();
    expect(st.getState().agent).toBe("claude");
    st.getState().addMention({ kind: "agent", id: "codex", label: "Codex" });
    st.getState().addMention({ kind: "agent", id: "codex", label: "Codex" });
    expect(promptAgent(st.getState())).toBe("codex");
    expect(st.getState().agent).toBe("claude");
    expect(st.getState().mentions).toHaveLength(1);
    st.getState().sent("x");
    expect(st.getState().mentions).toEqual([]);
    expect(AGENTS.map((a) => a.name)).toEqual(["Claude Code", "Codex", "Cursor", "All three"]);
    expect(agentName("all")).toBe("All three");
  });

  it("no git words in the menus' text", () => {
    const words = [
      ...AGENTS.map((a) => a.name),
      "Attach file or image",
      "Add context from the project",
      "Paste a reference",
      "Connect an MCP tool…",
      "Connect another agent",
    ];
    for (const w of words) expect(w).not.toMatch(GIT_WORDS);
  });
});

describe("the composer anchor (CM-1, for RN-1)", () => {
  it("publishes the rect and reads it back", () => {
    setComposerRect({ left: 10, top: 20, width: 440, height: 48 });
    expect(composerRect()).toEqual({ left: 10, top: 20, width: 440, height: 48 });
    setComposerRect(null);
    expect(composerRect()).toBeNull();
  });
});

describe("the target chip (CM-4)", () => {
  const el = (frameId: string, name: string, src: string, usage?: string): ElementRef => ({
    frameId,
    src,
    nth: 0,
    box: { x: 1, y: 2, width: 30, height: 10 },
    name,
    isComponent: /^[A-Z]/.test(name),
    ...(usage ? { usage } : {}),
  });

  it("a selected element replaces its frame and reads its name", () => {
    const t = targetsFor(["inv"], FRAMES, [el("inv", "StatusPill", "src/StatusPill.tsx:4:3", "src/App.tsx:20:9")]);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ frameId: "inv", name: "StatusPill", element: { src: "src/StatusPill.tsx:4:3", usage: "src/App.tsx:20:9" } });
    expect(chipLabel(t)).toBe("StatusPill");
    expect(placeholderFor(t, true)).toBe("Describe a change");
  });

  it("several elements read the count, one target each; several frames read screens", () => {
    const t = targetsFor(["inv"], FRAMES, [el("inv", "StatusPill", "a.tsx:1:1"), el("inv", "td", "a.tsx:2:1"), el("inv", "td", "a.tsx:3:1")]);
    expect(t).toHaveLength(3);
    expect(chipLabel(t)).toBe("3 elements");
    expect(chipLabel(targetsFor(["inv", "set"], FRAMES))).toBe("2 screens");
  });

  it("with the element chip taken off, the prompt goes to the element's screen", () => {
    const t = targetsFor(["inv"], FRAMES, [el("inv", "StatusPill", "a.tsx:1:1"), el("inv", "td", "a.tsx:2:1")], true);
    expect(t).toEqual([{ frameId: "inv", name: "Invoices" }]);
  });

  it("an element on a frame that is gone is not a target", () => {
    expect(targetsFor([], FRAMES, [el("gone", "td", "a.tsx:1:1")])).toEqual([]);
  });
});

describe("offline (CM-1, CM-10)", () => {
  const prompt = (text: string, frameId: string, mode: ComposerPrompt["mode"] = "visual"): ComposerPrompt => ({
    text,
    target: { frameId, name: frameId },
    mode,
    x3: false,
    agent: "claude",
    mentions: [],
  });

  it("queues prompts in the order they were sent, each as it was sent", () => {
    const st = createComposerStore();
    expect(st.getState().queued).toEqual([]);
    const a = prompt("Louder", "inv", "auto");
    st.getState().enqueue([a]);
    st.getState().enqueue([prompt("Calmer", "dash"), prompt("Calmer", "set")]);
    // Later changes to the composer don't reach what was queued.
    st.getState().setMode("ask");
    st.getState().setAgent("codex");
    st.getState().sent("Something else");
    expect(st.getState().queued.map((p) => [p.text, p.target.frameId, p.mode, p.agent])).toEqual([
      ["Louder", "inv", "auto", "claude"],
      ["Calmer", "dash", "visual", "claude"],
      ["Calmer", "set", "visual", "claude"],
    ]);
  });

  it("takeQueued empties the queue, so a second flush sends nothing", () => {
    const st = createComposerStore();
    st.getState().enqueue([prompt("Louder", "inv"), prompt("Calmer", "dash")]);
    const first = st.getState().takeQueued();
    expect(first.map((p) => p.text)).toEqual(["Louder", "Calmer"]);
    expect(st.getState().queued).toEqual([]);
    expect(st.getState().takeQueued()).toEqual([]);
    // Enqueuing nothing changes nothing (no re-render).
    const before = st.getState();
    st.getState().enqueue([]);
    expect(st.getState()).toBe(before);
  });

  it("says it is offline, and how many prompts wait", () => {
    expect(offlineNote(true, 0)).toBe("Offline · prompts queue");
    expect(offlineNote(true, 2)).toBe("Offline · 2 queued");
    expect(offlineNote(false, 0)).toBe("");
    for (const n of [0, 1, 3]) expect(offlineNote(true, n)).not.toMatch(GIT_WORDS);
  });
});

describe("tools (CM-2)", () => {
  it("are Select V and Interact I, the ones with a handler (Draw has its own strip); Comment waits for its own", () => {
    expect(TOOLS.map((t) => `${t.name} ${t.key}`)).toEqual(["Select V", "Interact I"]);
  });

  it("make Interact the active tool while it is on, else Select", () => {
    expect(activeTool(false)).toBe("select");
    expect(activeTool(true)).toBe("interact");
  });

  // V3-08 (1 Dec) replaces E10 #883's folding island (hover to open, fold after 300 ms) with a segment of the composer
  // that steps aside inside the card; its behaviour is e2e: v3-composer.spec.ts T-CM-06/07.
});

describe("the reviewer's composer (E10, No agent yet / reviewer; PP-7)", () => {
  const el = (name: string, src: string, isComponent = true): PromptTarget => ({
    frameId: "inv",
    name,
    element: { src, name, isComponent, box: { x: 0, y: 0, width: 1, height: 1 } },
  });

  it("reads 'Comment on anything, or write @agent to propose a change'", () => {
    expect(REVIEWER_PLACEHOLDER).toBe("Comment on anything, or write @agent to propose a change");
    expect(placeholderFor([el("StatusPill", "src/StatusPill.tsx:4:2")], false, true)).toBe(REVIEWER_PLACEHOLDER);
    expect(placeholderFor([], false)).toBe("Go to a screen, or type / for commands");
  });

  it("pins one comment per selected element, with its route; a screen alone pins nothing", () => {
    const targets = [el("StatusPill", "src/a.tsx:1:1"), el("div", "src/b.tsx:2:2", false), { frameId: "set", name: "Settings" }];
    expect(reviewerNotes(" Too loud ", targets, FRAMES)).toEqual([
      { src: "src/a.tsx:1:1", text: "Too loud", component: "StatusPill", route: "/inv" },
      { src: "src/b.tsx:2:2", text: "Too loud", route: "/inv" },
    ]);
    expect(reviewerNotes("x", [{ frameId: "inv", name: "Invoices" }], FRAMES)).toEqual([]);
    expect(reviewerNotes("   ", [el("StatusPill", "src/a.tsx:1:1")], FRAMES)).toEqual([]);
  });

  it("says what sending does: a comment, or with @agent a proposal for an editor", () => {
    const pill = [el("StatusPill", "src/a.tsx:1:1")];
    expect(reviewerHint([], "hi")).toBe("Select something to comment on");
    expect(reviewerHint(pill, "Too loud")).toBe("Comments on StatusPill");
    expect(reviewerHint([...pill, el("Badge", "src/c.tsx:1:1")], "x")).toBe("Comments on 2 elements");
    expect(reviewerHint(pill, "@agent make it quieter")).toBe("Comments on StatusPill and proposes a change to an editor");
    expect([reviewerSendLabel("Too loud"), reviewerSendLabel("@agent quieter")]).toEqual(["Comment", "Propose"]);
    expect(proposes("email@agent.com")).toBe(false);
    // An agent picked from the @ list (its text is dropped for a chip) proposes too.
    const codex = [{ kind: "agent" as const, id: "codex", label: "Codex" }];
    expect([proposes("quieter", codex), reviewerSendLabel("quieter", codex)]).toEqual([true, "Propose"]);
    expect(reviewerHint(pill, "quieter", codex)).toBe("Comments on StatusPill and proposes a change to an editor");
    expect(proposes("quieter", [{ kind: "token", id: "--ink", label: "--ink" }])).toBe(false);
    expect(GIT_WORDS.test([REVIEWER_PLACEHOLDER, reviewerHint(pill, "@agent x")].join(" "))).toBe(false);
  });
});

describe("a shared section as the target (#1413, C07)", () => {
  const frames = [{ id: "p", name: "Pricing", route: "/pricing.html", x: 0, y: 0, w: 10, h: 10, src: "x" }];
  const el = {
    frameId: "p",
    src: "components/site-header.html:2:1",
    nth: 0,
    box: { x: 0, y: 0, width: 10, height: 4 },
    name: "header",
    isComponent: false,
    section: "site-header",
  };

  it("names the section and asks for a change to every page", () => {
    const targets = targetsFor(["p"], frames, [el]);
    expect(targets).toHaveLength(1);
    expect(targets[0]!.name).toBe("site-header");
    expect(targets[0]!.section).toBe("site-header");
    expect(targets[0]!.element?.src).toBe("components/site-header.html:2:1");
    expect(placeholderFor(targets, true)).toBe(SECTION_PLACEHOLDER);
    expect(SECTION_PLACEHOLDER).toBe("Describe a change to every page");
  });

  it("an element of the page keeps the plain placeholder", () => {
    const { section: _s, ...plain } = el;
    expect(placeholderFor(targetsFor(["p"], frames, [{ ...plain, src: "pricing.html:9:3" }]), true)).toBe("Describe a change");
  });
});
