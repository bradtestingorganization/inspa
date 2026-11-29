// Appearance before first paint (#218, #596; master doc > DS-Dark > 'System by default': no flash on start).
// A classic script in index.html's <head>, so it runs before the body is parsed and before the browser renders a
// frame; the module bundle (main.tsx) runs only after that first frame, too late for a viewer who pinned Light on a
// dark OS. It does what kit/appearance.ts's applyStoredAppearance() does, with the same keys and the same migration
// (kit/appearance.boot.test.ts keeps the two in step). It touches only the editor's own <html>, never a frame.
//   Two themes (E14 SY-4): System: no attribute · Light (neutral): data-theme="light" · Dark: data-theme="dark"
//   Every older light value ("light", "neutral", "warm", "warm-light", "neutral-light", the old canvas tone
//   "neutral") becomes Light; the tone key and the old data-canvas attribute go.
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
  var lights = { light: 1, neutral: 1, warm: 1, "warm-light": 1, "neutral-light": 1 };
  var choice =
    theme === "dark" ? "dark" : theme !== null && lights.hasOwnProperty(theme) ? "light" : tone === "neutral" ? "light" : "system";
  var stored = choice === "system" ? null : choice;
  if (tone !== null || theme !== stored) {
    try {
      if (stored === null) localStorage.removeItem("inspa:chrome-theme");
      else localStorage.setItem("inspa:chrome-theme", stored);
      localStorage.removeItem("inspa:canvas-tone");
    } catch (_e) {
      /* storage blocked: the migration waits for the next start */
    }
  }
  if (choice === "system") el.removeAttribute("data-theme");
  else el.setAttribute("data-theme", choice);
  el.removeAttribute("data-canvas");
})();
