import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { EditorHost } from "./editor2/EditorHost.js";
import "./theme-force.css"; // Settings > Appearance: data-theme="dark" pins the editor dark (styles.css, which imported it, went with classic)
import { applyStoredAppearance } from "./kit/index.js";
import { sendTab, tabLink } from "./shell/tabLink.js";

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing");
// The viewer's appearance (#249, Settings > Appearance): the theme (System / Light / Dark) and the canvas tone
// (Warm / Neutral). index.html's head script (public/appearance-boot.js) already put them on <html> before the first
// frame; this sets up the kit's store (and its OS listener under System) before the first render. It runs before the
// editor is chosen, so both editors open in the stored appearance.
applyStoredAppearance();
// Before anything is asked of the server: which of Inspa's tabs this page is.
sendTab();
// Home has its own tab: a button for it here would be the second one.
if (tabLink()) root.setAttribute("data-in-tab", "");

// Editor 2 (@inspa/editor) is the editor: no switch, no query, no env (founder, 30 Nov). The classic shell (Home.tsx) stays
// in the tree until the lead deletes it, but nothing chooses it.
createRoot(root).render(
  <StrictMode>
    <EditorHost />
  </StrictMode>,
);
