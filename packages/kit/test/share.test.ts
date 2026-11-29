// Share and roles (#676): @inspa/kit/surfaces.css draws the whole Share popover E07 draws (SH-16) on .v-pop--share:
// the invite field, people with their roles, the role picker (PP-10), the three links (FR-17's kind rows), session
// rules (PP-8), the Cloud tag and the three Cloud states, Export; and the role chip (.v-role) the presence hover
// (SH-14, shell.css's .v-avcard) and thread replies use. Sizes from E07 and project/editor2.css (28 px rows, 22 px
// avatars), the inspa tokens only, text at 4.5:1 in Neutral light, the OS dark block and .e-dark, and motion on the
// motion tokens, none under reduced motion. Parses the stylesheets: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { block, colour, contrast, dark, decl, eDark, eNeutral, kit, light, over, read, ruleOf, tokenProblems, tokens } from "./css";

const css = read("surfaces.css");
const raw = readFileSync(join(kit, "surfaces.css"), "utf8");
const rule = ruleOf(css);
const THEMES = { light, "Neutral light": eNeutral, dark, ".e-dark": eDark };
const fixture = readFileSync(join(kit, "test/fixtures/share.html"), "utf8");

describe("@inspa/kit share and roles (#676)", () => {
  it("extends the one share popover: 340 px, no second popover", () => {
    expect(decl(rule(".v-pop--share"), "width")).toBe("340px");
    expect(css.match(/\.v-pop--[\w-]+/g)?.filter((s) => /share/.test(s) && s !== ".v-pop--share") ?? []).toEqual([]);
  });

  it("rows are 28 px (people, links, session rules, export) and a person's avatar is 22 px", () => {
    expect(tokens).toMatch(/--row:\s*28px;/);
    // People and the session rules and export rows are .v-li (menu.css), whose height is --row.
    const menu = ruleOf(read("menu.css"));
    expect(decl(menu(".v-li"), "height")).toBe("var(--row)");
    const av = rule(".v-person .v-av");
    expect(decl(av, "width")).toBe("22px");
    expect(decl(av, "height")).toBe("22px");
    // A link kind with no description is a 28 px row.
    expect(decl(rule(".v-link-kind:not(:has(> .d))"), "height")).toBe("var(--row)");
    // The invite field is the 30 px control.
    expect(decl(rule(".v-invite .v-f"), "height")).toBe("var(--control)");
    expect(tokens).toMatch(/--control:\s*30px;/);
  });

  it("invite: focused, invalid-email and sending states", () => {
    const bad = rule(".v-invite:is([data-invalid], .v-invite--invalid) .v-f");
    expect(decl(bad, "box-shadow")).toBe("inset 0 0 0 1px var(--danger)");
    expect(decl(rule(".v-invite:is([data-invalid], .v-invite--invalid) .v-f:focus-within"), "box-shadow")).toBe(
      "inset 0 0 0 1px var(--danger), var(--focus-ring)",
    );
    expect(decl(rule(".v-invite:not(:is([data-invalid], .v-invite--invalid)) .v-invite-msg"), "display")).toBe("none");
    expect(decl(rule(".v-invite-msg"), "color")).toBe("var(--danger)");
    expect(decl(rule('.v-invite:is([data-sending], [aria-busy="true"]) .v-f'), "color")).toBe("var(--muted)");
    expect(decl(rule('.v-invite:is([data-sending], [aria-busy="true"]) .v-f > button.u'), "pointer-events")).toBe("none");
    // Focus is the field's own (inspector.css): paper and the kit ring.
    const insp = read("inspector.css");
    expect(insp).toMatch(/\.v-f:has\(> :focus-visible\)\s*\{[^}]*box-shadow:\s*var\(--focus-ring\)/);
  });

  it("people: the role is a button on the right that opens the picker; the host's row is Host, not a button", () => {
    const r = rule(".v-person > button.r");
    expect(decl(r, "color")).toBe("var(--ink-2)");
    expect(decl(rule('.v-person > button.r:hover,\n.v-person > button.r[aria-expanded="true"]'.replace(/\s+/g, " ")), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-pop--share .v-person--host > .r"), "color")).toBe("var(--muted)");
    expect(fixture).toMatch(/v-person--host[^]*?<span class="r">Host<\/span>/);
    expect(fixture).toMatch(/<button class="r" type="button" aria-haspopup="menu"/);
  });

  it("role picker: the four roles with their seat copy and one line each from PP-10, Remove under a separator, no Host", () => {
    expect(decl(rule(".v-menu--roles"), "width")).toBe("280px");
    expect(decl(rule(".v-menu--roles .v-li--danger"), "color")).toBe("var(--danger)");
    const roles = [
      ["Editor", "$16 seat", "edits and prompts, sandboxed on the host"],
      ["Contributor", "$5 seat", "prompts, the host approves each run"],
      ["Reviewer", "free", "comments and @agent proposals"],
      ["Viewer", "free", "sees and follows"],
    ];
    const menu = fixture.match(/<div class="v-menu v-menu--roles"[^]*?<\/div>\s*<\/div>/)![0];
    const rows = [...menu.matchAll(/<span class="n">([^<]+)<\/span><span class="r">([^<]+)<\/span><span class="d">([^<]+)<\/span>/g)].map((m) => [
      m[1],
      m[2],
      m[3],
    ]);
    expect(rows).toEqual(roles);
    expect(menu).toMatch(/<div class="v-sep" role="separator"><\/div>\s*<button class="v-li v-li--danger"[^>]*>Remove<\/button>/);
    expect(menu).not.toMatch(/Host/);
    // The header documents the same copy, so the editor reads one source.
    for (const [n, seat, d] of roles) expect(raw).toMatch(new RegExp(`${n}\\s+${seat!.replace("$", "\\$")}\\s+${d}`));
  });

  it("session rules: the kit Switch for Approve each guest run, on by default; the sandbox is a fixed line, never a switch", () => {
    expect(fixture).toMatch(/Approve each guest run<\/span><button class="v-tg" type="button" role="switch" aria-checked="true"/);
    expect(fixture).toMatch(/<p class="v-rules-note">Guest runs always run in a sandbox: edit tools only<\/p>/);
    expect(fixture.match(/role="switch"/g)?.length).toBe(fixture.match(/Approve each guest run<\/span><button class="v-tg"/g)?.length);
    expect(decl(rule(".v-rules-note"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-rules .v-f--toggle"), "height")).toBe("var(--row)");
  });

  it("Cloud: the tag on Cloud rows and three states the editor sets with data-cloud", () => {
    const tag = rule(".v-cloud");
    expect(decl(tag, "background")).toBe("var(--fill)");
    expect(decl(tag, "color")).toBe("var(--ink-2)");
    expect(decl(rule('.v-pop--share:not([data-cloud="free"]) .v-free'), "display")).toBe("none");
    expect(decl(rule('.v-pop--share:not([data-cloud="none"]) .v-upsell'), "display")).toBe("none");
    expect(decl(rule('.v-pop--share[data-cloud="none"] .v-link-kind--cloud .n'), "color")).toBe("var(--muted)");
    expect(decl(rule('.v-pop--share[data-cloud="none"] .v-link-kind--cloud'), "pointer-events")).toBe("none");
    // Inviting is Cloud: with no Cloud the invite is disabled and tagged, and only the host is listed.
    const none = fixture.match(/<div class="v-pop v-pop--share"[^>]*data-cloud="none"[^]*?Session rules/)![0];
    expect(none).toMatch(/<input type="email"[^>]*disabled><span class="u"><span class="v-cloud">Cloud<\/span>/);
    expect(none).not.toContain("data-role-btn");
    for (const state of ["none", "free", "paid"]) expect(fixture).toContain(`data-cloud="${state}"`);
    expect(fixture).toMatch(/Private link<\/span><span class="c"><span class="v-free">2 of 3 free<\/span><span class="v-cloud">Cloud<\/span>/);
    expect(fixture).toMatch(/Snapshot link<\/span><span class="c">GitHub Pages · free/);
    expect(fixture).toMatch(/>Export<span class="r">/);
  });

  it("role chip: a small muted sans label, used in the presence hover and thread replies", () => {
    const r = rule(".v-role");
    expect(decl(r, "height")).toBe("16px");
    expect(decl(r, "background")).toBe("var(--fill)");
    expect(decl(r, "color")).toBe("var(--ink-2)");
    expect(decl(r, "font")).toBe("var(--fw-medium) var(--fs-label) / 1 var(--sans)");
    expect(fixture).toMatch(/<div class="v-avcard"[^>]*><b>Maya Chen<\/b><span class="m"><span class="v-role">Editor<\/span> on Invoices<\/span><\/div>/);
    // Idle and following you are already on main (shell.css).
    const shell = ruleOf(read("shell.css"));
    expect(decl(shell(".v-av--idle"), "opacity")).toBe("0.6");
    expect(decl(shell(".v-av--follow"), "box-shadow")).toMatch(/var\(--live\)/);
  });

  it("uses only the inspa tokens: no literal colour in the stylesheet", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/rgba?\(/);
    expect(tokenProblems(css, ["--transform-origin", "--v-person", "--v-on-person"])).toEqual([]);
  });

  it("text reads at 4.5:1 in Neutral light, the OS dark block and .e-dark, at rest, on hover and press", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const c = (t: string) => colour(theme, t);
      const float = c("--float");
      const ratios: Record<string, number> = {
        title: contrast(c("--ink"), float),
        name: contrast(c("--ink"), float),
        role: contrast(c("--ink-2"), float),
        roleHover: contrast(c("--ink-2"), c("--fill-hover")),
        rolePress: contrast(c("--ink-2"), c("--fill-on")),
        host: contrast(c("--muted"), float),
        invite: contrast(c("--ink"), c("--fill")),
        invitePlaceholder: contrast(c("--muted"), c("--fill")),
        inviteButton: contrast(c("--on-ink"), c("--ink")),
        inviteButtonHover: contrast(c("--on-ink"), c("--ink-2")),
        inviteButtonPress: contrast(c("--on-ink"), c("--muted")),
        inviteInvalid: contrast(c("--ink"), c("--paper")),
        inviteMsg: contrast(c("--danger"), float),
        sending: contrast(c("--muted"), c("--fill")),
        sendingLabel: contrast(c("--ink-2"), c("--fill")),
        cost: contrast(c("--ink-2"), float),
        costOn: contrast(c("--ink-2"), over(c("--sel-soft"), float)),
        cloudTag: contrast(c("--ink-2"), c("--fill")),
        cloudTagOn: contrast(c("--ink-2"), c("--paper")),
        cloudRowNone: contrast(c("--muted"), float),
        upsell: contrast(c("--ink-2"), float),
        rulesNote: contrast(c("--muted"), float),
        rulesLabel: contrast(c("--ink"), c("--fill")),
        pickerName: contrast(c("--ink"), float),
        pickerSeat: contrast(c("--ink-2"), float),
        pickerLine: contrast(c("--ink-2"), c("--fill-hover")),
        pickerLinePress: contrast(c("--ink-2"), c("--fill-on")),
        pickerLineOn: contrast(c("--ink-2"), c("--fill")),
        remove: contrast(c("--danger"), float),
        removeHover: contrast(c("--danger"), c("--fill-hover")),
        roleChip: contrast(c("--ink-2"), c("--fill")),
        roleChipInCard: contrast(c("--ink-2"), c("--fill")),
      };
      for (const [what, ratio] of Object.entries(ratios)) expect(ratio, `${name} ${what}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("motion: the popover and the role picker scale .97 to 1 and fade on --dur-1, out on the exit curve; nothing under reduced motion", () => {
    const pose = rule(".v-pop:is([data-starting-style], [data-ending-style])");
    expect(decl(pose, "transform")).toBe("scale(0.97)");
    expect(decl(pose, "opacity")).toBe("0");
    const menu = read("menu.css");
    expect(decl(ruleOf(menu)(".v-menu:is([data-starting-style], [data-ending-style])"), "transform")).toBe("scale(0.97)");
    expect(tokens).toMatch(/--dur-1:\s*80ms;/);
    const both = (d: string, e: string) => `transform var(${d}) var(${e}), opacity var(${d}) var(${e})`;
    const inner = ruleOf(block(css, "@media (prefers-reduced-motion: no-preference) {"));
    expect(decl(inner(".v-pop"), "transition")).toBe(both("--dur-1", "--ease-out"));
    expect(decl(inner(".v-pop[data-ending-style]"), "transition")).toBe(both("--dur-1", "--ease-exit"));
    const menuInner = ruleOf(block(menu, "@media (prefers-reduced-motion: no-preference) {"));
    expect(decl(menuInner(".v-menu"), "transition")).toBe(both("--dur-1", "--ease-out"));
    // Nothing new moves outside the reduced-motion guard: no transition or animation at the top level.
    expect(css.replace(block(css, "@media (prefers-reduced-motion: no-preference) {"), "")).not.toMatch(/transition|animation/);
    // And the reduced-motion block zeroes the durations the guard would read.
    const reduce = block(tokens, "@media (prefers-reduced-motion: reduce) {");
    expect(reduce).toMatch(/--dur-1:\s*0ms;/);
  });

  it("documents the roles in the composer and the disabled treatment for controls a role can't use, with no new class", () => {
    const comp = readFileSync(join(kit, "composer.css"), "utf8");
    expect(comp).toMatch(/Contributor \("Prompt,\s*\*?\s*comment and @agent; no edit tools"\)/);
    expect(comp).toMatch(/Viewer:\s*\*?\s*no composer/);
    expect(raw).toMatch(/aria-disabled="true"/);
    expect(raw).toMatch(/"Reviewers can\s*\*?\s*comment and vote"/);
    expect(css).not.toMatch(/\.v-(contrib|reviewer|viewer)/);
  });
});
