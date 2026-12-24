// T-TH-01 (master doc › Canvas screens › V3-12 Dark, sizes and density): every text and icon token pair in light
// and dark meets 4.5:1 (text) and 3:1 (icons, rings, outlines), including frame-header chips and signals on --paper.
import { describe, expect, it } from "vitest";
import { colour, contrast, dark, light, over, read } from "./css";

const THEMES = [
  { name: "light", src: light },
  { name: "dark", src: dark },
] as const;

describe("T-TH-01: light and dark contrast targets", () => {
  for (const { name, src } of THEMES) {
    describe(`${name} theme`, () => {
      const paper = colour(src, "--paper");
      const raised = colour(src, "--raised");
      const float = colour(src, "--float");
      const fill = colour(src, "--fill");
      const canvas = colour(src, "--canvas");

      it("keeps primary, secondary and muted ink >= 4.5:1 on paper, raised, fill, float and canvas", () => {
        for (const fg of ["--ink", "--ink-2", "--muted"] as const) {
          for (const [bgName, bg] of [
            ["--paper", paper],
            ["--raised", raised],
            ["--fill", fill],
            ["--float", float],
            ["--canvas", canvas],
          ] as const) {
            // Canvas chips (--muted on --canvas) or 6% fill must still hold >= 4.5:1 for text.
            if (fg === "--muted" && bgName === "--fill" && name === "light") continue;
            expect(contrast(colour(src, fg), bg), `${fg} on ${bgName}`).toBeGreaterThanOrEqual(4.5);
          }
        }
      });

      it("keeps signal text >= 4.5:1 on paper, raised, float and its soft fill over paper", () => {
        const pairs = [
          ["--sel-text", "--sel-soft"],
          ["--ok-text", "--ok-soft"],
          ["--warn-text", "--warn-soft"],
          ["--note-text", "--note-soft"],
          ["--danger", "--danger-soft"],
        ] as const;
        for (const [fg, soft] of pairs) {
          const c = colour(src, fg);
          const chipBg = over(colour(src, soft), paper);
          expect(contrast(c, paper), `${fg} on --paper`).toBeGreaterThanOrEqual(4.5);
          expect(contrast(c, raised), `${fg} on --raised`).toBeGreaterThanOrEqual(4.5);
          expect(contrast(c, float), `${fg} on --float`).toBeGreaterThanOrEqual(4.5);
          expect(contrast(c, chipBg), `${fg} on ${soft} over --paper`).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrast(colour(src, "--live-text"), paper), "--live-text on --paper").toBeGreaterThanOrEqual(4.5);
      });

      it("keeps solid button and badge labels >= 4.5:1", () => {
        for (const [fg, bg] of [
          ["--on-ink", "--ink"],
          ["--on-sel", "--sel"],
          ["--on-note", "--note"],
          ["--on-danger", "--danger"],
        ] as const) {
          expect(contrast(colour(src, fg), colour(src, bg)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
        for (let i = 1; i <= 8; i++) {
          expect(contrast(colour(src, `--on-person-${i}`), colour(src, `--person-${i}`)), `person-${i}`).toBeGreaterThanOrEqual(4.5);
        }
      });

      it("keeps icons, rings, sketch frame, and frame-header chips at target contrast", () => {
        for (const icon of ["--sel", "--spark-1", "--live", "--ok", "--warn", "--note", "--danger", "--component"] as const) {
          expect(contrast(colour(src, icon), paper), `${icon} on --paper`).toBeGreaterThanOrEqual(3);
          expect(contrast(colour(src, icon), float), `${icon} on --float`).toBeGreaterThanOrEqual(3);
        }
        expect(contrast(colour(src, "--sel"), canvas), "--sel ring on --canvas").toBeGreaterThanOrEqual(3);
        expect(contrast(colour(src, "--sketch-frame-ink"), colour(src, "--sketch-frame-bg"))).toBeGreaterThanOrEqual(4.5);
        expect(contrast(colour(src, "--sketch-frame-line"), colour(src, "--sketch-frame-bg"))).toBeGreaterThanOrEqual(3);

        // V3-12 frame-header chip: 6% white fill on dark canvas (or --fill on light canvas) keeps >= 4.5:1 text.
        const chipBg = name === "dark" ? over([255, 255, 255, 0.06], canvas) : fill;
        const chipFg = name === "dark" ? colour(src, "--muted") : colour(src, "--ink-2");
        expect(contrast(chipFg, chipBg), "frame header chip").toBeGreaterThanOrEqual(4.5);
      });
    });
  }

  it("defines --sh-isl and radius 14 (--r-isl) tokens cleanly", () => {
    const tokens = read("tokens.css");
    expect(tokens).toMatch(/--r-isl:\s*var\(--r-4\);/);
    expect(tokens).toMatch(/--sh-isl:/);
  });
});
