/** The one line that says what an agent is doing now, in the open chat, the rows of other chats and the list of chats. */
import { useEffect, useRef, useState } from "react";
import { workTime, workWords, type Work } from "./work.js";
import "./work.css";

/**
 * The words, which change once a second at most however fast the steps come. Decoration for a screen reader: whoever
 * draws them says the step itself.
 */
function WorkWords({ work, since }: { work: Work; since?: number }) {
  const newest = useRef(work);
  newest.current = work;
  const [s, set] = useState(() => ({ work, from: Date.now(), now: Date.now() }));
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      const next = newest.current;
      set((was) => (was.work.text === next.text ? { ...was, now } : { work: next, from: now, now }));
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  // Stop answers at once.
  const words = work.kind === "still" ? work.text : workWords(s.work, (s.now - s.from) / 1000);
  return (
    <span className="ed-work-l" aria-hidden="true">
      <span key={words} className="ed-work-w" data-testid="work-words">
        {words}
      </span>
      {since !== undefined && <time>{workTime(s.now - since)}</time>}
    </span>
  );
}

/** The words in a row of another chat, where a screen reader reads the step as part of the row. */
export function Doing({ work }: { work: Work }) {
  return (
    <span className="ed-work-row">
      <span className="ed-work-said">{work.text}</span>
      <WorkWords work={work} />
    </span>
  );
}

/** The line in the open chat, with the agent's spark in front and how long it has worked at the end. */
export function WorkLine({ work, since }: { work: Work; since?: number }) {
  return (
    <div className="ed-work" data-testid="chat-work">
      <span className="ed-work-said" role="status">
        {work.text}
      </span>
      <i aria-hidden="true" />
      <WorkWords work={work} {...(since === undefined ? {} : { since })} />
    </div>
  );
}
