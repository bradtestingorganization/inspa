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
import "./launcher.css";
import { applyChromeTheme, readChromeTheme } from "../chromeTheme.js";
import { Launcher } from "./Launcher.js";

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing");
applyChromeTheme(readChromeTheme());
createRoot(root).render(
  <StrictMode>
    <Launcher />
  </StrictMode>,
);
