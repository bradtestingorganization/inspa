import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { InspaApi, ProposalInfo } from "../api.js";
import { PROTOCOL_VERSION, type UiToOverlayMessage } from "../protocol.js";
import type { FrameReadyHandler } from "./dispatch.js";

/**
 * Component proposals in the editor (Ink's Scratch rule): the project's proposals, and the dashed
 * "proposed <Name>" outline on each one's origin element in every frame (`inspa:proposed-markers`),
 * sent again to each frame that (re)loads. `refresh` re-reads the list after a proposal is made.
 */
export function useProposalMarkers({
  api,
  broadcast,
  sendTo,
  componentView,
}: {
  api: Pick<InspaApi, "listProposals">;
  broadcast: (msg: UiToOverlayMessage) => void;
  sendTo: (w: Window | null | undefined, msg: UiToOverlayMessage) => void;
  componentView: boolean;
}) {
  const [proposals, setProposals] = useState<ProposalInfo[]>([]);
  const refresh = useCallback(() => {
    if (!api.listProposals) return;
    api.listProposals().then(setProposals, () => undefined);
  }, [api]);
  useEffect(refresh, [refresh]);
  const msg = useMemo<UiToOverlayMessage>(
    () => ({ type: "inspa:proposed-markers", version: PROTOCOL_VERSION, proposals: componentView ? [] : proposals.map((p) => ({ src: p.from, name: p.name })) }),
    [proposals, componentView],
  );
  const msgRef = useRef(msg);
  msgRef.current = msg;
  const on = !!api.listProposals;
  useEffect(() => {
    if (on) broadcast(msg);
  }, [msg, on, broadcast]);
  const onFrameReady: FrameReadyHandler = ({ source }) => {
    if (on) sendTo(source, msgRef.current);
  };
  return { proposals, refresh, onFrameReady };
}
