import { homedir } from "node:os";
import { doctor } from "../doctor.js";
import { doctorRedactor } from "../doctor-project.js";
import { feedbackRedactor, feedbackReport, FEEDBACK_REPO, inspaVersion, issueUrl, osLine, takeCrashToOffer, type FeedbackReport } from "../feedback.js";
import { readJsonBody } from "../http.js";
import { nodeWorkspaceFs } from "../workspace/index.js";
import { isRead, query, reply, type RouteFactory } from "./types.js";
import { projectFramework } from "./project-stack.js";

/** What the feedback routes reach outside for; tests replace them. */
export interface FeedbackRouteDeps {
  /** `inspa doctor`'s checklist for the project, as printed (read only, no --deep). */
  doctorText?: (root: string) => Promise<string>;
  env?: Record<string, string | undefined>;
  home?: string;
  version?: () => string;
  os?: () => string;
  framework?: (root: string) => string | null;
  repo?: string;
}

/** Runs `inspa doctor` in this process and keeps what it prints. Read only: nothing is installed, started or sent. */
export async function doctorText(root: string): Promise<string> {
  let out = "";
  try {
    await doctor({ out: (t) => void (out += t), err: () => {} }, { cwd: root });
  } catch (e) {
    out += `\n(doctor stopped: ${(e as Error).message})\n`;
  }
  return out;
}

/**
 * Send feedback and crash reports (#1506, FB-1; ../feedback.ts). Builds text and a link; sends nothing.
 * - `GET /api/feedback[?doing=...]` → {@link FeedbackReport}: version, OS, framework and `inspa doctor`, redacted,
 *   for the editor to show, let the person edit, and open on their click.
 * - `GET /api/feedback/crash` → `{ crash: FeedbackReport & { at } | null }`: the daemon's last uncaught error, offered
 *   once (the second call answers `null`).
 * - `POST /api/feedback/url` `{ title, body }` → `{ url }`: the person's edited text, redacted again and turned into
 *   the `issues/new` link (cut to fit).
 */
export function createFeedbackRoutes(deps: FeedbackRouteDeps = {}): RouteFactory {
  return (ctx) => {
    const env = deps.env ?? process.env;
    const redactFor = (root: string) => feedbackRedactor(doctorRedactor(root, nodeWorkspaceFs, env), deps.home ?? homedir());
    const facts = (root: string) => ({
      version: (deps.version ?? inspaVersion)(),
      os: (deps.os ?? osLine)(),
      framework: (deps.framework ?? ((r: string) => projectFramework(r) ?? null))(root),
    });
    const repo = deps.repo ?? FEEDBACK_REPO;
    return (req, res, path) => {
      if (path !== "/api/feedback" && path !== "/api/feedback/crash" && path !== "/api/feedback/url") return false;
      const root = ctx.projectRoot;
      if (!root) return reply(res, { error: "no project root" }, 404);
      const redact = redactFor(root);
      if (path === "/api/feedback/url") {
        if (req.method !== "POST") return reply(res, { error: "method not allowed" }, 405);
        void readJsonBody(req, { maxBytes: 256 * 1024 }).then(
          (raw) => {
            const b = (raw ?? {}) as { title?: unknown; body?: unknown };
            if (typeof b.title !== "string" || typeof b.body !== "string") return reply(res, { error: "title and body are text" }, 400);
            return reply(res, { url: issueUrl(redact(b.title), redact(b.body), repo) });
          },
          (e: Error) => reply(res, { error: e.message }, 400),
        );
        return true;
      }
      if (!isRead(req)) return reply(res, { error: "method not allowed" }, 405);
      if (path === "/api/feedback/crash") {
        const crash = takeCrashToOffer(root);
        if (!crash) return reply(res, { crash: null });
        const report: FeedbackReport = feedbackReport({ kind: "crash", where: crash.where, stack: crash.stack, ...facts(root) }, redact, repo);
        return reply(res, { crash: { ...report, at: crash.at } });
      }
      const doing = query(req).get("doing") ?? "";
      void (deps.doctorText ?? doctorText)(root).then(
        (text) => reply(res, feedbackReport({ kind: "feedback", doing, doctor: text, ...facts(root) }, redact, repo)),
        (e: Error) => reply(res, { error: e.message }, 500),
      );
      return true;
    };
  };
}
