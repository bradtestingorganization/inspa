import { DESIGN_LIBRARIES } from "@inspa/core";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { LibraryLogo } from "./LibraryLogo.js";

it("has a logo of its own for every library that can be added", () => {
  const drawn = DESIGN_LIBRARIES.map((l) => renderToStaticMarkup(<LibraryLogo id={l.id} size={22} />));
  for (const svg of drawn) expect(svg).toMatch(/<(path|circle)/);
  expect(new Set(drawn).size).toBe(DESIGN_LIBRARIES.length);
});
