import { type Dispatch, type MutableRefObject, type RefObject, type SetStateAction, useEffect, useMemo, useRef, useState } from "react";
import type { InspaApi, SessionInfo, SessionShots, SetupInfo, ShotView } from "../api.js";
import { ChangeShots } from "../ChangeShots.js";
import type { AppCommandContext } from "../palette/index.js";
import { peekShot, usePeek } from "../Peek.js";
import type { VariantsClient } from "../variantsApi.js";
import type { ViewportId } from "../viewport.js";
import { sessionCompareView, stepCompare, type CompareView } from "../VisualCompare.js";
import type { ShortcutHandlers } from "./dispatch.js";

/**
 * Before and after on every change (#1369): the view a step is shot in, the session's shots, the
 * before / after compare opened from them, warming the next before shot, and Peek before (hold B).
 */
export function useShots({
  api,
  variantsClient,
  session,
  setCompare,
  iframeRef,
  themeRef,
  theme,
  routeField,
  route,
  appUrl,
  bpOn,
  view,
  viewport,
  zoom,
  setup,
  singleCanvas,
}: {
  api: InspaApi;
  variantsClient: VariantsClient;
  session: SessionInfo | null;
  /** Visual compare (#214): the open before / after view. */
  setCompare: Dispatch<SetStateAction<CompareView | null>>;
  /** The single canvas's frame. */
  iframeRef: RefObject<HTMLIFrameElement | null>;
  /** The forced theme (#289), as it is right now and as rendered. */
  themeRef: MutableRefObject<string | null>;
  theme: string | null;
  routeField: () => { route?: string };
  route: string | null;
  appUrl: string | null | undefined;
  bpOn: boolean;
  /** The live app, or the options board over it. */
  view: "app" | "board";
  viewport: ViewportId;
  zoom: number;
  setup: SetupInfo | null;
  /** One canvas frame (not Breakpoints mode) of a known app. */
  singleCanvas: boolean;
}) {
  /** Before / after (#1369): the app frame's size and forced theme, so a step is shot in the conditions it was made in. */
  const shotView = (): ShotView | null => {
    const f = iframeRef.current;
    if (!f || f.clientWidth < 100 || f.clientHeight < 100) return null;
    return { width: f.clientWidth, height: f.clientHeight, ...(themeRef.current ? { theme: themeRef.current } : {}) };
  };
  /** The last view the frame had: the board replaces the frame, and a pick still says where the designer was. */
  const lastShotView = useRef<ShotView | null>(null);
  const viewField = () => {
    const v = shotView() ?? lastShotView.current;
    if (v) lastShotView.current = v;
    return v ? { view: v } : {};
  };
  // Before / after (#1369): Pick says which screen and view the designer is on, so the option's step is shot there.
  const boardClient = useMemo<VariantsClient>(() => {
    const pick = variantsClient.continueWith?.bind(variantsClient);
    return pick ? { ...variantsClient, continueWith: (id, o) => pick(id, { ...o, ...routeField(), ...viewField() }) } : variantsClient;
  }, [variantsClient]);
  const openCompare = async (what: "step" | "session", n?: number) => {
    if (!api.sessionShots) return;
    try {
      const shots = await api.sessionShots();
      setShots(shots);
      setCompare(what === "session" ? sessionCompareView(shots) : stepCompare(shots, n ?? shots.cur));
    } catch (e) {
      setCompare({ title: "Before / after", pairs: [], reason: e instanceof Error ? e.message : String(e) });
    }
  };
  // Before and after on every change (#1369): the session's shots as they are now; a change whose after
  // shot is still being taken is asked for again until it has it. Read again whenever the steps change.
  const [shots, setShots] = useState<SessionShots | null>(null);
  const shotsKey = session ? `${session.id}:${session.cur}:${session.steps.length}:${session.steps[session.cur]?.at ?? ""}` : "";
  useEffect(() => {
    if (!api.sessionShots || !shotsKey) {
      setShots(null);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const read = () => {
      api.sessionShots!({ wait: false }).then(
        (s) => {
          if (!live) return;
          setShots(s);
          if (s.steps.some((x) => x.pending) && ++tries < 60) timer = setTimeout(read, 500);
        },
        () => undefined,
      );
    };
    read();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [api, shotsKey]);
  const changeShots = api.sessionShots
    ? (n: number) => (
        <ChangeShots
          n={n}
          shots={shots?.steps.find((x) => x.n === n)}
          sayWhy={n === session?.cur}
          {...(shots?.fix ? { fix: shots.fix } : {})}
          onOpen={() => void openCompare("step", n)}
        />
      )
    : undefined;
  // Peek before (#1369): hold B to see the current change's before shot over the app frame.
  const peekTarget = peekShot(shots);
  const peek = usePeek("src" in peekTarget);
  // Before / after (#1369): tell the server which screen is on the canvas, at what size and theme, a moment
  // after it settles, so the next edit's before shot comes from a page that is already showing it.
  useEffect(() => {
    if (!api.warmShots || !api.sessionShots || !appUrl || bpOn || view !== "app") return;
    const t = setTimeout(() => {
      const v = shotView();
      if (v) lastShotView.current = v;
      if (v) void api.warmShots!({ ...(route ? { route } : {}), view: v }).catch(() => undefined);
    }, 800);
    return () => clearTimeout(t);
  }, [api, appUrl, bpOn, view, route, viewport, zoom, theme, setup?.browser.state]);
  const shortcuts = {
    "peek-before": () => {
      // Peek before (#1369): only on the single canvas, and only when the current change has a before shot.
      if (view !== "app" || !singleCanvas || !("src" in peekTarget)) return false;
      peek.hold();
      return true;
    },
  } satisfies ShortcutHandlers;
  const commands = {
    peekReason: view !== "app" || !singleCanvas ? "Open a screen in the editor to peek at it" : "reason" in peekTarget ? peekTarget.reason : null,
    peek: peek.flash,
  } satisfies Partial<AppCommandContext>;
  return { viewField, boardClient, openCompare, changeShots, peekTarget, peek, shortcuts, commands };
}
