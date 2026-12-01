/** The draft host page's entry (DR-7): mounts the renderer once and starts listening to the editor. */
import { createRoot } from "react-dom/client";
import { createHostStore } from "./hostStore.js";
import { connectHost } from "./hostRuntime.js";
import { SceneView } from "./SceneView.js";

export function mountDraftHost(el: HTMLElement, win: Window): () => void {
  const store = createHostStore();
  const root = createRoot(el);
  root.render(<SceneView store={store} />);
  const stop = connectHost(store, win as unknown as Parameters<typeof connectHost>[1]);
  return () => {
    stop();
    root.unmount();
  };
}
