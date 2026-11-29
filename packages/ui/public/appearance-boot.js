// Appearance before first paint (#218, #463; master doc > DS-Dark > 'System by default': no flash on start).
// A classic script in index.html's <head>, so it runs before the body is parsed and before the browser renders a
// frame; the module bundle (main.tsx) runs only after that first frame, too late for a viewer who pinned Light on a
// dark OS. It does what kit/appearance.ts's applyStoredAppearance() does, with the same keys and the same migration of
// the old canvas tone (kit/appearance.boot.test.ts keeps the two in step). It touches only the editor's own <html>,
// never a frame.
//   System: no attribute · Warm light: data-theme="light" · Neutral light: data-theme="light" data-canvas="neutral" ·
//   Dark: data-theme="dark"
(function () {
  var el = document.documentElement;
  var theme = null;
  var tone = null;
  try {
    theme = localStorage.getItem("inspa:chrome-theme");
    tone = localStorage.getItem("inspa:canvas-tone");
  } catch (_e) {
    /* storage blocked: System */
  }
  var choice = theme === "light" ? "warm" : theme === "neutral" || theme === "dark" ? theme : "system";
  if (tone === "neutral" && choice !== "dark") choice = "neutral";
  if (tone !== null) {
    try {
      if (choice === "system") localStorage.removeItem("inspa:chrome-theme");
      else localStorage.setItem("inspa:chrome-theme", choice === "warm" ? "light" : choice);
      localStorage.removeItem("inspa:canvas-tone");
    } catch (_e) {
      /* storage blocked: the migration waits for the next start */
    }
  }
  if (choice === "system") el.removeAttribute("data-theme");
  else el.setAttribute("data-theme", choice === "dark" ? "dark" : "light");
  if (choice === "neutral") el.setAttribute("data-canvas", "neutral");
  else el.removeAttribute("data-canvas");
})();
