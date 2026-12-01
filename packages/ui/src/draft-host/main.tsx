// The draft host page's entry (E16 › DR-7): draft-host.html, loaded once in a sandboxed iframe per draft. It draws the
// scene the editor sends as patches (packages/editor/src/scene) and shares tokens with the editor, never its bundle.
import "../tokens.css";
import "../theme-force.css";
import "../base.css";
import { mountDraftHost } from "@inspa/editor/draft-host";

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing");
mountDraftHost(root, window);
