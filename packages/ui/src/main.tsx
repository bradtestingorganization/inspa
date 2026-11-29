import { StrictMode, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { applyChromeTheme, readChromeTheme } from "./chromeTheme.js";
import { chooseEditor } from "./editor2/flag.js";
import { Home } from "./Home.js";
import { applyStoredAppearance } from "./kit/index.js";
import { migrateLegacyBrowserStorage } from "./legacy-storage.js";

// Preferences saved before the rename (#1641) keep working.
migrateLegacyBrowserStorage();

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing");
// The chrome theme (Ink v8): before the first paint, so a pinned theme never flashes the other one.
applyChromeTheme(readChromeTheme());
// The canvas tone (#249, Warm / Neutral in Settings): before the first render, so the canvas never shows warm first.
// It runs before the editor is chosen, so both editors open in the stored tone.
applyStoredAppearance();

/** `/api/config` as the server sends it: the new editor's switch (`editor: 2`) is read from it before it is parsed. */
const fetchConfig = () => fetch("/api/config").then((r) => (r.ok ? r.json() : null));

// Which editor opens (#312, ./editor2/flag.ts): the new one (@inspa/editor) or the classic shell. The classic shell
// stays in the main bundle as it was; the new one is a chunk of its own, loaded only when it opens.
void chooseEditor(window.location.search, fetchConfig).then(async (choice) => {
  const Root: ComponentType = choice === "new" ? (await import("./editor2/EditorHost.js")).EditorHost : Home;
  createRoot(root).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  );
});
