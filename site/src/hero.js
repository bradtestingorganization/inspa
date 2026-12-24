// The hero: a small working model of the app. The page's own heading, text and button can be picked and changed, the
// rule behind them is shown as it changes, and every change can be undone. Until someone touches it, it shows itself.
const stage = document.querySelector(".stage");
const $ = (selector) => stage.querySelector(selector);
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

const sel = $(".sel");
const cursor = $(".cursor");
const demoButton = $(".pill-demo");
const elements = Object.fromEntries(
  [...stage.querySelectorAll("[data-el]")].map((el) => {
    const style = getComputedStyle(el);
    const size = Math.round(Number.parseFloat(style.fontSize));
    const start = { size, weight: Number(style.fontWeight), radius: 8, fill: "" };
    return [el.dataset.el, { el, start, now: { ...start }, text: el.querySelector(".el-text") }];
  }),
);
const NAMES = { heading: "Heading", text: "Text", button: "Button" };
const STEP = { heading: 4, text: 1, button: 1 };
const LIMIT = { heading: [-24, 12], text: [-4, 4], button: [-3, 4] };
let picked = "heading";
let edits = [];

for (const dot of stage.querySelectorAll(".dots button")) dot.style.setProperty("--c", dot.dataset.v || "transparent");

function outline() {
  const { el, text } = elements[picked];
  // Text is outlined to its words, not to the empty space beside them.
  const { top, height, ...whole } = el.getBoundingClientRect().toJSON();
  const { left, width } = el.dataset.filled === undefined && text ? textBox(text) : whole;
  const home = stage.getBoundingClientRect();
  const pad = picked === "button" ? 0 : 6;
  sel.style.width = `${width + pad * 2}px`;
  // The heading's tight lines let its descenders hang below its box.
  sel.style.height = `${height + pad * 2 + (picked === "heading" ? 6 : 0)}px`;
  sel.style.transform = `translate(${left - home.left - pad}px, ${top - home.top - pad}px)`;
}
function textBox(text) {
  const range = document.createRange();
  range.selectNodeContents(text);
  return range.getBoundingClientRect();
}

function draw() {
  for (const { el, start, now } of Object.values(elements)) {
    el.style.fontSize = now.size === start.size ? "" : `${now.size}px`;
    el.style.fontWeight = now.weight === start.weight ? "" : now.weight;
    el.style.borderRadius = now.radius === start.radius ? "" : `${now.radius}px`;
    el.style.background = now.fill;
    el.toggleAttribute("data-filled", now.fill !== "");
  }
  const { start, now } = elements[picked];
  sel.querySelector("span").textContent = NAMES[picked];
  for (const b of stage.querySelectorAll("[data-pick]")) b.setAttribute("aria-pressed", b.dataset.pick === picked);
  for (const seg of stage.querySelectorAll("[data-seg]")) {
    for (const b of seg.children) b.setAttribute("aria-pressed", b.dataset.v === String(now[seg.dataset.seg]));
  }
  $("output").textContent = now.size;

  const line = (text, changed) => {
    const span = document.createElement("span");
    span.textContent = text;
    if (changed) span.className = "add";
    return span;
  };
  $(".panels pre").replaceChildren(
    line(`.${picked} {`),
    line(`  font-size: ${now.size}px;`, now.size !== start.size),
    line(`  font-weight: ${now.weight};`, now.weight !== start.weight),
    line(`  border-radius: ${now.radius}px;`, now.radius !== start.radius),
    line(`  background: ${now.fill || (picked === "button" ? "var(--ink)" : "none")};`, now.fill !== start.fill),
    line("}"),
  );
  $(".pill-count").textContent = edits.length === 0 ? "No changes yet" : edits.length === 1 ? "1 change" : `${edits.length} changes`;
  $(".pill-undo").disabled = edits.length === 0;
  outline();
}

function pick(name) {
  picked = name;
  draw();
}
function change(key, value) {
  const target = elements[picked];
  if (target.now[key] === value) return;
  // Pressing + five times is one change, as in the app.
  const last = edits.at(-1);
  if (!(key === "size" && last?.name === picked && last.key === key)) edits.push({ name: picked, key, before: target.now[key] });
  target.now[key] = value;
  draw();
}
function resize(direction) {
  const { start, now } = elements[picked];
  const [low, high] = LIMIT[picked];
  change("size", Math.max(start.size + low, Math.min(start.size + high, now.size + direction * STEP[picked])));
}
function undo() {
  const last = edits.pop();
  if (!last) return;
  picked = last.name;
  if (last.key === "words") elements[last.name].text.innerHTML = last.before;
  else elements[last.name].now[last.key] = last.before;
  draw();
}

// Rewriting words: click the picked text again, or double-click any.
function rewrite(name) {
  const { text } = elements[name];
  if (!text || text.isContentEditable) return;
  const before = text.innerHTML;
  text.contentEditable = "plaintext-only";
  if (!text.isContentEditable) text.contentEditable = "true";
  text.focus();
  const done = () => {
    text.removeAttribute("contenteditable");
    text.removeEventListener("input", outline);
    text.removeEventListener("keydown", keys);
    if (text.textContent.trim() === "") text.innerHTML = before;
    if (text.innerHTML !== before) edits.push({ name, key: "words", before });
    draw();
  };
  const keys = (event) => {
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    text.blur();
  };
  text.addEventListener("input", outline);
  text.addEventListener("keydown", keys);
  text.addEventListener("blur", done, { once: true });
}

for (const [name, { el, text }] of Object.entries(elements)) {
  // The button stays a link that works. It is picked from the panel.
  if (!text) continue;
  let wasPicked = false;
  el.addEventListener("pointerdown", () => {
    wasPicked = picked === name;
    if (!text.isContentEditable) pick(name);
  });
  el.addEventListener("click", () => wasPicked && rewrite(name));
}
for (const b of stage.querySelectorAll("[data-pick]")) b.addEventListener("click", () => pick(b.dataset.pick));
for (const b of stage.querySelectorAll("[data-size]")) b.addEventListener("click", () => resize(Number(b.dataset.size)));
for (const seg of stage.querySelectorAll("[data-seg]")) {
  seg.addEventListener("click", (event) => {
    const b = event.target.closest("button");
    if (b) change(seg.dataset.seg, seg.dataset.seg === "fill" ? b.dataset.v : Number(b.dataset.v));
  });
}
$(".pill-undo").addEventListener("click", undo);

sel.hidden = false;
draw();
document.fonts.ready.then(outline);
new ResizeObserver(() => {
  // A new window size gives the untouched text a new size of its own.
  for (const item of Object.values(elements)) {
    const { el, start, now } = item;
    const inline = el.style.fontSize;
    el.style.fontSize = "";
    const size = Math.round(Number.parseFloat(getComputedStyle(el).fontSize));
    el.style.fontSize = inline;
    now.size += size - start.size;
    start.size = size;
  }
  draw();
}).observe(stage);

// The demonstration. It runs twice at most, waits while it is out of view, and ends at the first touch.
const HOLD = Symbol("ended");
let running = false;
let visible = true;
let generation = 0;
const at = { x: 0, y: 0 };

async function wait(ms, mine) {
  const until = performance.now() + ms;
  while (performance.now() < until || !visible) {
    await new Promise((resolve) => setTimeout(resolve, 40));
    if (mine !== generation) throw HOLD;
  }
}
async function moveTo(target, mine) {
  const box = target.getBoundingClientRect();
  const home = stage.getBoundingClientRect();
  const x = box.left - home.left + Math.min(box.width * 0.5, 220);
  const y = box.top - home.top + box.height * 0.55;
  const ms = Math.max(420, Math.min(900, Math.hypot(x - at.x, y - at.y) * 1.3));
  Object.assign(at, { x, y });
  cursor.style.transition = `transform ${ms}ms cubic-bezier(.65,0,.35,1), opacity 220ms`;
  cursor.style.transform = `translate(${x - 5}px, ${y - 3}px)`;
  await wait(ms + 60, mine);
}
async function press(act, mine) {
  cursor.classList.add("down");
  await wait(90, mine);
  act();
  cursor.classList.remove("down");
  await wait(120, mine);
}

async function show() {
  const mine = ++generation;
  running = true;
  demoButton.textContent = "Pause";
  const click = async (selector, act) => {
    await moveTo($(selector), mine);
    await press(act, mine);
  };
  try {
    Object.assign(at, { x: stage.clientWidth * 0.62, y: 640 });
    cursor.style.transition = "none";
    cursor.style.transform = `translate(${at.x}px, ${at.y}px)`;
    await wait(1400, mine);
    cursor.style.opacity = 1;
    for (let round = 0; round < 2; round += 1) {
      await click(".el-text", () => pick("heading"));
      await wait(500, mine);
      await moveTo($('[data-size="1"]'), mine);
      for (let i = 0; i < 3; i += 1) {
        await press(() => resize(1), mine);
        await wait(140, mine);
      }
      await wait(900, mine);
      await click('.btn[data-el="button"]', () => pick("button"));
      await wait(500, mine);
      await click('[data-seg="radius"] [data-v="99"]', () => change("radius", 99));
      await wait(500, mine);
      await click('[data-seg="fill"] [data-v="#ffc22e"]', () => change("fill", "#ffc22e"));
      await wait(1300, mine);
      if (round === 1) break;
      await moveTo($(".pill-undo"), mine);
      while (edits.length) {
        await press(undo, mine);
        await wait(260, mine);
      }
      await wait(900, mine);
    }
    end();
    demoButton.hidden = true;
  } catch (reason) {
    if (reason !== HOLD) throw reason;
  }
}
function end() {
  generation += 1;
  running = false;
  cursor.style.opacity = 0;
  cursor.classList.remove("down");
  demoButton.textContent = "Play";
}
demoButton.addEventListener("click", () => {
  if (running) end();
  else {
    while (edits.length) undo();
    show();
  }
});
for (const type of ["pointerdown", "keydown"]) {
  stage.addEventListener(type, (event) => {
    if (running && !demoButton.contains(event.target)) end();
  });
}
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting;
}).observe(stage);
if (!still) {
  demoButton.hidden = false;
  show();
}
