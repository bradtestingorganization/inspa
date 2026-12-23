/** One write of the project's files as one step in History, for the routes that change files without the agent. */
import type { ServerResponse } from "node:http";
import { checkpoint, handEditedFiles, historyStep, isEditRunning, type SessionStep } from "@inspa/core";
import type { EditApiOptions } from "../edit-api.js";
import { sendJson } from "../http.js";

export interface Written {
  kind: SessionStep["kind"];
  message: string;
  files: string[];
  component?: string;
  /** What the answer carries besides the message. */
  body?: Record<string, unknown>;
}

/** Answers 409 while another edit runs; else writes, records the step and answers with its number. */
export function stepRecorder(opts: EditApiOptions) {
  const { root } = opts;
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);
  return async (res: ServerResponse, route: string | undefined, write: () => Promise<Written> | Written): Promise<void> => {
    if (busy || isEditRunning(root) || opts.session?.isBusy())
      return sendJson(res, 409, { error: "Another edit is still running. Wait for it to finish, then try again.", reason: "busy" });
    busy = true;
    try {
      const session = await opts.session?.ensure().catch(() => undefined);
      if (session) {
        try {
          if ((await handEditedFiles(session)).length) await checkpoint(session, { kind: "manual", summary: "Edits made outside Inspa" });
        } catch {
          /* best effort */
        }
      }
      const { kind, message, files, component, body } = await write();
      opts.history?.add(historyStep({ prompt: message, files, summary: message }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, { kind, prompt: message, summary: message, ...(component ? { component } : {}), ...(route ? { route } : {}) });
          step = session.cur;
        } catch {
          /* the files are changed; it just isn't a step */
        }
      }
      sendJson(res, 200, { ok: true, message, files, ...(step === undefined ? {} : { step }), ...body });
    } finally {
      busy = false;
    }
  };
}
