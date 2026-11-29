/**
 * The project island's popovers, one at a time, as kit floating panels (`.e-panel`) under the island:
 *
 * - **Main menu** (the mark): back to your projects, and back to the classic editor while the new one is behind its
 *   switch.
 * - **History** (the step counter): the session's steps, newest first; the step the files are at is marked, and the
 *   undone ones after it are dimmed.
 *
 * Motion (docs/polish.md, "Menus, popovers"): it comes in from the island's side (the kit's `[data-starting-style]`
 * pose, 140 ms ease-out); a second popover while one is open swaps with no animation. Escape and a press anywhere
 * outside close it at once and give focus back to the button that opened it.
 */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { historyLabel } from "./session.js";
import { useCommands, useSession, useView, useViewApi } from "./stores.js";
import type { Popover } from "./view.js";

/** Which island button opens each popover, to give focus back to it. */
const TRIGGER: Record<Popover, string> = { menu: "editor-mark", history: "editor-steps", zoom: "editor-zoom-pct" };

export function Popovers() {
  const popover = useView((s) => s.popover);
  const view = useViewApi();
  /** The popover open before this one: a swap shows the new one in place, with no animation. */
  const last = useRef<Popover | null>(null);
  const swapped = popover !== null && last.current !== null && last.current !== popover;
  useEffect(() => {
    last.current = popover;
  }, [popover]);

  useEffect(() => {
    if (!popover) return;
    const trigger = () => document.querySelector<HTMLElement>(`[data-testid="${TRIGGER[popover]}"]`);
    const close = (refocus: boolean) => {
      view.getState().open(null);
      if (refocus) trigger()?.focus();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      close(true);
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      // The island's own buttons toggle it themselves.
      if (t?.closest(".ed-pop, .ed-isl")) return;
      close(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [popover, view]);

  if (popover === "menu") return <MainMenu animate={!swapped} />;
  if (popover === "history") return <History animate={!swapped} />;
  return null;
}

/** A kit floating panel under the project island that slides in from its pose on mount (unless `animate` is off). */
function Pop({
  label,
  role,
  animate,
  testId,
  className,
  children,
}: {
  label: string;
  role: "menu" | "dialog";
  animate: boolean;
  testId: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !animate) return;
    el.setAttribute("data-starting-style", "");
    // Two frames: the pose is drawn once before it is let go, so the transition runs from it.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => el.removeAttribute("data-starting-style"));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [animate]);
  return (
    <section ref={ref} className={`e-panel e-panel--l ed-pop ${className ?? ""}`} role={role} aria-label={label} data-testid={testId}>
      {children}
    </section>
  );
}

function MainMenu({ animate }: { animate: boolean }) {
  const { home, classic } = useCommands();
  const view = useViewApi();
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  const run = (cmd: (() => void) | undefined) => () => {
    view.getState().open(null);
    cmd?.();
  };
  return (
    <Pop label="inspa menu" role="menu" animate={animate} testId="editor-menu" className="ed-menu">
      <div className="ed-menu-items">
        <button ref={first} type="button" role="menuitem" className="e-row ed-item" disabled={!home} onClick={run(home)} data-testid="editor-menu-home">
          Your projects
        </button>
        <button type="button" role="menuitem" className="e-row ed-item" disabled={!classic} onClick={run(classic)} data-testid="editor-menu-classic">
          Use the classic editor
        </button>
      </div>
    </Pop>
  );
}

function History({ animate }: { animate: boolean }) {
  const steps = useSession((s) => s.steps);
  const cur = useSession((s) => s.cur);
  const newestFirst = [...steps].reverse();
  return (
    <Pop label="History" role="dialog" animate={animate} testId="editor-history" className="ed-history">
      <div className="e-ph">
        <b>History</b>
        <span className="ed-small" data-testid="editor-history-count">
          {historyLabel(cur, steps.length)}
        </span>
      </div>
      {newestFirst.length === 0 ? (
        <p className="ed-empty" data-testid="editor-history-empty">
          Every change you or an agent makes lands here as a step you can go back to.
        </p>
      ) : (
        <ol className="ed-steps-list" aria-label="Steps, newest first">
          {newestFirst.map((s) => {
            const undone = s.n > cur;
            return (
              <li
                key={s.n}
                className={s.n === cur ? "e-row e-row--on ed-step" : "e-row ed-step"}
                data-undone={undone ? "" : undefined}
                aria-current={s.n === cur ? "step" : undefined}
                data-testid="editor-step"
                title={[s.label, s.author, s.route].filter(Boolean).join(" · ")}
              >
                <span className="ed-step-label">{s.label}</span>
                <span className="r">{undone ? "undone" : (s.author ?? `#${s.n}`)}</span>
              </li>
            );
          })}
        </ol>
      )}
    </Pop>
  );
}
