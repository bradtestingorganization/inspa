// The home page is one canvas. Scrolling flies from page to page on it, the logo docks in the bar, and two panels edit
// what is on it: one this page, the other the shop that runs in the middle of it.
const $ = (s, from = document) => from.querySelector(s);
const $$ = (s, from = document) => [...from.querySelectorAll(s)];
const root = document.documentElement;
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
root.classList.add(still ? "still" : "moving");
const clamp = (n, low = 0, high = 1) => Math.max(low, Math.min(high, n));
const mix = (a, b, t) => a + (b - a) * t;
const ease = (t) => t * t * t * (t * (6 * t - 15) + 10);

let last = "",
  rest = 0;
const fly = $(".fly"),
  pin = $(".pin"),
  world = $(".world"),
  spots = $$(".spot"),
  panel = $(".panel"),
  mini = $(".mini");
// Where each page lies on the canvas, in screens.
const AT = {
  home: [0, 0],
  shop: [1.6, 0],
  slop: [2.9, 0],
  hand: [2.9, 1.36],
  ask: [1.6, 1.36],
  three: [0.3, 1.36],
  pr: [0.3, 2.72],
  works: [1.6, 2.72],
  get: [2.9, 2.72],
};
const key = (el) => el.className.match(/s-(\w+)/)[1];
let W = 0,
  H = 0,
  stops = [],
  total = 0;
function measure() {
  W = pin.clientWidth;
  H = pin.clientHeight;
  const narrow = W <= 900;
  // On a narrow screen the pages lie further apart, so a neighbour never shows beside the one being read.
  for (const el of spots) {
    const [x, y] = AT[key(el)];
    el.style.left = `${x * W}px`;
    el.style.top = `${y * H}px`;
  }
  const mid = (k, z = 1, dx = 0, dy = 0) => ({ k, x: AT[k][0] * W + W / 2 + dx, y: AT[k][1] * H + H / 2 + dy, z });
  const all = Math.min(W / (4.6 * W), H / (4.7 * H));
  const out = narrow ? 0.48 : Math.min(0.62, ((W - 460) / W) * 0.84);
  const plan = [
    [mid("home"), 0, 0.12],
    [{ ...mid("home", out, narrow ? 0 : 160 / out, narrow ? H * 0.296 : 0), framed: 1 }, 0.9, 0.75],
    [mid("shop"), 0.85, 0.95],
    [mid("slop"), 0.8, 0.85],
    [mid("hand"), 0.8, 0.6],
    [mid("ask"), 0.8, 0.6],
    [mid("three"), 0.8, 0.6],
    [mid("pr"), 0.8, 0.6],
    [mid("works"), 0.8, 0.6],
    [{ k: "all", x: 1.95 * W, y: 1.78 * H, z: all }, 0.7, 0.25],
    [mid("get"), 0.9, 0.15],
  ];
  let at = 0;
  stops = plan.map(([s, go, stay]) => {
    at += go * H;
    const from = at;
    at += stay * H;
    return { ...s, from, to: at };
  });
  total = at;
  if (!still) fly.style.height = `${total + H}px`;
  const shop = $(".shop"),
    frame = $("iframe"),
    scale = shop.clientWidth > 620 ? shop.clientWidth / 1280 : 1;
  frame.style.width = `${shop.clientWidth / scale}px`;
  frame.style.height = `${shop.clientHeight / scale}px`;
  frame.style.transform = `scale(${scale})`;
  // The lines from page to page
  const a = (k, fx, fy) => [(AT[k][0] + fx) * W, (AT[k][1] + fy) * H];
  const line = ([x1, y1], [x2, y2]) => {
    const n = Math.atan2(y2 - y1, x2 - x1) * 57.3;
    return `<path d="M${x1} ${y1}L${x2} ${y2}"/><path class="tip" transform="translate(${x2} ${y2}) rotate(${n})" d="M10 0L-10 -11V11Z"/>`;
  };
  const right = (from, to) => line(a(from, 1.03, 0.5), a(to, -0.02, 0.5));
  const left = (from, to) => line(a(from, -0.02, 0.5), a(to, 1.02, 0.5));
  const down = (from, to) => line(a(from, 0.5, 1.04), a(to, 0.5, 0));
  $(".lines").innerHTML =
    right("home", "shop") +
    right("shop", "slop") +
    down("slop", "hand") +
    left("hand", "ask") +
    left("ask", "three") +
    down("three", "pr") +
    right("pr", "works") +
    right("works", "get");
  const s = 130 / (3.9 * W);
  mini.innerHTML = `<div style="height:${3.72 * H * s}px">${spots
    .map((el) => {
      const [x, y] = AT[key(el)];
      return `<a href="#${key(el)}" data-go="${key(el)}" aria-label="${el.dataset.name}" title="${el.dataset.name}" style="left:${x * W * s}px;top:${y * H * s}px;width:${W * s}px;height:${H * s}px"></a>`;
    })
    .join("")}<i></i></div>`;
  mini.s = s;
}
const topOf = () => fly.getBoundingClientRect().top + scrollY;
const goTo = (k, behavior = "smooth") => {
  const s = stops.filter((q) => q.k === k).at(-1);
  scrollTo({ top: topOf() + (k === "home" ? 0 : mix(s.from, s.to, 0.3)), behavior });
};
document.addEventListener("click", (e) => {
  const a = e.target.closest('a[href="#get"], a[data-go], a[href="#main"]');
  if (!a || still) return;
  e.preventDefault();
  goTo(a.dataset.go ?? (a.hash === "#get" ? "get" : "home"));
});
world.addEventListener("focusin", (e) => {
  pin.scrollTop = pin.scrollLeft = 0;
  const spot = e.target.closest(".spot");
  if (!still && spot && e.target.matches(":focus-visible") && !e.target.isContentEditable) goTo(key(spot));
});
// Tabbing into the shop tells this page nothing but that it lost the focus.
addEventListener("blur", () => {
  const { activeElement } = document;
  if (still || activeElement?.tagName !== "IFRAME") return;
  const { left, right, top, bottom } = activeElement.getBoundingClientRect();
  if (right < 0 || left > W || bottom < 0 || top > H) goTo("shop");
});

// The sky: the logo's spiral as light, with grain. One small shader, drawn at half size and only while it is seen.
const SHADER = `precision highp float;
uniform vec2 size; uniform float turn; uniform vec2 heart; uniform vec2 calm; uniform float reach; uniform vec3 tint[6];
float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
void main(){
  vec2 uv = gl_FragCoord.xy / size;
  vec2 p = (uv - heart) * vec2(size.x / size.y, 1.) * .6;
  p += (noise(p * 1.7 + turn * .15) - .5) * .16;
  float r = length(p) + .02;
  float arm = atan(p.y, p.x) + log(r) * 2.6 - turn;
  float wave = .5 + .5 * cos(arm);
  float near = smoothstep(reach, .03, r) * smoothstep(calm.x, calm.y, uv.y);
  float light = pow(wave, 1.6) * near + smoothstep(.34, .0, r) * .55 * smoothstep(calm.x, calm.y, uv.y);
  vec3 c = mix(tint[0], tint[1], smoothstep(.2, 1.3, r) * (.4 + .6 * (1. - wave)));
  c = mix(c, tint[2], smoothstep(.08, .42, light));
  c = mix(c, tint[3], smoothstep(.36, .72, light));
  c = mix(c, tint[4], smoothstep(.66, .92, light));
  c = mix(c, tint[5], smoothstep(.86, 1.25, light));
  c += (hash(gl_FragCoord.xy + fract(turn) * 91.) - .5) * .1;
  gl_FragColor = vec4(c, 1.);
}`;
// Each sky from its ground to its brightest light.
const TINTS = [
  [0.07, 0.18, 0.98, 0.05, 0.1, 0.66, 0.38, 0.52, 1, 1, 0.56, 0.72, 1, 0.45, 0.22, 1, 0.78, 0.25],
  [0.62, 0.05, 0.04, 0.3, 0.02, 0.05, 0.86, 0.13, 0.05, 1, 0.33, 0.08, 1, 0.62, 0.12, 1, 0.9, 0.55],
  [0.03, 0.27, 0.2, 0.01, 0.14, 0.12, 0.08, 0.47, 0.32, 0.35, 0.74, 0.38, 0.79, 0.95, 0.42, 1, 0.98, 0.72],
];
let tint = 0;
function sky(canvas, place) {
  const gl = canvas.getContext("webgl", { antialias: false, powerPreference: "low-power" });
  // Without WebGL the plain gradient behind it shows.
  if (!gl) return () => {};
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, "attribute vec2 at; void main(){ gl_Position = vec4(at, 0., 1.); }"],
    [gl.FRAGMENT_SHADER, SHADER],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    canvas.remove();
    return () => {};
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.bindAttribLocation(program, 0, "at");
  gl.vertexAttribPointer(gl.getAttribLocation(program, "at"), 2, gl.FLOAT, false, 0, 0);
  const at = (name) => gl.getUniformLocation(program, name);
  const [size, turn, middle, quiet, far] = ["size", "turn", "heart", "calm", "reach"].map(at);
  const colors = at("tint");
  let where = place(canvas);
  let shown = true;
  const watcher = new IntersectionObserver(([entry]) => {
    shown = entry.isIntersecting;
  });
  watcher.observe(canvas);
  const fit = new ResizeObserver(() => {
    canvas.width = Math.round(canvas.clientWidth * 0.6);
    canvas.height = Math.round(canvas.clientHeight * 0.6);
    where = place(canvas);
    gl.viewport(0, 0, canvas.width, canvas.height);
    draw(last, true);
  });
  let last = 0;
  const draw = (angle, force) => {
    last = angle;
    if (!shown && !force) return;
    gl.uniform2f(size, canvas.width, canvas.height);
    gl.uniform1f(turn, angle);
    const { heart, calm, reach: wide } = where;
    gl.uniform2f(middle, ...heart);
    gl.uniform2f(quiet, ...calm);
    gl.uniform1f(far, wide);
    gl.uniform3fv(colors, TINTS[tint]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  fit.observe(canvas);
  return draw;
}
const skies = [
  // Behind the heading the spiral opens to its right, and it is dark again where the small words start.
  sky($(".home-board .sky"), () =>
    innerWidth > 900 ? { heart: [0.86, 0.74], calm: [0.02, 0.2], reach: 0.62 } : { heart: [0.86, 0.74], calm: [0.36, 0.5], reach: 0.6 },
  ),
  sky($(".get-board .sky"), () => ({ heart: [0.3, 0.98], calm: [-1, -0.9], reach: 0.72 })),
];

const lockup = $(".lockup");
if (!still) document.body.append(lockup); // out of the world, which moves
const spiral = $(".lockup .spiral"),
  place = $(".mark-place"),
  small = $(".bar-brand img");
const len = spiral.getTotalLength(),
  LW = Number(lockup.getAttribute("viewBox").split(" ")[2]);
const opened = performance.now();
const slop = $(".slop");
function frame(now) {
  const s = clamp(scrollY - topOf(), 0, total);
  let i = stops.findIndex((q) => s <= q.to);
  if (i < 0) i = stops.length - 1;
  const b = stops[i],
    a = stops[i - 1] ?? b;
  const p = s >= b.from ? 1 : ease(clamp((s - a.to) / (b.from - a.to)));
  const far = a.k !== b.k && a.k !== "all" && b.k !== "all" && !a.framed;
  const z = a.z ** (1 - p) * b.z ** p * (1 - (far ? 0.42 : 0) * Math.sin(Math.PI * p));
  // Zooming and travelling share one curve on the screen, so the way in never swings past its target.
  const q = a.z === b.z ? p : (1 / a.z - 1 / z) / (1 / a.z - 1 / b.z);
  const x = mix(a.x, b.x, far ? p : clamp(q)),
    y = mix(a.y, b.y, far ? p : clamp(q));
  const state = [x, y, z].map((n) => n.toFixed(3)).join();
  if (state !== last) {
    last = state;
    rest = 0;
    world.style.willChange = "transform";
    const tx = W / 2 - x * z,
      ty = H / 2 - y * z;
    world.style.transform = `translate(${tx}px, ${ty}px) scale(${z})`;
    let d = 26 * z;
    while (d < 15) d *= 2;
    pin.style.setProperty("--ds", `${d}px`);
    pin.style.setProperty("--dx", `${tx % d}px`);
    pin.style.setProperty("--dy", `${ty % d}px`);
    const framed = clamp((a.framed ? 1 - p : b.framed ? p : 0) * 1.6);
    root.style.setProperty("--framed", framed);
    panel.classList.toggle("in", framed > 0.98);
    mini.classList.toggle("in", (i > 1 && i < stops.length - 1) || (i === 1 && p === 1));
    const m = mini.s,
      box = $("i", mini);
    Object.assign(box.style, { left: `${(x - W / z / 2) * m}px`, top: `${(y - H / z / 2) * m}px`, width: `${(W / z) * m}px`, height: `${(H / z) * m}px` });
    const on = p > 0.5 ? b.k : a.k;
    for (const l of $$("a", mini)) l.classList.toggle("on", l.dataset.go === on);
  } else if (++rest === 6) world.style.willChange = "";
  // The scribble is drawn as the page comes near and while it is read.
  const at = stops.find((q) => q.k === "slop");
  slop.style.setProperty("--drawn", clamp((s - at.from + H * 0.12) / (H * 0.6)));
  for (const draw of skies) draw(1.1 + (now - opened) * 0.00013 + scrollY * 0.0009);
  // The logo leaves the page for the bar while its spiral winds.
  const t = ease(clamp(s / (H * 0.55)));
  const to = small.getBoundingClientRect(),
    from = { left: place.offsetLeft, top: place.offsetTop, width: place.offsetWidth };
  const w = mix(from.width, to.width, t);
  lockup.style.width = `${LW}px`;
  lockup.style.transform = `translate(${mix(from.left, to.left, t)}px, ${mix(from.top, to.top, t)}px) scale(${w / LW})`;
  root.classList.toggle("docked", t > 0.7);
  spiral.style.strokeDasharray = len;
  spiral.style.strokeDashoffset = len * (1 - ease(clamp((now - opened - 200) / 1100)) * (1 - Math.sin(Math.PI * t) * 0.8));
  requestAnimationFrame(frame);
}

// The panel edits this page.
const head = $(".h1-in"),
  h1 = $("h1");
const PAGE = [
  ["Cobalt", "linear-gradient(135deg, #1f3fff 45%, #ff9dbd, #ffc22e)"],
  ["Ember", "linear-gradient(135deg, #8d0d0b 40%, #ff5a2b, #ffe08a)"],
  ["Garden", "linear-gradient(135deg, #06362a 40%, #1f8a5b, #d9f77a)"],
];
let size = 0;
const tell = () => {
  $("[data-out=size]").textContent = size;
  $(".p-code").textContent = `h1 {\n  font-size: ${size}px;\n  font-weight: ${getComputedStyle(h1).fontWeight};\n}`;
};
const readSize = () => {
  size = Math.round(Number.parseFloat(getComputedStyle(h1).fontSize));
  tell();
};
for (const b of $$("[data-size]"))
  b.addEventListener("click", () => {
    size = clamp(size + 8 * b.dataset.size, 24, 400);
    h1.style.setProperty("--size", `${size}px`);
    tell();
  });
for (const b of $$("[data-weight]"))
  b.addEventListener("click", () => {
    h1.style.setProperty("--weight", b.dataset.weight);
    for (const o of $$("[data-weight]")) o.setAttribute("aria-pressed", o === b);
    tell();
  });
PAGE.forEach(([name, color], n) => {
  const b = document.createElement("button");
  b.type = "button";
  b.ariaLabel = name;
  b.setAttribute("aria-pressed", n === 0);
  b.style.setProperty("--c", color);
  b.addEventListener("click", () => {
    tint = n;
    document.body.dataset.sky = n;
    for (const o of $$(".p-dots button")) o.setAttribute("aria-pressed", o === b);
  });
  $(".p-dots").append(b);
});
head.addEventListener("dblclick", () => {
  if (!panel.classList.contains("in")) return;
  head.contentEditable = "plaintext-only";
  head.focus();
  getSelection().selectAllChildren(head);
});
head.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === "Escape") {
    e.preventDefault();
    head.blur();
  }
});
head.addEventListener("blur", () => {
  head.contentEditable = "false";
  if (!head.textContent.trim()) head.textContent = "Design on the real app";
});

new ResizeObserver(() => {
  measure();
  last = "";
  readSize();
}).observe(pin);
measure();
readSize();
if (!still) requestAnimationFrame(frame);
else for (const draw of skies) draw(1.1);

const stop = $(".belt-stop");
stop.addEventListener("click", () => {
  const stopped = $(".belts").classList.toggle("stopped");
  stop.setAttribute("aria-pressed", stopped);
  stop.textContent = stopped ? "Move the logos" : "Stop the logos";
});
const realPin = $(".s-shop");

// The panel. The shop answers with what is picked and the rule that draws it.
const shop = $("iframe");
const tool = $(".tool");
const LABEL = { "font-size": "Size", height: "Height", "border-radius": "Corners", color: "Color", background: "Color" };
const STEP = { "font-size": 4, height: 12, "border-radius": 6 };
const MOST = { "font-size": 160, height: 320, "border-radius": 120 };
const PAINT = ["#0f3d2e", "#ffc22e", "#ff7aa8", "#fffaf0", "#3f63e8"];
const PAINT_NAME = ["Leaf green", "Marigold", "Pink", "Cream", "Cornflower"];
const say = (message) => shop.contentWindow.postMessage({ inspa: true, ...message }, "*");
let editing = false;
const hex = (value) => {
  const rgb = value.match(/\d+/g);
  return value.startsWith("rgb") && rgb
    ? `#${rgb
        .slice(0, 3)
        .map((n) => Number(n).toString(16).padStart(2, "0"))
        .join("")}`
    : value;
};

function setMode(on) {
  editing = on;
  for (const b of $$("[data-mode]", tool)) b.setAttribute("aria-pressed", (b.dataset.mode === "edit") === on);
  $(".tool-edit", tool).hidden = !on;
  realPin.classList.toggle("editing", on);
  say({ editing: on });
}
for (const b of $$("[data-mode]", tool)) b.addEventListener("click", () => setMode(b.dataset.mode === "edit"));
$(".tool-undo").addEventListener("click", () => say({ undo: true }));

const make = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
};
let shownFor = "";
function show({ picked, edits }) {
  $(".tool-undo").disabled = edits === 0;
  $(".tool-undo").textContent = edits > 1 ? `Undo (${edits} changes)` : "Undo";
  const fields = $(".tool-fields");
  if (!picked) {
    shownFor = "";
    $(".tool-name").textContent = "Click something in the shop";
    fields.replaceChildren();
    $(".tool-code").textContent = "";
    return;
  }
  const note = picked.shared > 1 ? `${picked.shared} of them, drawn by one rule` : picked.words ? "Double-click it to rewrite it" : picked.file;
  $(".tool-name").replaceChildren(picked.name, make("span", { textContent: note }));
  if (shownFor !== picked.selector) {
    shownFor = picked.selector;
    fields.replaceChildren(
      ...Object.keys(picked.props).map((prop) => {
        const label = make("span", { textContent: LABEL[prop] });
        const row = make("div");
        if (STEP[prop]) {
          const value = make("output");
          value.dataset.prop = prop;
          const step = (by) => () => say({ set: [prop, `${clamp(Number.parseInt(value.textContent, 10) + by * STEP[prop], 0, MOST[prop])}px`] });
          const less = make("button", { type: "button", textContent: "−", ariaLabel: `${LABEL[prop]}, less`, onclick: step(-1) });
          const more = make("button", { type: "button", textContent: "+", ariaLabel: `${LABEL[prop]}, more`, onclick: step(1) });
          row.append(label, make("div", { className: "num" }, less, value, more));
        } else {
          const dots = PAINT.map((c, i) => {
            const dot = make("button", { type: "button", ariaLabel: PAINT_NAME[i], onclick: () => say({ set: [prop, c] }) });
            dot.style.setProperty("--c", c);
            dot.dataset.paint = c;
            dot.dataset.prop = prop;
            return dot;
          });
          row.append(label, make("div", { className: "dots" }, ...dots));
        }
        return row;
      }),
    );
  }
  for (const out of $$("output", fields)) out.textContent = Math.round(Number.parseFloat(picked.seen[out.dataset.prop]));
  for (const dot of $$("[data-paint]", fields)) dot.setAttribute("aria-pressed", hex(picked.seen[dot.dataset.prop]) === dot.dataset.paint);
  $(".tool-code").replaceChildren(
    `${picked.selector} {\n`,
    ...Object.entries(picked.props).map(([p, v]) => make("span", { className: picked.changed.includes(p) ? "add" : "", textContent: `  ${p}: ${hex(v)};\n` })),
    "}",
  );
}
addEventListener("message", ({ source, data }) => {
  if (source !== shop.contentWindow || !data?.inspa) return;
  if (data.ready) say({ editing });
  else if ("edits" in data && editing) show(data);
});
