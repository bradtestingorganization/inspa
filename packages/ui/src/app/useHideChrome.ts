import { useEffect } from "react";

/**
 * ⌘\ (Ctrl+\) hides every island and panel, and shows them again (master doc › E14 SY-1, E07). The canvas stays; the chrome
 * slides 8 px toward its edge and fades (islands.css, `html[data-chrome-hidden]`). It works from a text field too: it
 * changes nothing in the project. Tab is left to walking the tree.
 */
export function useHideChrome(): void {
  useEffect(() => {
    const root = document.documentElement;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey || !(e.metaKey || e.ctrlKey) || e.code !== "Backslash") return;
      e.preventDefault();
      if (root.hasAttribute("data-chrome-hidden")) root.removeAttribute("data-chrome-hidden");
      else root.setAttribute("data-chrome-hidden", "");
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      root.removeAttribute("data-chrome-hidden");
    };
  }, []);
}
