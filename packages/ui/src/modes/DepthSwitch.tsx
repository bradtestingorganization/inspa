import { useSyncExternalStore, type ReactNode } from "react";
import { ToggleGroup } from "../kit/ToggleGroup.js";
import { depthFlags, depthStore, type Depth, type DepthFlags, type DepthStore } from "./depth.js";

/** The depth to show now; re-renders when the person switches. */
export function useDepth(store: DepthStore = depthStore): Depth {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** What the current depth shows (`depthFlags`). */
export function useDepthFlags(store: DepthStore = depthStore): Readonly<DepthFlags> {
  return depthFlags(useDepth(store));
}

type ShowFlag = { [K in keyof DepthFlags]: DepthFlags[K] extends boolean ? K : never }[keyof DepthFlags];

/** Renders `children` only when the current depth shows `flag` (`<DepthGate flag="layers"><LayersPanel/></DepthGate>`). */
export function DepthGate({ flag, children, store }: { flag: ShowFlag; children: ReactNode; store?: DepthStore }) {
  return useDepthFlags(store)[flag] ? <>{children}</> : null;
}

const OPTIONS = [
  { value: "simple" as const, label: "Simple" },
  { value: "pro" as const, label: "Pro" },
];

/** The switch's tooltip. Neutral on purpose: it names no panel until the editor's panels read the flags (#31). */
export const DEPTH_SWITCH_TITLE = "Simple or Pro: how much of the machinery you see";

/**
 * The switch in the top bar (the editor's and the canvas's): Simple or Pro, per person, remembered. It only changes
 * what is visible; the canvas, the drafts and the files stay as they are.
 */
export function DepthSwitch({ store = depthStore }: { store?: DepthStore }) {
  const depth = useDepth(store);
  return (
    <span className="ip-depth" data-testid="depth-switch" data-depth={depth} title={DEPTH_SWITCH_TITLE}>
      <ToggleGroup aria-label="Depth" value={depth} options={OPTIONS} onValueChange={(d) => store.set(d)} />
    </span>
  );
}
