// The launcher page's entry (#1465): launcher.html. It shares tokens and the kit with the editor, never its bundle.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../tokens.css";
import "../theme-force.css";
import "../kit.css";
import "../sr-only.css";
import "../live-mark.css";
import "../base.css";
import "../forced-colors.css";
import "@inspa/kit/sheets.css";
import "./launcher.css";
import { applyStoredAppearance } from "../kit/appearance.js";
import { Launcher } from "./Launcher.js";

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing");
// The viewer's theme (Settings > Appearance in the editor, the same per-browser key): launcher.html's head script
// (public/appearance-boot.js) put it on <html> before the first frame; this sets up the kit's store before the render.
applyStoredAppearance();
createRoot(root).render(
  <StrictMode>
    <Launcher />
  </StrictMode>,
);
