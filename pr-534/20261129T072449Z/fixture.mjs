// Polish fixture for #519: one tile per OV ID, as E06 draws them on the Ledgerly table, light and .e-dark, any zoom.
// node fixture.mjs <repo> <out.html> <zoom> <light|dark>
import { writeFileSync } from "node:fs";
const [repo, out, zoomArg, theme] = process.argv.slice(2);
const z = Number(zoomArg);
const kit = `file://${repo}/packages/kit`;
const fs = `file://${repo}/node_modules/@fontsource`;
const rows = (cells) => `<div class="ac">${cells}</div>`;
const row = (a, b, pill, extra = "") => `<div class="ar"${extra}><span>${a}</span><span>${b}</span>${pill}</div>`;
const over = `<span class="x-pill x-over">Overdue</span>`, due = `<span class="x-pill x-due">Due</span>`;
const lock = `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1"/><path d="M5.5 7V5a2.5 2.5 0 015 0v2"/></svg>`;
const tiles = {
  "OV-3 Chip": rows(`<div class="ar"><span>Globex Corporation</span><span>$29,900.00</span><span class="w">${over}<span class="k-sel" style="inset:-4px"><i></i><i></i><i></i><i></i></span><span class="k-selchip" id="chip" style="left:-4px;top:-27px"><span class="k-label">◇ StatusPill</span></span></span></div>${row("Acme Robotics", "$4,820.50", due)}${row("Initech", "$750.00", due)}`),
  "OV-4 Multi-selection": rows(`<div class="ar"><span>Globex Corporation</span><span>$29,900.00</span><span class="w">${over}<span class="k-sel k-sel--multi" style="inset:-4px"><i></i><i></i><i></i><i></i></span><span class="k-selchip" style="left:-4px;top:-27px"><span class="k-label">2 · StatusPill</span></span></span></div>${row("Acme Robotics", "$4,820.50", due)}<div class="ar"><span>Stark Logistics</span><span>$1,840.00</span><span class="w">${over}<span class="k-sel k-sel--multi" style="inset:-4px"></span></span></div>`),
  "OV-6 Spacing handles (2nd gap: dragging)": `<div class="ac" style="padding:0;gap:0"><div style="position:relative;padding:12px 16px;display:flex;flex-direction:column;gap:12px"><span class="k-pad" style="left:0;right:0;top:0;height:12px"></span><span class="k-pad" style="left:0;top:12px;bottom:12px;width:16px"></span><span class="k-gap" style="left:16px;right:16px;top:28px;height:12px"></span><span class="k-gap" data-drag style="left:16px;right:16px;top:56px;height:12px"></span>${row("Globex Corporation", "$29,900.00", over)}${row("Acme Robotics", "$4,820.50", due)}${row("Initech", "$750.00", due)}<span class="k-sel" style="inset:0"><i></i><i></i><i></i><i></i></span><span class="k-measure k-readout" style="left:120px;top:26px">gap · space-3</span></div></div>`,
  "OV-7 Resize handles": `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center"><span class="w"><span class="x-btn" style="height:34px;padding:0 22px">New invoice</span><span class="k-sel" style="inset:-4px"><i></i><i></i><i></i><i></i><b class="k-edge" data-edge="n"></b><b class="k-edge" data-edge="e"></b><b class="k-edge" data-edge="s"></b><b class="k-edge" data-edge="w"></b></span><span class="k-measure k-readout" style="left:calc(100% + 12px);top:10px">W Hug → 160</span></span></div>`,
  "OV-8 Reorder": `<div class="ac" style="gap:8px"><div class="ar" style="opacity:.35"><span>Globex Corporation</span><span>$29,900.00</span>${over}</div><div style="position:relative;height:0"><span class="k-insert" style="left:-6px;right:-6px;top:-1px"></span></div>${row("Acme Robotics", "$4,820.50", due)}${row("Initech", "$750.00", due)}</div><div class="ar" style="position:absolute;left:40px;top:22px;width:260px;padding:6px 10px;box-sizing:border-box;background:#fff;color:#111827;border-radius:4px;box-shadow:var(--sh-2);transform:rotate(-1.5deg);font:12px system-ui,sans-serif"><span>Globex Corporation</span><span>$29,900.00</span>${over}</div>`,
  "OV-9 Text editing": rows(`<div class="ar"><span class="w">Globex Corporat<span style="display:inline-block;width:0;height:14px;vertical-align:-2px;position:relative"><span class="k-caret" style="left:0;top:0"></span></span>ion<span class="k-textedit" style="inset:-3px"></span><span class="k-selchip" style="left:-3px;top:-27px"><span class="k-label">Editing text · Esc keeps</span></span></span><span>$29,900.00</span>${over}</div>${row("Acme Robotics", "$4,820.50", due)}${row("Initech", "$750.00", due)}`),
  "OV-10 Component boundary (outside dims to 35%)": `<div class="k-boundary-clip" style="left:16px;top:24px;width:300px;height:160px;border-radius:4px"><div class="ac" style="position:static;padding:8px 10px;gap:8px;height:100%;width:100%;box-shadow:none"><span style="font-weight:600;align-self:flex-end">Invoices <span class="x-btn" style="height:22px">New invoice</span></span><div style="display:flex;flex-direction:column;gap:10px;padding:8px 6px">${row("Globex Corporation", "$29,900.00", over)}${row("Acme Robotics", "$4,820.50", due)}</div>${row("Showing 2 of 48", "", "<span>Next →</span>")}</div><span class="k-boundary" style="left:10px;top:44px;width:280px;height:66px"></span></div><span class="k-selchip k-selchip--component" style="left:25px;top:46px"><span class="k-label">◇ InvoiceTable · inside</span></span>`,
  "OV-11 Lock mark": rows(`<div class="ar"><span class="w" style="font-weight:600;font-size:14px">Invoices<span class="k-hover k-hover--lock" style="inset:-3px"></span><span class="k-selchip k-selchip--lock" style="left:-3px;top:-27px">${lock}<span class="k-label">PageHeader · locked</span></span></span><span></span><span class="x-btn">New invoice</span></div>${row("Globex Corporation", "$29,900.00", over)}`),
  "OV-12 Sketch marks (row 3: faded)": rows(`<div class="ar"><span>Globex Corporation</span><span>$29,900.00</span><span class="w">${over}<span class="k-sketch k-sketch--ring" style="inset:-9px -12px"></span></span></div>${row("Acme Robotics", "$4,820.50", due)}<div class="ar"><span>Initech</span><span>$750.00</span><span class="w">${due}<span class="k-sketch k-sketch--ring k-sketch--faded" style="inset:-9px -12px"></span></span></div>`) + `<span class="k-sketch k-sketch-word" style="left:236px;top:6px">louder</span><svg class="k-sketch" viewBox="0 0 20 20" style="left:256px;top:26px;width:20px;height:20px"><path d="M4 2 L12 16 M12 16 L13 10 M12 16 L7 13"/></svg>`,
  "OV-13 Alignment guides": `<div class="v-frame" style="left:24px;top:44px;width:110px;height:80px"></div><div class="v-frame v-frame--sel" style="left:214px;top:44px;width:110px;height:80px"></div><span class="k-guide k-guide--h" style="left:14px;right:6px;top:44px"></span><span class="k-measure k-readout" style="left:162px;top:72px">80</span><span class="k-guide k-guide--h" style="left:134px;top:94px;width:80px"></span><span class="k-guide k-guide--v" style="left:214px;top:20px;height:130px"></span>`,
  "OV-14 Interact mode": `<div class="ac" style="top:44px">${row("Globex Corporation", "$29,900.00", over)}${row("Acme Robotics", "$4,820.50", due)}${row("Initech", "$750.00", due)}</div><span class="v-banner v-banner--quiet" style="position:absolute;left:16px;top:8px;height:26px;font-size:11px;padding:0 10px"><svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M6.8 5.6l3.6 2.4-3.6 2.4z"/></svg>Interact · clicks go to the app · ⌘-click selects</span>`,
};
const W = 340, H = 196;
const html = `<!doctype html><html><head><meta charset="utf-8"><title>#519 overlay marks</title>
<link rel="stylesheet" href="${fs}/instrument-sans/400.css"><link rel="stylesheet" href="${fs}/instrument-sans/600.css">
<link rel="stylesheet" href="${fs}/instrument-serif/400-italic.css"><link rel="stylesheet" href="${fs}/ibm-plex-mono/500.css">
<link rel="stylesheet" href="${kit}/tokens.css"><link rel="stylesheet" href="${kit}/tokens-dark.css">
<link rel="stylesheet" href="${kit}/canvas.css"><link rel="stylesheet" href="${kit}/surfaces.css"><link rel="stylesheet" href="${kit}/overlay.css">
<style>
body{margin:0;padding:20px;background:var(--canvas);color:var(--ink);font-family:var(--sans)}
h1{font-size:14px;margin:0 0 14px;font-weight:600}
.grid{display:grid;grid-template-columns:repeat(${z >= 2 ? 2 : 4},max-content);gap:16px}
.tile{display:flex;flex-direction:column;gap:6px}
.tile b{font:600 12px/16px var(--sans)}
.stage{position:relative;width:${W * z}px;height:${H * z}px;border-radius:10px;background:var(--fill);overflow:hidden}
.cam{position:absolute;left:0;top:0;width:${W}px;height:${H}px;transform:scale(${z});transform-origin:0 0;--k-zoom:${z}}
.ac{position:absolute;left:16px;top:40px;width:300px;box-sizing:border-box;padding:12px 16px;display:flex;flex-direction:column;gap:12px;background:#fff;border-radius:4px;box-shadow:0 1px 2px rgba(28,27,24,.1),0 6px 20px rgba(28,27,24,.08);font:12px/16px system-ui,-apple-system,sans-serif;color:#111827}
.ar{display:flex;align-items:center;gap:10px}.ar>span:nth-child(2){margin-left:auto}
.w{position:relative;display:inline-block}
.x-pill{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;font-size:11px;font-weight:600}
.x-over{background:#fde2e1;color:#b42318}.x-due{background:#fef3c7;color:#92400e}
.x-btn{display:inline-flex;align-items:center;height:28px;padding:0 12px;border-radius:6px;background:#2563eb;color:#fff;font:600 12px system-ui,sans-serif}
.v-frame{position:absolute;background:#fff;border-radius:4px;box-shadow:0 1px 2px rgba(28,27,24,.12)}
.v-frame--sel{box-shadow:0 0 0 calc(1.5px / ${z}) var(--sel)}
</style></head><body class="${theme === "dark" ? "e-dark" : ""}">
<h1>#519 overlay marks · ${theme === "dark" ? ".e-dark" : "light"} · ${Math.round(z * 100)}% (camera scale ${z}, --k-zoom ${z})</h1>
<div class="grid">${Object.entries(tiles).map(([name, body]) => `<div class="tile"><div class="stage"><div class="cam">${body}</div></div><b>${name}</b></div>`).join("")}</div>
</body></html>`;
writeFileSync(out, html);
