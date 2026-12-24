// Shared by every page: the theme, the films and the copy buttons.
const root = document.documentElement;
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const still = matchMedia("(prefers-reduced-motion: reduce)");

const themeButton = document.querySelector(".theme");
const isDark = () => (root.dataset.theme ? root.dataset.theme === "dark" : systemDark.matches);
const nameTheme = () => themeButton.setAttribute("aria-label", isDark() ? "Switch to the light theme" : "Switch to the dark theme");
nameTheme();
systemDark.addEventListener("change", nameTheme);
themeButton.addEventListener("click", () => {
  root.dataset.theme = isDark() ? "light" : "dark";
  try {
    localStorage.setItem("inspa-site-theme", root.dataset.theme);
  } catch {
    // The choice then lasts for this page only.
  }
  nameTheme();
});

// A film loads when it is nearly in view, plays while it is, and stays stopped once someone stops it.
const films = [...document.querySelectorAll(".film")].map((box) => ({
  box,
  video: box.querySelector("video"),
  button: box.querySelector("button"),
  stopped: still.matches || navigator.connection?.saveData === true,
  visible: false,
}));
function load({ video }) {
  if (video.src) return;
  video.src = video.clientWidth * devicePixelRatio <= 1000 || innerWidth < 760 ? video.dataset.small : video.dataset.src;
}
function sync(film) {
  if (film.visible && !film.stopped) {
    load(film);
    // A browser may refuse to start a film by itself: its button then says Play.
    film.video.play().catch(() => {});
  } else film.video.pause();
}
const seen = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      const film = films.find((f) => f.box === entry.target);
      film.visible = entry.isIntersecting;
      sync(film);
    }
  },
  { threshold: 0.25 },
);
for (const film of films) {
  const show = () => {
    const playing = !film.video.paused;
    film.box.classList.toggle("playing", playing);
    film.button.setAttribute("aria-label", playing ? "Pause the film" : "Play the film");
  };
  film.video.addEventListener("play", show);
  film.video.addEventListener("pause", show);
  const toggle = () => {
    film.stopped = !film.video.paused;
    film.visible = true;
    sync(film);
  };
  film.button.addEventListener("click", toggle);
  film.video.addEventListener("click", toggle);
  seen.observe(film.box);
}

for (const button of document.querySelectorAll(".copy")) button.setAttribute("aria-live", "polite");
document.addEventListener("click", async (event) => {
  const button = event.target.closest(".copy");
  if (!button) return;
  const code = button.parentElement.querySelector("code");
  try {
    await navigator.clipboard.writeText(code.textContent);
    button.textContent = "Copied";
  } catch {
    getSelection().selectAllChildren(code);
    button.textContent = "Selected";
  }
  setTimeout(() => {
    button.textContent = "Copy";
  }, 1600);
});
