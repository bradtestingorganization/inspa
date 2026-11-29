// The Figma on-ramp kit (#692; master doc › Product features › Explore without Figma › The Figma on-ramp, FR-20):
// @inspa/kit/import.css draws the import sheet, the mapping report, the reference image and the token proposals on
// the inspa tokens only, light, Neutral light and dark, and moves only inside no-preference.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { block, colour, contrast, dark, decl, eDark, eNeutral, kit, light, names, over, read, ruleOf, tokenProblems, used } from "./css";

const css = read("import.css");
const rule = ruleOf(css);
const px = (v: string | undefined) => Number(v?.match(/^(-?[\d.]+)px$/)?.[1]);
const noPref = block(css, "@media (prefers-reduced-motion: no-preference) {");
const LOCAL = ["--i", "--v-sw", "--v-len"];
const fixture = readFileSync(join(kit, "test/fixtures/import.html"), "utf8");

describe("@inspa/kit Figma on-ramp (#692)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./import.css"]).toBe("./import.css");
    expect(pkg.files).toContain("import.css");
  });

  it("reads inspa tokens only: no raw colours, every var defined in light, Neutral light and dark", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(rgba?|hsla?)\(/);
    expect(tokenProblems(css, LOCAL)).toEqual([]);
    // Neutral light (the default editor theme) redeclares the colour tokens it changes; the rest come from :root.
    const lightNames = names(light);
    for (const name of used(css)) {
      if (LOCAL.includes(name)) continue;
      expect(lightNames.has(name) || names(eNeutral).has(name), name).toBe(true);
    }
  });

  it("frame picker: 120 x 80 thumbs, checked rings them 1.5 px in --sel and shows the tick", () => {
    const pic = rule(".v-imp-thumb .v-thumb");
    expect(px(decl(pic, "width"))).toBe(120);
    expect(px(decl(pic, "height"))).toBe(80);
    expect(px(decl(rule(".v-imp-thumb"), "width"))).toBe(120);
    expect(decl(rule(".v-imp-grid"), "grid-template-columns")).toBe("repeat(auto-fill, 120px)");
    expect(decl(rule('.v-imp-thumb:is([aria-checked="true"], .on) .v-thumb'), "box-shadow")).toBe("0 0 0 1.5px var(--sel)");
    expect(decl(rule(".v-imp-thumb .tick"), "display")).toBe("none");
    expect(decl(rule('.v-imp-thumb:is([aria-checked="true"], .on) .tick'), "display")).toBe("flex");
    expect(decl(rule(".v-imp-thumb .tick"), "background")).toBe("var(--sel)");
    expect(decl(rule(".v-imp-thumb--skel .k-skel"), "width")).toBe("120px");
  });

  it("the link field is the kit field look, the API error the .v-banner--err look with a Retry", () => {
    const link = rule(".v-imp-link");
    expect(px(decl(link, "height"))).toBe(32);
    expect(decl(link, "background")).toBe("var(--fill)");
    expect(decl(rule(".v-imp-link:focus-within"), "box-shadow")).toBe("var(--focus-ring)");
    const err = rule(".v-imp-err");
    expect(decl(err, "box-shadow")).toBe("inset 0 0 0 1.5px var(--danger)");
    expect(decl(err, "background")).toBe("var(--paper)");
    expect(decl(err, "color")).toBe("var(--danger)");
    expect(fixture).toMatch(/class="v-imp-err"[\s\S]*?<button type="button" class="v-sb"[^>]*>Retry<\/button>/);
  });

  it("chip text (New, Changed, Conflict, Unmapped, Code Connect, by name) is at least 4.5:1 on its fill, light, OS dark and .e-dark", () => {
    const chips = ["--new", "--changed", "--conflict", "--unmapped", "--cc", "--name"] as const;
    for (const [label, theme] of Object.entries({ light, dark, "e-dark": eDark, neutral: eNeutral })) {
      // The sheet is on the floating ground (--paper); a soft fill is composited over it.
      const ground = colour(theme, "--paper");
      for (const chip of chips) {
        const body = rule(`.v-imp-chip${chip}`);
        const fill = decl(body, "background")!.match(/^var\((--[\w-]+)\)$/)![1]!;
        const ink = decl(body, "color")!.match(/^var\((--[\w-]+)\)$/)![1]!;
        const bg = over(colour(theme, fill), ground);
        expect(contrast(colour(theme, ink), bg), `${chip} ${label}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    // Each state keeps its own signal: New is the selection blue, Changed note, Conflict danger, Unmapped warn.
    expect(decl(rule(".v-imp-chip--new"), "background")).toBe("var(--sel-soft)");
    expect(decl(rule(".v-imp-chip--changed"), "background")).toBe("var(--note-soft)");
    expect(decl(rule(".v-imp-chip--conflict"), "background")).toBe("var(--danger-soft)");
    expect(decl(rule(".v-imp-chip--unmapped"), "background")).toBe("var(--warn-soft)");
  });

  it("mapping report: components in --component, unmapped rows listed, the summary is a .v-score", () => {
    expect(decl(rule(".v-imp-comp"), "color")).toBe("var(--component)");
    expect(decl(rule(".v-imp-map-row--unmapped .v-imp-comp"), "color")).toBe("var(--muted)");
    expect(css).not.toMatch(/v-imp-map-row--unmapped[^{]*\{[^}]*display:\s*none/);
    expect(read("runs.css")).toMatch(/\.v-score \{/);
    // The fixture's report: 8 layers, 2 Code Connect, 4 by name, 2 unmapped, and the score.
    const report = fixture.slice(fixture.indexOf('class="v-imp-map"'), fixture.indexOf("<!-- /map -->"));
    expect(report.match(/class="v-imp-map-row[ "]/g)).toHaveLength(8);
    expect(report.match(/v-imp-chip--cc"/g)).toHaveLength(2);
    expect(report.match(/v-imp-chip--name"/g)).toHaveLength(4);
    expect(report.match(/v-imp-chip--unmapped"/g)).toHaveLength(2);
    expect(fixture).toMatch(/class="v-imp-sum"[\s\S]*?class="v-score/);
  });

  it("reference: frame shadow, 11 px mono caption, the image never recoloured; the Never line is muted", () => {
    const img = rule(".v-imp-ref img");
    expect(decl(img, "box-shadow")).toBe("var(--sh-2)");
    expect(img).not.toMatch(/filter|mix-blend|opacity/);
    const cap = rule(".v-imp-ref .cap");
    expect(decl(cap, "font")).toBe("var(--fw-regular) var(--fs-label) / var(--lh-label) var(--mono)");
    expect(light).toMatch(/--fs-label: 11px;/);
    expect(decl(rule(".v-imp-never"), "color")).toBe("var(--muted)");
    expect(fixture).toMatch(/inspa never writes back to Figma/);
    // One way in: no export, sync or write-to-Figma control anywhere in the fixture.
    expect(fixture).not.toMatch(/>\s*(Export|Sync|Push|Send) to Figma/i);
  });

  it("token proposals: tabular values, 24 px Accept / Skip .v-sb buttons, Accept all new, done rows collapse to a tick", () => {
    for (const sel of [".v-tokprop-row .v", ".v-imp-sum .n", ".v-imp-sec .c", ".v-tokprop-h .c", ".v-imp-ref .cap"]) {
      expect(decl(rule(sel), "font-variant-numeric"), sel).toBe("tabular-nums");
    }
    expect(decl(rule(".v-tokprop-row .v"), "font")).toMatch(/var\(--mono\)$/);
    expect(read("sheets.css")).toMatch(/\.v-sb \{[^}]*height: 24px;/);
    expect(decl(rule(".v-tokprop-row--done > :not(.done)"), "display")).toBe("none");
    expect(decl(rule(".v-tokprop-row--done .done"), "display")).toBe("flex");
    expect(fixture).toMatch(/class="v-tokprop-h"[\s\S]*?class="v-sb"[^>]*>Accept all new</);
    // The fixture's proposals: 6 rows, 2 new, 3 changed, 1 conflict, each with Accept and Skip.
    const props = fixture.slice(fixture.indexOf('id="props"'), fixture.indexOf("<!-- /props -->"));
    expect(props.match(/class="v-tokprop-row"/g)).toHaveLength(6);
    expect(props.match(/v-imp-chip--new"/g)).toHaveLength(2);
    expect(props.match(/v-imp-chip--changed"/g)).toHaveLength(3);
    expect(props.match(/v-imp-chip--conflict"/g)).toHaveLength(1);
    expect(props.match(/>Accept</g)).toHaveLength(6);
    expect(props.match(/>Skip</g)).toHaveLength(6);
    for (const kind of ["color", "type", "space", "radius"]) expect(props).toContain(`v-tokprop-sw--${kind}`);
  });

  it("motion: 40 ms stagger, a 4 px rise on --dur-2, the accept on opacity and transform in 120 ms, all inside no-preference", () => {
    expect(noPref).toMatch(/animation: v-imp-in var\(--dur-2\) var\(--ease-out\) calc\(var\(--i, 0\) \* var\(--stagger\)\) backwards;/);
    expect(noPref).toMatch(/\.v-tokprop-row--done \.done \{ animation: v-imp-done 120ms var\(--ease-out\) both; \}/);
    expect(light).toMatch(/--stagger: 40ms;/);
    expect(light).toMatch(/--dur-2: 140ms;/);
    const frames = [...css.matchAll(/@keyframes [\w-]+ \{([^}]*\})\s*\}/g)].map((m) => m[1]!);
    expect(frames).toHaveLength(2);
    for (const f of frames) expect([...f.matchAll(/([\w-]+):/g)].map((m) => m[1])).toEqual(expect.arrayContaining(["opacity", "transform"]));
    expect(css).toMatch(/@keyframes v-imp-in \{ from \{ opacity: 0; transform: translateY\(4px\); \} \}/);
    // Outside no-preference (and the keyframes, which nothing names there) nothing moves.
    expect(css.replace(noPref, "").replace(/@keyframes[^\n]*\n/g, "")).not.toMatch(/transition|animation/);
  });

  it("the loading state breathes: .k-skel thumbs and rows (canvas.css)", () => {
    expect(read("canvas.css")).toMatch(/\.k-skel \{ animation: k-breathe/);
    expect(fixture).toMatch(/class="v-imp-thumb v-imp-thumb--skel"[\s\S]*?class="v-thumb k-skel"/);
    expect(fixture).toMatch(/class="v-tokprop-row v-tokprop-row--skel"[\s\S]*?class="k-skel"/);
  });
});
