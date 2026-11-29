import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { applyChromeTheme, readChromeTheme } from "./chromeTheme.js";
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
applyStoredAppearance();
createRoot(root).render(
  <StrictMode>
    <Home />
  </StrictMode>,
);
