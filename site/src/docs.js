// The docs: search, the fold-out menu, and which part of the page is being read.
const wide = matchMedia("(min-width: 761px)");
const menu = document.querySelector(".docs-menu");
const fold = () => {
  menu.open = wide.matches;
};
fold();
wide.addEventListener("change", fold);

const links = new Map([...document.querySelectorAll(".docs-toc a")].map((a) => [a.hash.slice(1), a]));
const heads = [...links.keys()].map((id) => document.getElementById(id));
if (heads.length) {
  const mark = () => {
    const bottom = scrollY + innerHeight >= document.documentElement.scrollHeight - 40;
    const here = bottom ? heads.at(-1) : heads.findLast((h) => h.getBoundingClientRect().top < 140);
    for (const [id, a] of links) a.toggleAttribute("aria-current", id === here?.id);
  };
  addEventListener("scroll", mark, { passive: true });
  mark();
}

const dialog = document.querySelector(".search");
const input = dialog.querySelector("input");
const list = dialog.querySelector("ul");
const none = dialog.querySelector(".search-none");
let index;
let at = 0;

const lower = (text) => text.toLowerCase();
function score(entry, words) {
  let total = 0;
  for (const word of words) {
    const h = lower(entry.h);
    const p = lower(entry.p);
    if (h.startsWith(word) || h.includes(` ${word}`)) total += 8;
    else if (p.includes(word)) total += entry.h ? 3 : 10;
    else if (lower(entry.x).includes(word)) total += 1;
    else return 0;
  }
  return total;
}
function marked(text, words) {
  const out = document.createDocumentFragment();
  let from = 0;
  const low = lower(text);
  while (from < text.length) {
    const next = words.map((w) => [low.indexOf(w, from), w.length]).filter(([i]) => i >= 0);
    if (!next.length) break;
    const [i, n] = next.reduce((a, b) => (b[0] < a[0] ? b : a));
    const m = document.createElement("mark");
    m.textContent = text.slice(i, i + n);
    out.append(text.slice(from, i), m);
    from = i + n;
  }
  out.append(text.slice(from));
  return out;
}
function choose(i) {
  const items = [...list.querySelectorAll("a")];
  at = items.length ? (i + items.length) % items.length : 0;
  items.forEach((a, n) => {
    a.setAttribute("aria-selected", n === at);
    if (n !== at) return;
    a.scrollIntoView({ block: "nearest" });
    input.setAttribute("aria-activedescendant", a.id);
  });
}
function search() {
  const words = lower(input.value).split(/\s+/).filter(Boolean);
  const found = words.length
    ? index
        .map((entry) => [score(entry, words), entry])
        .filter(([n]) => n > 0)
        .sort((a, b) => b[0] - a[0])
        .slice(0, 12)
        .map(([, entry]) => entry)
    : index.filter((entry) => !entry.h);
  list.replaceChildren(
    ...found.map((entry, i) => {
      const li = document.createElement("li");
      li.role = "presentation";
      const a = document.createElement("a");
      a.href = entry.u;
      a.id = `result-${i}`;
      a.role = "option";
      a.tabIndex = -1;
      const title = document.createElement("b");
      title.textContent = entry.h ? `${entry.p}: ${entry.h}` : entry.p;
      const text = document.createElement("small");
      const first = words.length ? Math.max(0, lower(entry.x).indexOf(words[0]) - 30) : 0;
      text.append(first ? "…" : "", marked(entry.x.slice(first, first + 160), words));
      a.append(title, text);
      a.addEventListener("pointermove", () => at !== i && choose(i));
      a.addEventListener("click", () => dialog.close());
      li.append(a);
      return li;
    }),
  );
  none.textContent = found.length ? "" : `Nothing found for “${input.value.trim()}”.`;
  choose(0);
}
async function open() {
  if (dialog.open) return;
  dialog.showModal();
  input.select();
  try {
    index ??= await (await fetch("search.json")).json();
    search();
  } catch {
    none.textContent = "The search couldn't load. Check your connection and try again.";
  }
}
document.querySelector(".search-open").addEventListener("click", open);
input.addEventListener("input", () => index && search());
input.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown") choose(at + 1);
  else if (event.key === "ArrowUp") choose(at - 1);
  else if (event.key === "Enter") list.querySelectorAll("a")[at]?.click();
  else return;
  event.preventDefault();
});
dialog.addEventListener("click", (event) => event.target === dialog && dialog.close());
addEventListener("keydown", (event) => {
  const typing = event.target.closest?.("input, textarea, [contenteditable]");
  if ((event.key === "/" && !typing) || (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey))) {
    event.preventDefault();
    open();
  }
});
