// Appearance before first paint (#218, master doc > DS-Dark > 'System by default': no flash on start).
// A classic script in index.html's <head>, so it runs before the body is parsed and before the browser renders a
// frame; the module bundle (main.tsx) runs only after that first frame, too late for a viewer who pinned Light on a
// dark OS. It does what kit/appearance.ts's applyStoredAppearance() does, with the same keys
// (kit/appearance.boot.test.ts keeps the two in step). It touches only the editor's own <html>, never a frame.
(function () {
  var el = document.documentElement;
  var theme = null;
  var tone = null;
  try {
    theme = localStorage.getItem("inspa:chrome-theme");
    tone = localStorage.getItem("inspa:canvas-tone");
  } catch (_e) {
    /* storage blocked: System and warm */
  }
  if (theme === "light" || theme === "dark") el.setAttribute("data-theme", theme);
  else el.removeAttribute("data-theme");
  if (tone === "neutral") el.setAttribute("data-canvas", "neutral");
  else el.removeAttribute("data-canvas");
})();
