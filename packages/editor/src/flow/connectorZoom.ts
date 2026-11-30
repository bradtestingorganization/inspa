/**
 * The zoom the connectors are drawn for (flow/ConnectorLayer.tsx): the camera's zoom once a zoom has settled, not on
 * every frame of one. The canvas's camera writer (Canvas.tsx `useCameraWriter`) sets it when the wheel or pinch has
 * been still for WHEEL_IDLE_MS, and at once for the first camera. Routing every connector (a canvas of 40 screens has
 * 1560 found links) and restyling them is too much for a camera frame (SY-6: 60 fps): mid-zoom they scale with the
 * world, and when the zoom settles they re-route for the headers' new height and are back to their size on screen.
 */
export interface ConnectorZoom {
  get: () => number;
  set: (zoom: number) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createConnectorZoom(initial = 1): ConnectorZoom {
  let zoom = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => zoom,
    set: (z) => {
      if (z === zoom) return;
      zoom = z;
      for (const l of [...listeners]) l();
    },
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}
