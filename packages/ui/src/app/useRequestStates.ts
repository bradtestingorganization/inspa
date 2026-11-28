import { useState } from "react";
import { PROTOCOL_VERSION, type RequestHold, type UiToOverlayMessage } from "../protocol.js";
import { NO_REQUESTS, requestStatusOf, type RequestStatus } from "../RequestStates.js";
import type { MessageHandlers } from "./dispatch.js";

/** Forced request states (#307): what the canvas frame reports, and the filter / error kind the toggles use. */
export function useRequestStates({ broadcast }: { broadcast: (msg: UiToOverlayMessage) => void }) {
  const [requests, setRequests] = useState<RequestStatus>(NO_REQUESTS);
  const [requestMatch, setRequestMatch] = useState("");
  const [requestErrorMode, setRequestErrorMode] = useState<"error" | "network">("error");
  /** Force a request state on every canvas frame (#307), or stop with null. The overlay reloads the page as needed. */
  const chooseRequestHold = (hold: RequestHold | null) => {
    setRequests((cur) => ({ ...cur, hold, held: hold?.mode === "loading" ? cur.held : 0 }));
    broadcast({ type: "inspa:request-hold", version: PROTOCOL_VERSION, hold });
  };
  const onMessage = {
    "inspa:requests": (msg) => {
      const st = requestStatusOf(msg);
      setRequests((cur) => (JSON.stringify(cur) === JSON.stringify(st) ? cur : st));
      if (st.hold?.match) setRequestMatch(st.hold.match);
      if (st.hold && st.hold.mode !== "loading") setRequestErrorMode(st.hold.mode);
    },
  } satisfies MessageHandlers;
  return { requests, requestMatch, setRequestMatch, requestErrorMode, setRequestErrorMode, chooseRequestHold, onMessage };
}
