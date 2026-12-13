import { describe, expect, it } from "vitest";
import { motionFrom } from "./motion.js";

describe("motionFrom enter and exit (MO-3 #1754)", () => {
  it("keeps a daemon without MO-3 as it was", () => {
    const m = motionFrom({ transition: [], states: {}, source: "", system: "css", writable: true });
    expect(m.enter).toBeUndefined();
    expect(m.exit).toBeUndefined();
  });

  it("reads enter and exit, exit's supported flag and reasons", () => {
    const m = motionFrom({
      system: "css",
      writable: true,
      enter: { preset: "rise", from: { opacity: 0, transform: "translateY(8px)" }, duration: 220, easing: "ease-out", delay: 0, writable: true },
      exit: { preset: "none", from: {}, duration: 0, easing: "ease", delay: 0, writable: false, supported: false, reason: "removed by React" },
    });
    expect(m.enter).toEqual({
      preset: "rise",
      from: { opacity: 0, transform: "translateY(8px)" },
      duration: 220,
      easing: "ease-out",
      delay: 0,
      writable: true,
    });
    expect(m.exit).toMatchObject({ preset: "none", supported: false, writable: false, reason: "removed by React" });
  });

  it("an unknown preset reads as none", () => {
    expect(motionFrom({ enter: { preset: "bounce" } }).enter?.preset).toBe("none");
  });
});
