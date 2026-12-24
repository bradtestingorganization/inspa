// The home page: the big logo that shrinks into the bar, the picture wiped away by the running app, the pages crossed
// sideways, and the panel that edits the app in the page.
const $ = (selector, from = document) => from.querySelector(selector);
const $$ = (selector, from = document) => [...from.querySelectorAll(selector)];
const root = document.documentElement;
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const byHand = still || matchMedia("(max-width: 900px), (pointer: coarse)").matches;
root.classList.toggle("still", still);
root.classList.toggle("moving", !still);
root.classList.toggle("by-hand", byHand);
const clamp = (n, low = 0, high = 1) => Math.max(low, Math.min(high, n));
const mix = (a, b, t) => a + (b - a) * t;
const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

// The poppy on the drawing page is the shop's own flower.
$(".petals").innerHTML = Array.from(
  { length: 5 },
  (_, i) =>
    `<path transform="rotate(${i * 72})" d="M0 0C-46 -24 -44 -92 0 -90C44 -92 46 -24 0 0Z" fill="#f0432c" stroke="rgba(20,20,20,.13)" stroke-width="1.5"/>`,
).join("");

// The sky: the logo's spiral as light, with grain. One small shader, drawn at half size and only while it is seen.
const SHADER = `precision highp float;
uniform vec2 size; uniform float turn; uniform vec2 heart; uniform vec2 calm; uniform float reach; uniform vec3 tint[6];
float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
void main(){
  vec2 uv = gl_FragCoord.xy / size;
  vec2 p = (uv - heart) * vec2(size.x / size.y, 1.);
  p += (noise(p * 1.7 + turn * .15) - .5) * .28;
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
addEventListener("message", ({ data }) => {
  if (!data || !TINTS[data.bg]) return;
  tint = Number(data.bg);
  root.dataset.bg = data.bg;
  if (still) frame(performance.now());
});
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
  // Behind the big logo, and dark again where the words start.
  sky($(".open .sky"), (canvas) => {
    // The spiral opens to the right of the heading and is dark again where the small words start.
    const tall = canvas.clientHeight;
    const words = 1 - innerHeight / tall;
    return { heart: [0.8, 1 - (innerHeight * 0.36) / tall], calm: [words - 0.02, words + 0.12], reach: 0.62 };
  }),
  sky($(".end .sky"), () => ({ heart: [0.46, 0.02], calm: [-1, -0.9], reach: 0.95 })),
];

// Everything that follows the scroll is worked out here, once per frame.
const lockup = $(".lockup");
const spiral = $(".lockup .spiral");
const spiralLength = spiral.getTotalLength();
const big = $(".open-mark");
const small = $(".bar-brand img");
const real = $(".real");
const realPin = $(".real-pin");
const ways = $(".ways");
const track = $(".track");
const pages = $$(".way");
const map = $(".map");
const [, , lockupWidth] = lockup.getAttribute("viewBox").split(" ").map(Number);
let reach = 0;

function measure() {
  if (!byHand) {
    reach = track.scrollWidth - innerWidth;
    ways.style.height = `${reach * 1.15 + innerHeight}px`;
    // The note under the pages sits below the pinned part.
    ways.style.paddingBottom = "0px";
  }
  const box = $(".side-live .shop");
  const wide = box.clientWidth > 620;
  const frame = $("iframe");
  const scale = wide ? box.clientWidth / 1280 : 1;
  frame.style.width = `${box.clientWidth / scale}px`;
  frame.style.height = `${box.clientHeight / scale}px`;
  frame.style.transform = `scale(${scale})`;
}

const opened = performance.now();
let spin = 0;
function frame(now) {
  // The logo: from the width of the page to its place in the bar.
  const from = big.getBoundingClientRect();
  const to = small.getBoundingClientRect();
  const start = from.top + scrollY;
  const t = still ? 0 : ease(clamp(scrollY / (start + from.height * 0.9)));
  const width = mix(from.width, to.width, t);
  const top = still ? start : mix(from.top + scrollY * t * 0.35, to.top, t);
  if (!still) lockup.style.width = `${lockupWidth}px`;
  if (!still) lockup.style.transform = `translate(${mix(from.left, to.left, t)}px, ${top}px) scale(${width / lockupWidth})`;
  root.classList.toggle("docked", t > 0.86);
  // The spiral draws itself in, then winds back and out again on the way up.
  const drawn = still ? 1 : clamp((now - opened - 250) / 1300);
  const wound = 1 - Math.sin(Math.PI * t) * 0.72;
  spiral.style.strokeDasharray = spiralLength;
  spiral.style.strokeDashoffset = spiralLength * (1 - ease(drawn) * wound);
  if (!still) {
    $(".open-app").style.setProperty("--grow", mix(0.92, 1, clamp(scrollY / (innerHeight * 0.6))));
    spin += 0.0022;
  }
  for (const draw of skies) draw(1.1 + spin + scrollY * 0.0009);

  // The picture is wiped off the product.
  if (!still) {
    const box = real.getBoundingClientRect();
    const gone = clamp((-box.top - innerHeight * 0.25) / (innerHeight * 1.1));
    realPin.style.setProperty("--cut", `${ease(gone) * 101}%`);
    $(".wipe").hidden = gone === 1;
    $(".side-live").inert = gone < 0.6;
  }

  if (!byHand) {
    const along = clamp(-ways.getBoundingClientRect().top / (ways.offsetHeight - innerHeight - $(".ways-note").offsetHeight));
    track.style.transform = `translate3d(${-along * reach}px, 0, 0)`;
    let near = pages[0];
    let least = Number.POSITIVE_INFINITY;
    for (const page of pages) {
      const { left, width: w } = page.getBoundingClientRect();
      const off = Math.abs(left + w / 2 - innerWidth / 2);
      if (off < least) [near, least] = [page, off];
      if (page.classList.contains("w-draw")) page.style.setProperty("--drawn", clamp((innerWidth * 0.75 - left) / (innerWidth * 0.6)));
    }
    for (const page of pages) page.classList.toggle("on", page === near && least < innerWidth * 0.55);
    const first = pages[0].offsetLeft;
    const step = pages[1].offsetLeft - first;
    const middle = along * reach + innerWidth / 2 - pages[0].offsetWidth / 2;
    map.style.setProperty("--at", `${clamp((middle - first) / step, -0.12, 4) * 40}px`);
  }
  if (!still) requestAnimationFrame(frame);
}
const sizes = new ResizeObserver(() => {
  measure();
  if (still) frame(performance.now());
});
sizes.observe(document.body);
measure();
requestAnimationFrame(frame);

// Tabbing to something in a page that is off to the side brings that page in.
if (!byHand) {
  const goTo = (page) => {
    const x = page.offsetLeft - (innerWidth - page.offsetWidth) / 2;
    const span = ways.offsetHeight - innerHeight - $(".ways-note").offsetHeight;
    scrollTo({ top: ways.offsetTop + clamp(x / reach) * span, behavior: "smooth" });
  };
  track.addEventListener("focusin", (event) => {
    $(".ways-pin").scrollLeft = 0;
    const page = event.target.closest(".way");
    if (page && event.target.matches(":focus-visible")) goTo(page);
  });
  track.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const now = pages.findIndex((p) => p.classList.contains("on"));
    goTo(pages[clamp(now + step, 0, pages.length - 1)]);
  });
}

// The panel. The shop answers with what is picked and the rule that draws it.
const shop = $("iframe");
const tool = $(".side-live .tool");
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
