/**
 * The host side of OV-5, Measure (#561, master doc › E06 Overlay): `OverlayCommands.measure` over the overlay's own
 * distance math (`measureBoxes`, `@inspa/overlay/measure`) and the project's spacing scale (`--space-*` from
 * `GET /api/tokens`, read once; `spacingScale`, `@inspa/overlay/design`), so a label names the token a distance equals.
 * With no tokens the distances are still measured, in px.
 */
import type { OverlayCommands } from "@inspa/editor";
import { spacingScale, type SpacingToken } from "@inspa/overlay/design";
import { measureBoxes } from "@inspa/overlay/measure";
import { useEffect, useMemo, useState } from "react";
import type { TokensApi } from "../api/tokens.js";

export interface HostMeasure extends Required<Pick<OverlayCommands, "measure">> {
  /** Reads the spacing scale (again). */
  load(): Promise<void>;
}

export function createHostMeasure(api: Pick<TokensApi, "getTokens">): HostMeasure {
  let scale: readonly SpacingToken[] = [];
  return {
    async load() {
      if (!api.getTokens) return;
      try {
        const { tokens } = await api.getTokens();
        scale = spacingScale(tokens.map((t) => [t.name, t.value] as [string, string]));
      } catch {
        // No tokens on this server: distances show in px only.
      }
    },
    measure: (from, to) => measureBoxes(from, to, scale),
  };
}

/** The editor's overlay commands with Measure added: `base` (the locks) plus `measure`. */
export function useHostMeasure<T extends OverlayCommands>(api: Pick<TokensApi, "getTokens">, base: T): T & Pick<OverlayCommands, "measure"> {
  const [m] = useState(() => createHostMeasure(api));
  const [loaded, setLoaded] = useState(0);
  useEffect(() => {
    let live = true;
    void m.load().then(() => live && setLoaded((n) => n + 1));
    return () => {
      live = false;
    };
  }, [m]);
  return useMemo(() => ({ ...base, measure: (from, to) => m.measure(from, to) }), [base, m, loaded]);
}
