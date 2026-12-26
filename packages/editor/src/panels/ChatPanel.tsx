/**
 * Chat, the left panel's first part: the open chat with the composer docked at its bottom, or the list of the design's
 * chats. An empty chat invites a first message, in the middle of the panel; its words follow what is on the canvas
 * (nothing picked, one page open, pages picked, the library, or drawing). What messages are about, while that is one page
 * or one part of the library, is a note over the message box, in a new chat or a long one.
 */
import { ORIGINAL_APP } from "@inspa/protocol";
import { startsDesign } from "../designs/model.js";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ThumbsContext } from "../inspector/thumbs.js";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { Composer } from "../composer/Composer.js";
import { beforeCompose, compose } from "../composer/compose.js";
import { createComposerStore } from "../composer/store.js";
import { NewPrototype } from "../drafts/PrototypeCard.js";
import { prototypeOfChat, usePrototypes } from "../drafts/prototypes.js";
import type { Frame } from "../doc.js";
import { useDeletes } from "../deletes/deletes.js";
import { can } from "../people/roles.js";
import { useRole } from "../people/useRole.js";
import { announce } from "../regions.js";
import type { RunsHost } from "../runs/cards.js";
import { agoText, chatItems, chatLine, type ChatsData, type ChatsHost } from "../runs/chats.js";
import { workOf } from "../runs/work.js";
import { Doing } from "../runs/WorkLine.js";
import { createRunsStore, isLive, needsYou, SOLO, type Run } from "../runs/store.js";
import { useRunsKeys } from "../runs/useRunsKeys.js";
import { NO_SNAPSHOTS, type SnapshotSource } from "../snapshots.js";
import { keepChat } from "../context/editorContext.js";
import { useCommands, useDoc, useSession, useView } from "../stores.js";
import { RowMenu } from "../surfaces/RowMenu.js";
import { Agents } from "./Agents.js";
import { OutsideQuestions } from "./OutsideQuestions.js";
import { useArrivals } from "./arrivals.js";
import { ChatEntry } from "./ChatMessages.js";
import { ReviewsLine, ReviewsList } from "./Reviews.js";
import { useLibraryTopic } from "../system/libraryView.js";
import { useDrawnScreens } from "../scene/alone.js";
import { useDrawings } from "../scene/message.js";
import { firstAsks, type FirstAsk } from "./suggest.js";
import { tip } from "../surfaces/tips.js";
import "./chat.css";

export interface ChatWords {
  title: string;
  lines: string[];
  suggestions: Array<Pick<FirstAsk, "text"> & Partial<FirstAsk>>;
}

export function chatWords(s: {
  frames: readonly (Pick<Frame, "id" | "name"> & Partial<Pick<Frame, "route" | "draft">>)[];
  focused: string | null;
  selection: readonly string[];
  drawing: boolean;
  /** The library shows in place of the pages, with this part of it open. */
  library?: { name: string | null } | null;
  /** The original is open: the next change starts a design. */
  original?: boolean;
  /** A project Inspa started is open itself: changes go straight into it. */
  direct?: boolean;
  /** A new project with no page yet. */
  blank?: boolean;
}): ChatWords {
  if (s.drawing)
    return {
      title: "Stick figures welcome",
      lines: ["Circle something, or rough out a screen, then say what you want."],
      suggestions: [],
    };
  if (s.library?.name)
    return {
      title: `Give ${s.library.name} a glow-up`,
      lines: ["What you change here shows on every page that uses it."],
      suggestions: [],
    };
  if (s.library)
    return {
      title: "Fresh parts, made to order",
      lines: ["Ask for a new component, or new colors and text. Open one to talk about just that one."],
      suggestions: [{ text: "Add a date picker in the same style" }, { text: "Make our buttons and fields look like one family" }],
    };
  const name = (id: string | null | undefined) => s.frames.find((f) => f.id === id)?.name;
  if (s.focused) return { title: "All eyes on this one", lines: ["What should be different? Big swings and tiny nudges both work."], suggestions: [] };
  const picked = s.selection.map(name).filter((n): n is string => !!n);
  if (picked.length)
    return {
      title: picked.length === 1 ? `What's next for ${picked[0]}?` : `${picked.length} pages, one wish`,
      lines: [picked.length === 1 ? "Say it here, or pick Edit and change it by hand." : "Your next message changes all of them."],
      suggestions: [],
    };
  if (!s.frames.length)
    return s.blank
      ? {
          title: "A blank page. The fun part.",
          lines: ["Say who your first page is for and what should be on it."],
          suggestions: [{ text: "A landing page for a neighborhood bakery" }, { text: "A dashboard for the projects my team is working on" }],
        }
      : { title: "It's quiet in here", lines: ["Bring your pages back, or describe a new one."], suggestions: [] };
  return {
    title: s.original ? "Your app, but better?" : "What are we changing today?",
    lines: [
      s.original
        ? "Go wild. Your first change starts a new design, and the original stays as it is."
        : s.direct
          ? "Say the word. Changes go straight into the project."
          : "Go wild. It all stays in this design, and the original stays as it is.",
    ],
    suggestions: firstAsks(s.frames),
  };
}

const NO_RUNS: RunsHost = { store: createRunsStore(), commands: {} };
const NO_CHATS = createStore<ChatsData>(() => ({ original: false, list: [], openId: null, title: null, messages: [], error: null }));

export function ChatPanel({ runs = NO_RUNS, snapshots }: { runs?: RunsHost; snapshots?: SnapshotSource }) {
  const [listing, setListing] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const role = useRole();
  const you = useSession((s) => s.you?.id ?? SOLO);
  const chats = runs.chats;
  const data = useStore(chats?.store ?? NO_CHATS);
  const live = useStore(runs.store, (s) => s.runs);
  const said = useStore(runs.store, (s) => s.said);
  const [composer] = useState(() => createComposerStore());
  const where = useStore(composer, (s) => s.where);
  // A chat that made a prototype keeps changing it.
  const proto = usePrototypes((s) => prototypeOfChat(s.list, data.openId));
  const about = proto?.doc.title;
  useRunsKeys(runs, you);
  useEffect(() => {
    if (said.text) announce(said.text, /\bneeds you\b/i.test(said.text));
  }, [said.n, said.text]);

  const items = chatItems(data.messages, live, data.openId, data.list.length);
  // An earlier chat that is on its way is not a new one: nothing says so meanwhile.
  const opening = !items.length && !data.error && (!!data.loading || (!!data.openId && data.title === null));
  const title = data.title ?? (opening ? data.list.find((c) => c.id === data.openId)?.title : "New chat");
  // The message box starts where this chat is working; a chat still being made keeps what you picked.
  const lastSaved = items.flatMap((i) => i.message ?? []).pop();
  const trying = !!about || lastSaved?.kind === "prototype";
  const wait = !!data.openId && !lastSaved;
  useEffect(() => {
    if (!wait) composer.getState().setWhere(trying ? "prototype" : "app");
  }, [composer, data.openId, trying, wait]);
  // Another chat opened from elsewhere (a frame's "Claude editing this page"): show it. A new chat that is saved with
  // its first message is still the same chat, and an open chat deleted from the list opens no other: the list stays.
  const shown = useRef(data.openId);
  useEffect(() => {
    if (shown.current !== null && data.openId !== null) setListing(false);
    shown.current = data.openId;
  }, [data.openId]);
  useEffect(
    () =>
      beforeCompose((r) =>
        flushSync(() => {
          setListing(false);
          setReviewing(false);
          if (r.newChat) chats?.open(null);
        }),
      ),
    [chats],
  );
  // What is new is never below the fold, unless you scrolled up to read; a message you sent, or another chat, always is.
  const body = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const last = items[items.length - 1];
  const tail = `${last?.message?.steps.length} ${last?.message?.status} ${last?.run?.state} ${!!last?.run && needsYou(last.run)}`;
  const sent = `${data.openId} ${live[live.length - 1]?.id} ${listing}`;
  useEffect(() => {
    follow.current = true;
  }, [sent]);
  useEffect(() => {
    if (last && follow.current && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [tail, last?.key, sent]);

  useArrivals(body, listing);

  if (listing && chats) return <ChatList chats={chats} data={data} runs={live} onOpen={() => setListing(false)} />;
  if (reviewing) return <ReviewsList runs={runs} onBack={() => setReviewing(false)} />;
  const working = items.flatMap((i) => (i.run && (i.run.state === "running" || i.run.state === "waiting") && !i.run.needs && !i.run.options ? [i.run.id] : []));
  return (
    <>
      <header className="v-ph ed-chat-ph">
        {chats && (
          <button type="button" className="ed-chat-back" data-testid="chat-list-open" onClick={() => setListing(true)}>
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9.5 3.5L5 8l4.500 4.500" />
            </svg>
            Chats
          </button>
        )}
        <h2 className="ed-ph-t">
          <b data-testid="chat-title">{title}</b>
        </h2>
        {chats && <NewChat onNew={() => chats.open(null)} />}
      </header>
      {chats && <Agents runs={runs} chats={chats} />}
      <ReviewsLine onOpen={() => setReviewing(true)} />
      <OutsideQuestions />
      <div
        className="ed-chat"
        data-testid="chat-body"
        ref={body}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        {items.length ? (
          <ThumbsContext.Provider value={snapshots ?? NO_SNAPSHOTS}>
            {items.map((i) => (
              <ChatEntry key={i.key} item={i} commands={runs.commands} last={i === last} />
            ))}
          </ThumbsContext.Provider>
        ) : opening ? (
          <p className="ed-chat-opening" role="status">
            Opening the chat…
          </p>
        ) : (
          <Empty original={data.original} prototype={where === "prototype"} />
        )}
      </div>
      <AboutNote />
      {(can(role, "prompt") || can(role, "comment")) && (
        <Composer
          store={composer}
          {...(about ? { about } : {})}
          {...(snapshots ? { snapshots } : {})}
          talking={items.length > 0}
          {...(working.length ? { onStop: () => runs.commands.stop?.(working) } : {})}
        />
      )}
    </>
  );
}

function NewChat({ onNew }: { onNew: () => void }) {
  return (
    <button type="button" className="v-ib ed-chat-new" aria-label="New chat" {...tip("New chat")} data-testid="chat-new" onClick={onNew}>
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
        <path d="M8 3v10M3 8h10" />
      </svg>
    </button>
  );
}

function Empty({ original, prototype }: { original: boolean; prototype: boolean }) {
  const frames = useDoc((d) => d.frames);
  const blank = useDoc((d) => d.pages.blank === true);
  const loaded = useDoc((d) => d.loaded);
  const focused = useView((v) => v.focusedFrame);
  const selection = useView((v) => v.selection);
  const drawing = useView((v) => v.draw !== null || v.drawSelection.length > 0);
  // Which design is open, once it is known.
  const list = useSession((s) => s.designs);
  const library = useLibraryTopic();
  if (prototype && !drawing) return <NewPrototype frames={frames} />;
  if (!loaded) return null;
  const words = chatWords({
    frames,
    focused,
    selection,
    drawing,
    library,
    original: list ? startsDesign(list) : original,
    direct: list?.open === ORIGINAL_APP && list.original.direct === true,
    blank,
  });
  return (
    <div className="ed-chat-empty" data-testid="chat-empty">
      <b>{words.title}</b>
      {words.lines.map((l) => (
        <p key={l}>{l}</p>
      ))}
      {words.suggestions.length > 0 && (
        <div className="ed-chat-try">
          {words.suggestions.map(({ text, page }) => (
            <button
              key={text}
              type="button"
              className="ed-chat-s"
              data-testid="chat-suggestion"
              onClick={() => compose({ text, ...(page ? { target: { frameId: page.id, name: page.name } } : {}) })}
            >
              {text}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Over the message box: the one page, or part of the library, that is open, so messages are about it. Closed, it comes back for another one. */
function AboutNote() {
  const frames = useDoc((d) => d.frames);
  const drawn = useDrawnScreens();
  const focused = useView((v) => v.focusedFrame);
  const library = useLibraryTopic();
  // A drawn screen is what messages are about while it is in the message.
  const inMessage = useDrawings((d) => !focused || d.attached.includes(focused));
  const [closed, setClosed] = useState<string | null>(null);
  const page = frames.find((f) => f.id === focused);
  const name = library ? library.name : (page ?? drawn.find((d) => d.id === focused))?.name;
  const key = library ? `library:${name}` : focused;
  useEffect(() => {
    if (!name) setClosed(null);
  }, [name]);
  if (!name || closed === key) return null;
  return (
    <div className="ed-chat-about" role="status" data-testid="chat-about">
      <span>
        {library ? null : "Only "}
        <b>{name}</b> is open.{library || page || inMessage ? " Messages are about it." : ""}
      </span>
      <button type="button" className="v-ib" aria-label="Close this note" data-testid="chat-about-close" onClick={() => setClosed(key)}>
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
        </svg>
      </button>
    </div>
  );
}

/** Every chat of the open design, newest first, with search. */
function ChatList({ chats, data, runs, onOpen }: { chats: ChatsHost; data: ChatsData; runs: readonly Run[]; onOpen: () => void }) {
  const design = useSession((s) => s.session);
  const deletes = useDeletes();
  const { context } = useCommands();
  const [q, setQ] = useState("");
  // Leaving the list puts every chat back in it.
  useEffect(() => () => chats.search(""), [chats]);
  const open = (id: string | null) => {
    chats.open(id);
    onOpen();
  };
  return (
    <>
      <header className="v-ph">
        <h2 className="ed-ph-t">
          <b>{design ? `Chats in ${design}` : "Chats"}</b>
        </h2>
        <button type="button" className="ed-chat-add" data-testid="chat-new" onClick={() => open(null)}>
          + New
        </button>
      </header>
      <label className="ed-chat-find">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <circle cx="7" cy="7" r="4.200" />
          <path d="M10.200 10.200L13.500 13.500" />
        </svg>
        <input
          type="search"
          placeholder="Search chats"
          aria-label="Search chats"
          data-testid="chat-search"
          autoFocus
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            chats.search(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            onOpen();
          }}
        />
      </label>
      <div className="ed-chat-list" data-testid="chat-list">
        {data.error && (
          <p className="ed-muted" role="alert">
            {data.error}
          </p>
        )}
        {!data.error && !data.list.length && (
          <p className="ed-muted">{q.trim() ? "No chat has those words." : "No chats yet. Your first message starts one."}</p>
        )}
        {data.list.map((c) => {
          const run = c.status === "running" ? runs.find((r) => r.chat === c.id && isLive(r) && !needsYou(r)) : undefined;
          return (
            <div key={c.id} className="ed-chat-item">
              <button
                type="button"
                className="ed-chat-row"
                data-testid="chat-row"
                aria-current={c.id === data.openId ? "true" : undefined}
                onClick={() => open(c.id)}
              >
                <span className="t">
                  <b>{c.title}</b>
                  <time dateTime={c.activeAt}>{agoText(c.activeAt)}</time>
                </span>
                <span className="s">{run ? <Doing work={workOf(run, undefined)} /> : chatLine(c)}</span>
              </button>
              {deletes && (
                <RowMenu
                  label={`More for ${c.title}`}
                  testId="chat-more"
                  className="ed-more--quiet"
                  items={[
                    ...(context ? [{ id: "context", label: "Save as context", run: () => void keepChat(context, c.id) }] : []),
                    { id: "delete", label: "Delete chat", danger: true, run: (opener) => void deletes.chat(c, opener) },
                  ]}
                />
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
