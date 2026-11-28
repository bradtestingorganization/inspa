/**
 * Home section (#1480): the apps the desktop app is running, one dev server card each, so a designer can see
 * that the app is up, and stop or restart it, without a terminal. It takes no room until a project was opened.
 */
import { useEffect, useState } from "react";
import { DEVSERVER_API, DevServerCard, type DevServerView } from "../../DevServerCard.js";
import { useLauncher } from "../../context.js";
import type { LauncherScreen } from "../index.js";

const POLL_MS = 2000;

function RunningApps() {
  const { api, opening, stopping } = useLauncher();
  const [servers, setServers] = useState<DevServerView[]>([]);

  useEffect(() => {
    // The home is hidden while a project opens; after Cancel, what that open started is on its way out (#1484):
    // asking before it has gone would list an app that is about to disappear.
    if (opening || stopping) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      try {
        const got = await api.get<{ servers: DevServerView[] }>(DEVSERVER_API);
        if (live && Array.isArray(got?.servers)) setServers(got.servers);
      } catch {
        /* each card says when the launcher is not answering */
      }
      if (live) timer = setTimeout(() => void ask(), POLL_MS);
    };
    void ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, opening, stopping]);

  if (!servers.length) return null;
  return (
    <div className="ipl-dev-list" data-testid="devserver-list">
      {servers.map((s) => (
        <div key={s.path} className="ipl-dev-list" data-path={s.path}>
          <DevServerCard path={s.path} title={s.path.split(/[\\/]+/).filter(Boolean).pop() ?? s.path} />
          {s.editorUrl ? (
            <a className="ip-link-btn ipl-dev-open" href={s.editorUrl}>
              Go to the editor
            </a>
          ) : null}
        </div>
      ))}
    </div>
  );
}

export const screen: LauncherScreen = { id: "devserver", order: 5, Component: RunningApps };
