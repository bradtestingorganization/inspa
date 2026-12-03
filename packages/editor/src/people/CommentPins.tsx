/**
 * Pins on the canvas and their thread (master doc › E13 People, PP-5 and PP-6). A pin is the 24 px Note teardrop,
 * numbered, on the top-left corner of the element it is about: it sticks to the element, so it follows the camera and
 * the page. If the element goes the pin moves to its frame's header as detached. A click opens the 330 px thread:
 * the pin's note and its replies, @people and @agent, Resolve, and Ask the agent, which starts a run with the thread
 * as its context. A reviewer's @agent becomes a proposal for an editor (PP-7) instead.
 */
import "@inspa/kit/people.css";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useCommands, useDoc, useSession, useView, useViewApi } from "../stores.js";
import { OverlayContext } from "../overlay/selection.js";
import { initials } from "../session.js";
import type { ComposerCommands } from "../composer/Composer.js";
import type { PinNote } from "../panels/commands.js";
import { peopleApi } from "./api.js";
import { clampOffset, useDragHandle, type Pt } from "./dragPop.js";
import { MentionField } from "./MentionField.js";
import { age, asksAgent, mentionsIn } from "./mentions.js";
import { frameOfNote, spotOfNote, useFrameLoop } from "./place.js";
import { can } from "./roles.js";
import { useRole, useYou } from "./useRole.js";
import { authorsOf, useThreads } from "./threads.js";

const POP_W = 330;
const EDGE = 8;

/** A colour from the kit's fixed set for a name, the same on every screen. */
export const colorOfName = (name: string): number => 1 + ([...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 4);

/** A note's text with the @names in it drawn as names. */
export function Marked({ text }: { text: string }) {
  return (
    <>
      {text.split(/((?:^|\s)@[\w.-]+)/).map((part, i) =>
        /^\s?@[\w.-]+$/.test(part) ? (
          <b key={i} className="ed-men-name">
            {part}
          </b>
        ) : (
          part
        ),
      )}
    </>
  );
}

export function CommentPins() {
  const view = useViewApi();
  const overlay = useContext(OverlayContext);
  const frames = useDoc((s) => s.frames);
  const notes = useThreads((s) => s.notes);
  const open = useThreads((s) => s.open);
  const openThread = useThreads((s) => s.openThread);
  const role = useRole();
  const showComments = useView((s) => s.showComments);
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<Pt>({ x: 0, y: 0 }); // the open thread's drag offset; Thread resets it on close
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const shown = useMemo(() => notes.filter((n) => !n.resolved || n.id === open), [notes, open]);
  const shownRef = useRef(shown);
  shownRef.current = shown;

  useFrameLoop(() => {
    const root = layer.current;
    if (!root) return;
    const slots = new Map<string, number>();
    for (const n of shownRef.current) {
      const f = frameOfNote(framesRef.current, n);
      const node = root.querySelector<HTMLElement>(`[data-pin="${n.id}"]`);
      if (!node) continue;
      const slot = f ? (slots.set(f.id, (slots.get(f.id) ?? -1) + 1), slots.get(f.id)!) : 0;
      const spot = spotOfNote(view, framesRef.current, n, overlay?.getState().srcs, slot);
      node.hidden = !spot;
      const pop = root.querySelector<HTMLElement>(`[data-thread="${n.id}"]`);
      if (pop) pop.hidden = !spot;
      if (!spot) continue;
      node.toggleAttribute("data-detached", spot.detached);
      node.style.transform = `translate(${Math.round(spot.x)}px, ${Math.round(spot.y - (spot.detached ? 20 : 24))}px)`;
      if (pop) {
        const left = Math.max(EDGE, Math.min(spot.x + 30, root.clientWidth - POP_W - EDGE));
        const top = Math.max(EDGE, Math.min(spot.y - 24, root.clientHeight - pop.offsetHeight - EDGE));
        const d = clampOffset({ x: left, y: top }, drag.current, { w: POP_W, h: pop.offsetHeight }, { w: root.clientWidth, h: root.clientHeight }, EDGE);
        pop.style.transform = `translate(${Math.round(left + d.x)}px, ${Math.round(top + d.y)}px)`;
      }
    }
  }, shown.length > 0);

  useEffect(() => {
    if (!showComments) openThread(null);
  }, [showComments, openThread]);

  // Esc closes the thread (a mention list open in its field takes that Esc first).
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && openThread(null);
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [open, openThread]);

  if (!showComments || !can(role, "see") || !shown.length) return null;
  const current = shown.find((n) => n.id === open);
  return (
    <div ref={layer} className="ed-ppl-pins" data-testid="comment-pins">
      {shown.map((n) => (
        <div key={n.id} className="ed-ppl-at" data-pin={n.id} hidden>
          <button
            type="button"
            className={`v-pin${n.resolved ? " v-pin--res" : ""}`}
            aria-label={`Comment ${n.n}${n.component ? ` on ${n.component}` : ""}`}
            aria-expanded={open === n.id}
            data-testid="comment-pin"
            onClick={() => openThread(open === n.id ? null : n.id)}
          >
            {n.n}
          </button>
        </div>
      ))}
      {current && <Thread key={current.id} note={current} drag={drag} />}
    </div>
  );
}

/** PP-6: the thread. */
function Thread({ note: n, drag }: { note: PinNote; drag: { current: Pt } }) {
  const { handle } = useDragHandle(drag);
  useEffect(() => () => void (drag.current = { x: 0, y: 0 }), [drag]);
  const commands = useCommands() as ReturnType<typeof useCommands> & ComposerCommands;
  const role = useRole();
  const you = useYou();
  const frames = useDoc((s) => s.frames);
  const people = useSession((s) => s.people);
  const set = useThreads((s) => s.set);
  const reload = useThreads((s) => s.load);
  const openThread = useThreads((s) => s.openThread);
  const notes = useThreads((s) => s.notes);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest" });
  }, [n.replies?.length]);

  const names = useMemo(() => [...new Set([...people.map((p) => p.name), ...authorsOf(notes)])], [people, notes]);
  const frame = frameOfNote(frames, n);
  const guard = (p: Promise<unknown>) => {
    setBusy(true);
    setErr(null);
    return p.catch((e: unknown) => setErr(e instanceof Error ? e.message : "That didn't go through")).finally(() => setBusy(false));
  };
  /** The thread, as the agent reads it. */
  const context = (extra: string) =>
    [
      `Comment ${n.n} on ${n.component || "an element"} (${n.src}):`,
      `${n.author ?? "Someone"}: ${n.text}`,
      ...(n.replies ?? []).map((r) => `${r.author}: ${r.text}`),
      ...(extra ? [`${you}: ${extra}`] : []),
    ].join("\n");
  const runAgent = (extra: string) =>
    commands.prompt?.({
      text: context(extra.replace(/(^|\s)@agent\b/gi, " ").trim()),
      target: {
        frameId: frame?.id ?? null,
        name: n.component || "Element",
        element: { src: n.src, name: n.component || "Element", isComponent: !!n.component, box: { x: 0, y: 0, width: 0, height: 0 } },
      },
      mode: "ask",
      x3: false,
      agent: "claude",
      mentions: [],
    });

  const send = () => {
    const t = text.trim();
    if (!t || busy || !can(role, "comment")) return;
    const wantsAgent = asksAgent(t);
    void guard(
      (async () => {
        set(await peopleApi.reply(n.id, t, you, mentionsIn(t, names)));
        setText("");
        if (!wantsAgent) return;
        if (can(role, "prompt") && commands.prompt) void runAgent(t);
        else if (can(role, "propose")) {
          await peopleApi.ask({
            from: you,
            role: role[0]!.toUpperCase() + role.slice(1),
            text: t,
            noteId: n.id,
            src: n.src,
            ...(n.component ? { component: n.component } : {}),
            ...(n.route ? { route: n.route } : {}),
          });
          await reload();
        }
      })(),
    );
  };
  const resolve = () =>
    void guard(
      peopleApi.resolve(n.id, !n.resolved, you).then((next) => {
        set(next);
        if (!n.resolved) openThread(null);
      }),
    );
  const remove = () =>
    void guard(
      peopleApi.remove(n.id).then((next) => {
        set(next);
        openThread(null);
      }),
    );
  const link = () => void navigator.clipboard?.writeText(`${location.origin}${location.pathname}#comment-${n.id}`).catch(() => undefined);
  const msgs = [{ id: n.id, author: n.author ?? "Someone", text: n.text, at: n.at }, ...(n.replies ?? [])];

  return (
    <div className="v-pop v-pop--thread ed-ppl-thread" role="dialog" aria-label={`Comment ${n.n}`} data-thread={n.id} data-testid="comment-thread">
      <div className="v-thread-h" role="group" aria-label="Move comment window" {...handle()}>
        <span className="v-pin v-pin--sm" style={{ position: "static" }}>
          {n.n}
        </span>
        <b className="t">{n.component || "Element"}</b>
        <span className="r">
          {can(role, "comment") && (
            <button type="button" className="v-tb v-tb--sm" disabled={busy} data-testid="thread-resolve" onClick={resolve}>
              {n.resolved ? "Reopen" : "Resolve"}
            </button>
          )}
        </span>
      </div>
      <div className="ed-ppl-msgs">
        {msgs.map((m) => (
          <div key={m.id} className="v-msg" data-testid="thread-message">
            <span className="v-av" data-person={colorOfName(m.author)} aria-hidden="true">
              {initials(m.author) || "?"}
            </span>
            <span>
              <b className="n">{m.author === you ? "You" : m.author}</b>
              {m.at && <span className="age">{age(m.at)}</span>}
              <br />
              <Marked text={m.text} />
            </span>
          </div>
        ))}
        <div ref={end} />
      </div>
      {can(role, "comment") && (
        <MentionField
          value={text}
          onChange={setText}
          onSend={send}
          disabled={busy}
          label="Reply"
          placeholder={can(role, "prompt") ? "Reply, or @agent to run it" : "Reply, or @agent to propose a run"}
        />
      )}
      {err && (
        <div role="alert" className="ed-ppl-err">
          {err}
        </div>
      )}
      <div className="v-thread-a">
        {can(role, "prompt") && commands.prompt && (
          <button type="button" className="v-tb v-tb--sm v-tb--fill" disabled={busy} data-testid="thread-ask" onClick={() => void runAgent(text)}>
            Ask the agent
          </button>
        )}
        <button type="button" className="v-tb v-tb--sm" data-testid="thread-link" onClick={link}>
          Copy link
        </button>
        {can(role, "edit") && (
          <button type="button" className="v-tb v-tb--sm" disabled={busy} data-testid="thread-delete" onClick={remove}>
            Delete
          </button>
        )}
      </div>
    </div>
  );
}
