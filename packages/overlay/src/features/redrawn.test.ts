// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import type { OverlayContext } from "../context.js";
import { SERVER_UPDATE_EVENT } from "../runtime-source/versions.js";
import { installRedrawn, NOTHING_NEW_MS } from "./redrawn.js";

afterEach(() => vi.useRealTimers());

it("says that the page shows the new code once it is drawn, not when the update comes", async () => {
  vi.useFakeTimers();
  document.body.innerHTML = "<h1>Old</h1>";
  const heading = document.querySelector("h1")!;
  const post = vi.fn();
  const { dispose } = installRedrawn({ win: window, doc: document, post } as unknown as OverlayContext);
  const update = () => window.dispatchEvent(new Event(SERVER_UPDATE_EVENT));

  heading.textContent = "Typed over";
  await vi.advanceTimersByTimeAsync(NOTHING_NEW_MS);
  expect(post).not.toHaveBeenCalled(); // no update
  update();
  heading.setAttribute("data-inspa-src", "app/page.tsx:1:1");
  await vi.advanceTimersByTimeAsync(100);
  expect(post).not.toHaveBeenCalled(); // the overlay's own mark
  heading.textContent = "New";
  await vi.advanceTimersByTimeAsync(20);
  expect(post.mock.calls).toEqual([[{ type: "inspa:redrawn", version: 1 }]]);

  update();
  await vi.advanceTimersByTimeAsync(NOTHING_NEW_MS);
  expect(post).toHaveBeenCalledTimes(2); // nothing on the page changed
  dispose!();
  update();
  await vi.advanceTimersByTimeAsync(NOTHING_NEW_MS);
  expect(post).toHaveBeenCalledTimes(2);
});
