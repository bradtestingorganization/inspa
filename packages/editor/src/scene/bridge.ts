/**
 * The editor's side of the draft host (DR-7): feeds one draft's iframe from the scene doc. A change made through
 * `apply` goes out as a patch of that one op; anything else that changes the doc (undo, redo, a teammate's edit) goes
 * out as a fresh `init` of the whole scene. Neither writes a file or remounts the iframe. The host's replies come in
 * through `receive` (pass only messages whose source is this draft's iframe).
 */
import type * as Y from "yjs";
import {
  DRAFT_HOST_VERSION,
  DraftToEditorMessageSchema,
  type DraftToHostMessage,
  type SceneOp,
} from "@inspa/protocol";
import { applyOp, saveScene } from "./yscene.js";

export interface DraftBridge {
  /** Apply one op to the doc and patch the host. Throws like `applyOp` and sends nothing then. */
  apply(op: SceneOp, origin?: unknown): void;
  /** A message from the host's window. Returns false for one that isn't the draft-host protocol. */
  receive(data: unknown): boolean;
  /** The project's tokens for the host's CSS custom properties (name with its `--`, value as declared). */
  setTokens(tokens: Readonly<Record<string, string>>): void;
  /** Which layers the host outlines. */
  select(ids: readonly string[]): void;
  /** The host's last acknowledged patch (0 right after `init`). */
  readonly applied: number;
  dispose(): void;
}

export interface BridgeOptions {
  post(message: DraftToHostMessage): void;
  /** The host drew a click on a layer (or on nothing: null). */
  onPick?(id: string | null, additive: boolean): void;
  onError?(message: string): void;
}

export function createDraftBridge(doc: Y.Doc, opts: BridgeOptions): DraftBridge {
  let ready = false;
  let seq = 0;
  let applied = 0;
  let selection: readonly string[] = [];
  let pending: SceneOp | null = null;
  let tokens: Readonly<Record<string, string>> = {};
  const init = () =>
    opts.post({ type: "inspa:draft-init", host: DRAFT_HOST_VERSION, scene: saveScene(doc), selection: [...selection], tokens: { ...tokens } });
  const onTransaction = () => {
    if (!ready) return; // the host gets the whole scene when it says ready
    if (pending) opts.post({ type: "inspa:draft-patch", host: DRAFT_HOST_VERSION, seq: ++seq, ops: [pending] });
    else init();
  };
  doc.on("afterTransaction", onTransaction);
  return {
    apply(op, origin) {
      pending = op;
      try {
        applyOp(doc, op, origin);
      } finally {
        pending = null;
      }
    },
    receive(data) {
      const m = DraftToEditorMessageSchema.safeParse(data);
      if (!m.success) return false;
      switch (m.data.type) {
        case "inspa:draft-ready":
          ready = true;
          seq = 0;
          init();
          break;
        case "inspa:draft-applied":
          applied = m.data.seq;
          if (m.data.error) opts.onError?.(m.data.error);
          break;
        case "inspa:draft-pick":
          opts.onPick?.(m.data.id, !!m.data.additive);
      }
      return true;
    },
    setTokens(next) {
      tokens = next;
      if (ready) init();
    },
    select(ids) {
      selection = ids;
      if (ready) opts.post({ type: "inspa:draft-select", host: DRAFT_HOST_VERSION, ids: [...ids] });
    },
    get applied() {
      return applied;
    },
    dispose: () => doc.off("afterTransaction", onTransaction),
  };
}
