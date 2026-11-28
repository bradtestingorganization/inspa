import { useEffect, useState } from "react";
import { type InspaApi, type SetupInfo, setupNotices } from "../api.js";

/** First-run status (#184): what the top bar's setup chip and the notices above the frame show. */
export function useSetup(api: InspaApi) {
  // First-run status (#184): sign-in and the screenshot-browser download, polled until the browser is settled.
  const [setup, setSetup] = useState<SetupInfo | null>(null);
  useEffect(() => {
    if (!api.getSetup) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = () => {
      api.getSetup!().then(
        (info) => {
          if (!live) return;
          setSetup(info);
          // Nothing resolves the screenshot browser at startup (#1451), so `unknown` can still change:
          // the first screenshot may start a download, and its line must show while it runs.
          const state = info.browser.state;
          if (state === "unknown" || state === "checking" || state === "downloading") timer = setTimeout(poll, 3000);
        },
        () => {},
      );
    };
    poll();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [api]);
  const notices = setup ? setupNotices(setup) : [];
  return { setup, notices };
}
