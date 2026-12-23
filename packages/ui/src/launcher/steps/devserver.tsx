/**
 * Set-up step: start the project's app (#1480). The desktop app runs the project's dev server itself
 * (packages/cli/src/launcher/routes/devserver.ts) and opens the editor attached to it, so the editor never
 * starts a second one. The step shows what the app prints while it starts; once it runs, it opens the
 * project's Inspa session on that URL and hands back to the shell. A crash stays here, in words, with the ways
 * forward (../Stopped.tsx); the shell's Cancel goes back to Home.
 *
 * Leaving the step before the editor is open (the shell's Cancel) stops what the step started (#1570): the dev
 * server and its whole process tree, so nothing keeps the port.
 * It stops only a start it asked for itself (on opening, or Try again). An app that already
 * ran or was already starting when the step opened is left alone, and so is one whose editor is open: the
 * launcher server refuses that (`POST /api/launcher/devserver/cancel`).
 *
 * A crash while settings are still missing (the env step was skipped) offers **Add the missing settings**: it opens
 * the folder again, which runs only what is still needed, so the env step comes up and this one after it (#1484).
 * Cancel while the editor is being started stops that editor too (`cancel` with `session: true`).
 *
 * It runs last: installing and the env values come first (lower `order`).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { folderName, useLauncher } from "../context.js";
import { DEVSERVER_API, useDevServer, useDevServerLog, type DevServerAction, type DevServerView } from "../devserver.js";
import { AppLog, Stopped } from "../Stopped.js";
import type { LauncherStep, LauncherStepProps } from "./index.js";

/** The env step's route (steps/env): which settings no env file has yet. */
const ENV_STATUS = "/api/launcher/env/status";
const ENV_OPEN = "/api/launcher/env/open";

function StartApp({ path, onDone, report }: LauncherStepProps) {
  const { api, open, settle } = useLauncher();
  const polled = useDevServer(path);
  const { view } = polled;
  const [failure, setFailure] = useState<string | null>(null);
  const asked = useRef(false);
  const attaching = useRef(false);
  const done = useRef(onDone);
  done.current = onDone;
  // True once this step asked for the app to start: only then is it this step's to stop.
  const started = useRef(false);
  // True once the editor is open on the app: from then on the app is in use and stays.
  const handedOver = useRef(false);
  // The action in flight, so a stop for a cancelled open is sent after the start it undoes.
  const inFlight = useRef<Promise<void>>(Promise.resolve());

  const polledAct = polled.act;
  const act = useCallback(
    (action: DevServerAction) => {
      started.current = action !== "stop";
      const sent = polledAct(action);
      inFlight.current = sent;
      return sent;
    },
    [polledAct],
  );

  // Leaving before the editor is open (the shell's Cancel): leave no app running that this step started.
  useEffect(
    () => () => {
      if (handedOver.current) return;
      // `session`: the editor this step asked for is still being started, and nobody will use it now (#1484).
      // `app: false`: the app itself ran before the step came up, so it stays.
      const mine = started.current;
      const session = attaching.current;
      if (!mine && !session) return;
      started.current = false;
      const body = { path, ...(session ? { session: true } : {}), ...(mine ? {} : { app: false }) };
      // The shell waits for the stop (`settle`).
      settle(inFlight.current.then(() => api.post(`${DEVSERVER_API}/cancel`, body)));
    },
    [api, settle, path],
  );

  // Start it once when the step opens on a stopped app. After a crash the person decides (Restart).
  useEffect(() => {
    if (asked.current || view?.state !== "stopped") return;
    asked.current = true;
    void act("start");
  }, [view?.state, act]);

  const running = view?.state === "running";
  useEffect(() => {
    if (!running || attaching.current) return;
    attaching.current = true;
    setFailure(null);
    api.post(`${DEVSERVER_API}/session`, { path }).then(
      () => {
        handedOver.current = true;
        done.current();
      },
      (e: unknown) => {
        attaching.current = false;
        setFailure(e instanceof Error ? e.message : String(e));
      },
    );
  }, [running, api, path]);

  // The list of steps above says how it goes (#1484).
  const crashed = view?.state === "crashed";
  const stuck = crashed || failure !== null;
  useEffect(() => report?.(stuck ? "failed" : "running"), [stuck, report]);

  // Crashed while settings are still missing (the env step was skipped): the way to fill them in is that step,
  // not a file to edit by hand. Opening the folder again runs only what is still needed, so it comes up first.
  const lacksSettings = crashed && view?.needsSettings === true;
  const [unset, setUnset] = useState(false);
  const [envFile, setEnvFile] = useState<string | null>(null);
  useEffect(() => {
    setUnset(false);
    setEnvFile(null);
    if (!lacksSettings) return;
    let live = true;
    // Only when the env step would have something to ask: it lists what the project's example file names.
    api.post<{ status?: string; openable?: string | null }>(ENV_STATUS, { path }).then(
      (reply) => {
        if (!live) return;
        setUnset(reply?.status === "missing");
        setEnvFile(reply?.openable ?? null);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [lacksSettings, api, path]);

  const askSettings = () => {
    started.current = true; // Leaving drops this crash, also one from an earlier open, so the app starts afresh with them.
    open(path, { settings: true });
  };

  const lines = useDevServerLog(path);
  if (!stuck) return <AppLog lines={lines.slice(-3)} />;
  return (
    <Stopped
      project={folderName(path)}
      reason={failure ?? view?.reason ?? "Your app stopped by itself."}
      fix={failure ? null : view?.fix}
      lines={lines}
      busy={polled.acting !== null}
      onRetry={() => void act("restart")}
      onUrl={(url) => open(path, { url })}
      {...(envFile ? { envFile, onOpenEnv: () => api.post<{ ok: boolean }>(ENV_OPEN, { path }).then((r) => r.ok) } : {})}
      {...(lacksSettings && unset ? { onSettings: askSettings } : {})}
    />
  );
}

export const step: LauncherStep = {
  id: "devserver",
  title: "Starting your app",
  order: 90,
  // Not needed when the app runs and its editor is already open: opening the folder again goes straight there.
  needed: async (path, api) => {
    const view = await api.get<DevServerView>(`${DEVSERVER_API}?path=${encodeURIComponent(path)}`);
    return !(view.state === "running" && view.editorUrl);
  },
  Component: StartApp,
};
