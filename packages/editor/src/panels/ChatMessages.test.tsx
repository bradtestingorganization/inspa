import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Said } from "./ChatMessages.js";

it("draws the agent's `code` and **bold**, and leaves a lone mark and any HTML as text", () => {
  expect(renderToStaticMarkup(<Said text={"Set `--space-1` in **Card**. 2 * 3 ` <i>"} />)).toBe("Set <code>--space-1</code> in <b>Card</b>. 2 * 3 ` &lt;i&gt;");
});
