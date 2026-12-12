/**
 * Try it on a sample app (ON-5, #1393): one row on the launcher home that opens Ledgerly, the demo app, so a new
 * person sees their app on the canvas before pointing inspa at their own code.
 *
 * The sample is the launcher server's (engine, `routes/sample.ts`; the bundled template is platform #1396):
 *
 *   GET  /api/launcher/sample → { sample: { name } | null }   is there a sample to open on this computer
 *   POST /api/launcher/sample → { path, name }                 a copy the person can edit, made on first use
 *
 * The row is drawn only when GET names a sample: a launcher without the route (404), or with no sample shipped,
 * shows nothing, so the row never offers what can't open. Opening goes through the shell's `open`, like any folder,
 * so the install step installs the sample's dependencies on first use, with progress (founder, #1396 option b).
 */
import { useEffect, useRef, useState } from "react";
import { EmptyState } from "../../../EmptyState.js";
import { LauncherApiError } from "../../api.js";
import { useLauncher } from "../../context.js";
import type { LauncherScreen } from "../index.js";
import "./sample.css";

export const SAMPLE_ROUTE = "/api/launcher/sample";

/** What GET answers: the sample's name when there is one. */
export function sampleOf(answer: unknown): { name: string } | null {
  const sample = (answer as { sample?: { name?: unknown } | null } | null | undefined)?.sample;
  return sample && typeof sample.name === "string" && sample.name.trim() ? { name: sample.name.trim() } : null;
}

const NOT_READY = "The sample app couldn't be made ready. Try again, or open a folder of your own.";

function SampleApp() {
  const { api, open, opening } = useLauncher();
  const [sample, setSample] = useState<{ name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    // Asked inside a promise, so an api that answers nothing (or throws at once) is "no sample" too.
    void Promise.resolve()
      .then(() => api.get(SAMPLE_ROUTE))
      .then(
        (answer) => live.current && setSample(sampleOf(answer)),
        // No route (an older launcher) or no sample shipped: the row stays away.
        () => undefined,
      );
    return () => {
      live.current = false;
    };
  }, [api]);

  if (!sample) return null;

  // Not `disabled` while busy: a disabled button drops keyboard focus to <body>, and the shell gives focus back after
  // Cancel or a failed open only to what had it in the home.
  const waiting = busy || opening !== null;
  const start = async () => {
    if (waiting) return;
    setBusy(true);
    setError(null);
    try {
      const made = (await api.post(SAMPLE_ROUTE)) as { path?: unknown } | null;
      if (!live.current) return;
      if (typeof made?.path !== "string" || !made.path) throw new Error(NOT_READY);
      open(made.path);
    } catch (e) {
      if (live.current) setError(e instanceof LauncherApiError && e.message ? e.message : NOT_READY);
    } finally {
      if (live.current) setBusy(false);
    }
  };

  return (
    <EmptyState
      className="ipl-sample"
      data-testid="launcher-sample"
      title="Try it on a sample app"
      line={`${sample.name}, a small invoicing app, opens on the canvas. Change anything: it's your own copy.`}
      action={
        <div className="ipl-sample-action">
          <button
            type="button"
            className="ip-continue"
            data-testid="launcher-sample-open"
            onClick={() => void start()}
            aria-disabled={waiting || undefined}
            aria-describedby={error ? "ipl-sample-error" : undefined}
          >
            {busy ? `Getting ${sample.name} ready…` : `Open ${sample.name}`}
          </button>
          {error ? (
            <p className="ipl-sample-error" id="ipl-sample-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      }
    />
  );
}

/** Right under Open a project (order 10): the other way in for someone with no app at hand. */
export const screen: LauncherScreen = {
  id: "sample",
  order: 12,
  Component: SampleApp,
};
