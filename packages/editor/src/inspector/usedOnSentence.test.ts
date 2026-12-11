// V3-07 Used on's sentence (AU-6, #1255): what the current Applies to will change, in the designer's words.
import { describe, expect, it } from "vitest";
import { usedOnSentence } from "./usedOnSentence.js";

const base = {
  name: "StatusPill",
  screen: "Invoices",
  likeThis: 3,
  uses: 11,
  screens: 1,
};

describe("usedOnSentence", () => {
  it("says Like this changes the n like this one on this screen only", () => {
    expect(usedOnSentence({ ...base, choice: "like" })).toBe(
      "Like this changes the 3 StatusPills like this one on Invoices only.",
    );
    expect(usedOnSentence({ ...base, choice: "like", likeThis: 1 })).toBe(
      "Like this changes only this StatusPill on Invoices.",
    );
  });

  it("changes with Applies to", () => {
    expect(usedOnSentence({ ...base, choice: "one" })).toBe(
      "This one changes only this StatusPill on Invoices.",
    );
    expect(usedOnSentence({ ...base, choice: "component", screens: 2 })).toBe(
      "Everywhere changes all 11 StatusPills on 2 screens.",
    );
    expect(usedOnSentence({ ...base, choice: "component" })).toBe(
      "Everywhere changes all 11 StatusPills on Invoices.",
    );
  });

  it("leaves out a count it doesn't know, never guesses", () => {
    const { likeThis: _l, uses: _u, ...none } = base;
    expect(usedOnSentence({ ...none, choice: "like" })).toBe(
      "Like this changes the StatusPills like this one on Invoices only.",
    );
    expect(usedOnSentence({ ...none, choice: "component", screens: 3 })).toBe(
      "Everywhere changes every StatusPill on 3 screens.",
    );
    expect(usedOnSentence({ ...none, screen: null, choice: "one" })).toBe(
      "This one changes only this StatusPill.",
    );
  });

  it("pluralises names that end in s", () => {
    expect(
      usedOnSentence({
        ...base,
        name: "Progress",
        choice: "component",
        screens: 2,
      }),
    ).toBe("Everywhere changes all 11 Progresses on 2 screens.");
  });
});
