/**
 * What agents outside Inspa ask (`inspa mcp`'s `ask_designer`, from a terminal or a code editor): a card each at the top
 * of Chat, answered like the chat's own questions. The feed says so when Chat is closed or Inspa is in the background.
 */
import type { AgentQuestion } from "@inspa/protocol";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { useCommands, useViewApi } from "../stores.js";
import { browserNotify, inBackground, type NotifyCommand } from "../surfaces/notify.js";
import { toast } from "../surfaces/toasts.js";
import { announce } from "../regions.js";
import { panelLink } from "./panelLink.js";

/** The host says it when a question was asked, answered or withdrawn. */
export const QUESTIONS_CHANGED = "inspa:questions-changed";

const useQuestions = create<{ list: AgentQuestion[] }>(() => ({ list: [] }));

/** The agent by the name people know it by; it named itself in its MCP client (`claude-code`, `codex-mcp-client`). */
export function askerName(client: string): string {
  if (/claude/i.test(client)) return "Claude Code";
  if (/codex|openai/i.test(client)) return "Codex";
  if (/cursor/i.test(client)) return "Cursor";
  return client === "mcp-client" ? "Your agent" : client;
}

async function read(): Promise<AgentQuestion[]> {
  const res = await fetch("/api/questions");
  const { questions } = (await res.json()) as { questions?: AgentQuestion[] };
  return res.ok && Array.isArray(questions) ? questions : [];
}

export function OutsideQuestionsFeed() {
  const view = useViewApi();
  const { notify } = useCommands() as { notify?: NotifyCommand };
  useEffect(() => {
    let gone = false;
    const load = () =>
      read().then(
        (list) => {
          if (gone) return;
          const had = new Set(useQuestions.getState().list.map((q) => q.id));
          useQuestions.setState({ list });
          for (const q of list) {
            if (had.has(q.id)) continue;
            const panels = panelLink(view);
            const answer = () => panelLink(view)?.getState().setOpen("chat");
            const title = `${askerName(q.agent)} asks you something`;
            announce(`${title}: ${q.question}`, true);
            if (inBackground()) (notify ?? browserNotify)({ title, body: q.question, tag: `inspa-question-${q.id}` }, answer);
            if (panels?.getState().open !== "chat") toast(title, { action: { label: "Answer", run: answer } });
          }
        },
        () => undefined, // Asked again at the next change.
      );
    void load();
    window.addEventListener(QUESTIONS_CHANGED, load);
    return () => {
      gone = true;
      window.removeEventListener(QUESTIONS_CHANGED, load);
    };
  }, [view, notify]);
  return null;
}

export function OutsideQuestions() {
  const list = useQuestions((s) => s.list);
  if (!list.length) return null;
  return (
    <section className="ed-outside" aria-label="Questions from other agents" data-testid="outside-questions">
      {list.map((q) => (
        <Question key={q.id} q={q} />
      ))}
    </section>
  );
}

function Question({ q }: { q: AgentQuestion }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const send = async (answer: string) => {
    if (!answer.trim() || busy) return;
    setBusy(true);
    setFailed(false);
    const res = await fetch("/api/questions/answer", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ questionId: q.id, answer: answer.trim() }),
    }).catch(() => null);
    // Answered in another window, or its agent went on without it.
    if (res?.ok || res?.status === 404) return useQuestions.setState((s) => ({ list: s.list.filter((x) => x.id !== q.id) }));
    setBusy(false);
    setFailed(true);
  };
  return (
    <form
      className="ed-ask"
      data-testid="outside-question"
      aria-label={`${askerName(q.agent)} asks`}
      onSubmit={(e) => {
        e.preventDefault();
        void send(text);
      }}
    >
      <p>
        {askerName(q.agent)} asks
        <br />
        <b>{q.question}</b>
      </p>
      {!!q.options?.length && (
        <div className="a">
          {q.options.map((a, i) => (
            <button key={a} type="button" className={`v-act${i ? "" : " v-act--primary"}`} disabled={busy} onClick={() => void send(a)}>
              {a}
            </button>
          ))}
        </div>
      )}
      <div className="ed-ask-line">
        <input
          aria-label="Your answer"
          value={text}
          placeholder={q.options?.length ? "Something else" : "Your answer"}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="v-act" disabled={busy || !text.trim()}>
          Answer
        </button>
      </div>
      {failed && (
        <p className="ed-ask-error" role="alert">
          Your answer didn't get through. Check that Inspa is still open, then try again.
        </p>
      )}
    </form>
  );
}
