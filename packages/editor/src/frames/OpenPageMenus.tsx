/**
 * The open page's two menus: its size (Desktop, Tablet, Phone, each with its width × height, or one typed by hand) and
 * its state (the looks the page really has, by name, with its pinned ones after them).
 */
import type { ReactNode } from "react";
import type { Frame } from "../doc.js";
import { useDoc } from "../stores.js";
import { tip } from "../surfaces/tips.js";
import { undoRouter } from "../undo/undoRouter.js";
import { useAppViewports, useFrameCommands, useFrameFacts } from "./facts.js";
import { Chevron, ChipMenu, useChipMenu } from "./SizeChip.js";
import { SizeFields } from "./SizeFields.js";
import { canvasSizes, makeRoom, noteTyped, sizeRows, sizeText } from "./sizes.js";
import { menuStates, shownState, stateName } from "./states.js";
import "./frame-states.css";

function Picker({
  label,
  testId,
  value,
  face,
  children,
}: {
  label: string;
  testId: string;
  value: string;
  face: ReactNode;
  children: (close: () => void) => ReactNode;
}) {
  const { chip, at, toggle, close } = useChipMenu(12);
  return (
    <>
      <button
        ref={chip}
        type="button"
        className="ed-tool pg-drop"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={!!at}
        data-testid={testId}
        data-value={value}
        onClick={toggle}
      >
        {face}
        <Chevron />
      </button>
      {at && (
        <ChipMenu
          label={label.split(":")[0]!}
          at={at}
          opener={chip.current}
          testId={`${testId}-menu`}
          onClose={(refocus) => {
            // A press outside takes the menu away before the field in it hears that it lost the keyboard.
            if (!refocus) (document.activeElement as HTMLElement | null)?.blur();
            close(refocus);
          }}
        >
          {children(() => close(true))}
        </ChipMenu>
      )}
    </>
  );
}

function Choice({ id, on, onPick, children }: { id: string; on: boolean; onPick: () => void; children: ReactNode }) {
  return (
    <div
      role="menuitemradio"
      aria-checked={on}
      tabIndex={-1}
      className={`v-li${on ? " v-li--on" : ""}`}
      data-item={id}
      onClick={onPick}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        onPick();
      }}
    >
      {children}
    </div>
  );
}

export function SizePicker({ page }: { page: Frame }) {
  const { resize, move } = useFrameCommands();
  const frames = useDoc((s) => s.frames);
  const sizes = sizeRows(useAppViewports(), true, page.h, canvasSizes(page, frames)).sort((a, b) => b.width - a.width);
  if (!resize) return <span className="ed-mono pg-w">{sizeText(page.w, page.h)}</span>;
  const now = sizes.find((d) => d.width === page.w && d.height === page.h);
  const typed = (w: number, h: number) => {
    noteTyped(page.id, w, h);
    undoRouter.asOne(() => {
      for (const m of move ? makeRoom(page, w, h, frames) : []) move!(m.id, m.x, m.y);
      resize(page.id, w, h);
    });
  };
  const name = now?.label ?? "Custom";
  return (
    <Picker
      label={`Size: ${name}, ${sizeText(page.w, page.h)}`}
      testId="open-page-size"
      value={name}
      face={
        <>
          {name}
          <span className="pg-res">{sizeText(page.w, page.h)}</span>
        </>
      }
    >
      {(close) => (
        <>
          {sizes.map((d) => (
            <Choice
              key={d.id}
              id={d.label}
              on={d === now}
              onPick={() => {
                close();
                if (d !== now) resize(page.id, d.width, d.height);
              }}
            >
              <span>{d.label}</span>
              <span className="r">{d.hint}</span>
            </Choice>
          ))}
          <div className="v-sep" role="separator" />
          <div className="pg-custom">
            <span>Custom</span>
            <SizeFields key={page.id} w={page.w} h={page.h} onSize={typed} />
          </div>
        </>
      )}
    </Picker>
  );
}

export function StatePicker({ page }: { page: Frame }) {
  const facts = useFrameFacts(page.id);
  const { switchState, deletePinned } = useFrameCommands();
  // Until every state is known the list could still change under the pointer.
  if (!facts || facts.statesPending || !switchState) return null;
  const states = menuStates(facts.states);
  const now = shownState(facts);
  if (states.length < 2) return null;
  const name = now ? stateName(now) : "Normal";
  return (
    <Picker label={`State: ${name}`} testId="open-page-state" value={now?.id ?? ""} face={name}>
      {(close) =>
        states.map((s) => (
          <Choice
            key={s.id}
            id={s.id}
            on={s === now}
            onPick={() => {
              close();
              if (s !== now) switchState(page.id, s.id);
            }}
          >
            {s.thumbnail ? <img className="v-tn" src={s.thumbnail} alt="" /> : <span className="v-tn v-tn--loading" aria-hidden="true" />}
            <span>{stateName(s)}</span>
            {s.kind === "pinned" && deletePinned && (
              <button
                type="button"
                className="v-ib ed-state-delete"
                aria-label={`Delete ${s.label}`}
                data-testid="state-delete"
                {...tip("Delete")}
                onClick={(e) => {
                  e.stopPropagation();
                  close();
                  deletePinned(page.id, s.id);
                }}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5M7 7v3.5M9 7v3.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            )}
          </Choice>
        ))
      }
    </Picker>
  );
}
