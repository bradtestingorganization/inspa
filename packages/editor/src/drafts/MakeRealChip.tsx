/**
 * "Make it real" on a blank draft's header (FR-19, #722; master doc › Decisions › Words, Context, Wireframe kit;
 * Terms › Make it real: "link it to a repo and choose where it lands"). Opens the repo picker (this project first,
 * then the projects this computer has opened); picking one links the draft to it: its wireframe parts become that
 * project's components and its context moves into the project. The canvas never moves. No git words.
 * What happened is a toast (SF-4). Joins every header through `registerFrameChip` (order 8, after Make code).
 */
import { useRef, useState } from "react";
import type { Frame } from "../doc.js";
import { useFrameCommands, useFrameFacts } from "../frames/facts.js";
import { registerFrameChip, type FrameChip } from "../frames/FrameHeader.js";
import { ChipMenu } from "../frames/SizeChip.js";
import { toast } from "../surfaces/toasts.js";
import "./blank-draft.css";

type Target = { path: string; name: string; here: boolean };
type Status = { kind: "busy" } | { kind: "pick"; targets: readonly Target[]; at: { x: number; y: number } };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the chip says once the draft is linked. */
export function linkedText(r: { name: string; swapped: number; kept: number; context: number }): string {
  const parts = [`${plural(r.swapped, "part uses", "parts use")} its components`];
  if (r.kept) parts.push(`${plural(r.kept, "part stays", "parts stay")} wireframe`);
  if (r.context) parts.push(`${plural(r.context, "context file", "context files")} moved`);
  return `Linked to ${r.name}: ${parts.join(", ")}`;
}

/**
 * Where the picker drops from when another button opened it (the people island's Make it real sets `data-anchor` to
 * "x,y" before it clicks this chip): read once, then cleared. Null means the chip itself was pressed.
 */
export function anchorFrom(el: HTMLElement | null): { x: number; y: number } | null {
  const v = el?.dataset.anchor;
  if (!el || v === undefined) return null;
  delete el.dataset.anchor;
  const [x, y] = v.split(",").map(Number);
  return Number.isFinite(x) && Number.isFinite(y) ? { x: x!, y: y! } : null;
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function MakeRealChip({ frame }: { frame: Frame }) {
  const blank = useFrameFacts(frame.id)?.blank;
  const commands = useFrameCommands().blank;
  const [status, setStatus] = useState<Status | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const picking = status?.kind === "pick";
  if (!blank || !commands?.linkTargets || !commands.makeReal) return null;
  const { linkTargets, makeReal } = commands;
  const open = async () => {
    if (picking) return setStatus(null);
    const from = anchorFrom(opener.current);
    setStatus({ kind: "busy" });
    try {
      const targets = await linkTargets(frame.id);
      const r = opener.current?.getBoundingClientRect();
      const at = from ?? { x: r?.left ?? 0, y: (r?.bottom ?? 0) + 4 };
      if (targets.length) return setStatus({ kind: "pick", targets, at });
      setStatus(null);
      toast("No project to link it to yet: open one in inspa first");
    } catch (e) {
      setStatus(null);
      toast(`Couldn't make it real: ${reason(e)}`);
    }
  };
  const pick = async (t: Target) => {
    setStatus({ kind: "busy" });
    try {
      toast(linkedText(await makeReal(frame.id, t.path)));
    } catch (e) {
      toast(`Couldn't make it real: ${reason(e)}`);
    }
    setStatus(null);
  };
  return (
    <span className="ed-mr">
      <button
        ref={opener}
        type="button"
        className="v-chip"
        data-testid="editor-frame-make-real"
        aria-haspopup="menu"
        aria-expanded={picking}
        disabled={status?.kind === "busy"}
        title="Link this draft to a repo: it uses that repo's components and its context moves there"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => void open()}
      >
        Make it real
      </button>
      {status?.kind === "pick" && (
        <ChipMenu
          label="Link to a repo"
          at={status.at}
          opener={opener.current}
          testId="editor-make-real-picker"
          onClose={(refocus) => {
            setStatus(null);
            if (refocus) opener.current?.focus();
          }}
        >
          <div className="v-gh">Link to a repo</div>
          {status.targets.map((t) => (
            <button
              key={t.path}
              type="button"
              role="menuitem"
              className="v-li ed-mr-row"
              data-testid="editor-make-real-target"
              title={t.path}
              onClick={() => void pick(t)}
            >
              <span>{t.name}</span>
              {t.here && <span className="v-kind">This project</span>}
            </button>
          ))}
        </ChipMenu>
      )}
    </span>
  );
}

export const MAKE_REAL_CHIP: FrameChip = { id: "make-real", order: 8, kind: "other", Chip: MakeRealChip };

registerFrameChip(MAKE_REAL_CHIP);
