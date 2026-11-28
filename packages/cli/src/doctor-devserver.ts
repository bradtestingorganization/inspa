/**
 * `inspa doctor`: does this project's dev server start? (#1447)
 *
 * The same steps `inspa` takes (./attach/connect.ts), and the same words when they fail:
 * - a dev server of this project is already running: doctor says so and starts nothing;
 * - otherwise doctor runs the project's dev command, waits until the server is ready, and stops it
 *   again (the whole process tree) before it reports. A failed start is already stopped. Ctrl+C, a
 *   closed terminal (SIGHUP) or a kill (SIGTERM) while it waits stops the server too (./attach/cleanup.ts);
 * - a start that fails is a problem (✗) with what happened, why, the fix, and the output lines the
 *   diagnosis rests on;
 * - a folder Inspa does not recognise, or a project with no dev script, is a warning: nothing was tried.
 */
import type { CheckResult } from "@inspa/core";
import { ConnectError, PASS_URL_HINT, planDevServer, type ConnectDeps, type DevServerPlan } from "./attach/connect.js";
import { evidenceLines, lastErrorLines } from "./attach/failure.js";

/** One line of doctor's checklist; the dev server check adds `why` and `evidence` to a failure. */
export interface DoctorLine extends Omit<CheckResult, "id"> {
  /** Stable, documented in https://inspa.app/docs/cli.html: core's ids, "dev-server", and the project checks' (./doctor-project.ts). */
  id: CheckResult["id"] | "dev-server" | (string & {});
  /** How we know. Printed above the fix. */
  why?: string;
  /** Output lines the failure rests on. Printed under the fix. */
  evidence?: string[];
  /** True when `evidence` is the end of the output and not the lines a cause was read from. */
  evidenceIsTail?: boolean;
  /** The last error the output holds, when `evidence` does not already show it. Printed last. */
  lastError?: string[];
}

export interface DevServerCheckOptions extends ConnectDeps {
  /** How long the server may take to be ready (default: 60 s). */
  timeoutMs?: number;
}

/** Check the dev server of the project in `cwd`. `progress` gets the "Starting your dev server" line. Never throws. */
export async function checkDevServer(cwd: string, progress: (text: string) => void, options: DevServerCheckOptions = {}): Promise<DoctorLine> {
  const id = "dev-server" as const;
  let plan: DevServerPlan;
  try {
    plan = planDevServer({
      ...options,
      cwd,
      out: (text) => {
        if (text.startsWith("Starting your dev server")) progress(text);
      },
    });
  } catch (e) {
    return {
      id,
      ok: false,
      severity: "warning",
      message: `Dev server not tried: ${(e as Error).message.split("\n")[0]}`,
      fix: `Run \`inspa doctor\` in your app's folder. If the app is not one Inspa recognises, ${PASS_URL_HINT}.`,
    };
  }
  const { project } = plan;
  if (!project.devScript) {
    return {
      id,
      ok: false,
      severity: "warning",
      message: 'Dev server not tried: package.json has no "dev", "start", "develop" or "serve" script that runs a dev server.',
      fix: `Add one, or ${PASS_URL_HINT}: \`inspa --url http://localhost:${project.port ?? 3000}\`.`,
    };
  }
  const command = `${project.packageManager} run ${project.devScript.name}`;

  // Ctrl+C, a closed terminal or a kill while doctor waits: ./attach/cleanup.ts stops the server it started.
  try {
    const dev = await plan.connect();
    if (dev.how === "started") {
      await dev.stop();
      return { id, ok: true, message: `Your dev server starts (\`${command}\`, at ${dev.url}). Doctor stopped it again.` };
    }
    return { id, ok: true, message: `Your dev server is running at ${dev.url}. Doctor did not start another one.` };
  } catch (e) {
    const failure = e instanceof ConnectError ? e.failure : undefined;
    if (!failure) return { id, ok: false, severity: "error", message: `Your dev server could not be checked: ${(e as Error).message}` };
    return {
      id,
      ok: false,
      severity: "error",
      // "Listening, but Inspa could not tell" is a start that did not work for Inspa, not a server that is down.
      message: failure.kind === "listening-not-recognised" ? failure.what : `Your dev server does not start (\`${command}\`): ${failure.what}`,
      why: failure.why,
      fix: failure.fix,
      evidence: evidenceLines(failure),
      evidenceIsTail: failure.evidenceIsTail,
      lastError: lastErrorLines(failure),
    };
  }
}
