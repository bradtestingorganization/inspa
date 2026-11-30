/**
 * "Make code" on a blank draft's header (#236, FR-9; master doc › MODE-Drafts): turns the arrangement into on-system
 * flex/grid code in `inspa/drafts/<name>/`, then says where it went. Only a blank draft with something placed shows it.
 * Joins every header through `registerFrameChip` (order 7, after the take chip).
 */
import { useState } from "react";
import type { Frame } from "../doc.js";
import { useFrameCommands, useFrameFacts } from "../frames/facts.js";
import { registerFrameChip, type FrameChip } from "../frames/FrameHeader.js";

type Status = { kind: "busy" } | { kind: "done" | "error"; text: string };

export function MakeCodeChip({ frame }: { frame: Frame }) {
  const blank = useFrameFacts(frame.id)?.blank;
  const make = useFrameCommands().blank?.makeCode;
  const [status, setStatus] = useState<Status | null>(null);
  if (!blank || !make) return null;
  const run = async () => {
    setStatus({ kind: "busy" });
    try {
      const r = await make(frame.id);
      const n = `${r.items} component${r.items === 1 ? "" : "s"}`;
      setStatus({
        kind: "done",
        text: r.offToken ? `Code for ${n}: ${r.file}, with ${r.offToken} value${r.offToken === 1 ? "" : "s"} off your tokens` : `Code for ${n}: ${r.file}`,
      });
    } catch (e) {
      setStatus({ kind: "error", text: `Couldn't make code: ${e instanceof Error ? e.message : String(e)}` });
    }
  };
  return (
    <>
      <button
        type="button"
        className="v-chip v-chip--on"
        data-testid="editor-frame-make-code"
        disabled={!blank.items.length || status?.kind === "busy"}
        title="Turn this arrangement into flex/grid code with your tokens"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => void run()}
      >
        Make code
      </button>
      {status && status.kind !== "busy" && (
        <span className="m" role={status.kind === "error" ? "alert" : "status"} data-testid="editor-frame-make-code-status">
          {status.text}
        </span>
      )}
    </>
  );
}

export const MAKE_CODE_CHIP: FrameChip = { id: "make-code", order: 7, kind: "other", Chip: MakeCodeChip };

registerFrameChip(MAKE_CODE_CHIP);
