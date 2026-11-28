import { useRef, useState } from "react";
import { PROTOCOL_VERSION, type UiToOverlayMessage } from "../protocol.js";
import type { FrameReadyHandler, MessageHandlers } from "./dispatch.js";

/** Themes (#289): the themes the app's overlay found, the one forced on the canvas, and its property values. */
export function useThemes({
  sendTo,
  broadcast,
}: {
  sendTo: (win: Window | null | undefined, msg: UiToOverlayMessage) => void;
  broadcast: (msg: UiToOverlayMessage) => void;
}) {
  /** Themes (#289): the themes the app's overlay found (empty: no Theme control), the forced one, and its property values. */
  const [themes, setThemes] = useState<string[]>([]);
  const [theme, setTheme] = useState<string | null>(null);
  const themeRef = useRef<string | null>(null);
  themeRef.current = theme;
  const [themeProps, setThemeProps] = useState<Record<string, string> | null>(null);
  /** Force a theme in every frame, or null for the system theme (#289). */
  const forceTheme = (t: string | null) => {
    themeRef.current = t;
    setTheme(t);
    broadcast({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme: t });
  };
  const themeChoices = themes.length || !theme ? themes : [theme];
  // Themes (#289): with a theme forced, the Inspector matches tokens by their values in that theme.
  const forcedProps = theme ? themeProps : null;
  const onMessage = {
    "inspa:themes": (msg) => {
      if (Array.isArray(msg.themes)) {
        const list = msg.themes.filter((t): t is string => typeof t === "string");
        setThemes((cur) => (cur.join("|") === list.join("|") ? cur : list));
      }
      if (msg.properties && typeof msg.properties === "object") {
        const props = msg.properties;
        setThemeProps((cur) => (JSON.stringify(cur) === JSON.stringify(props) ? cur : props));
      }
    },
  } satisfies MessageHandlers;
  const onFrameReady: FrameReadyHandler = ({ source }) => {
    // …and the forced theme (#289), in every frame (each reload, route or breakpoint frame).
    if (themeRef.current) sendTo(source, { type: "inspa:force-theme", version: PROTOCOL_VERSION, theme: themeRef.current });
  };
  return { themes: themeChoices, theme, themeRef, forcedProps, forceTheme, onMessage, onFrameReady };
}
