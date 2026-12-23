import { createSessionStore } from "@inspa/editor";
import { afterEach, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import { designCommands } from "./designsHost.js";

afterEach(() => vi.unstubAllGlobals());

it("another design opens with nothing picked, not with the element picked in the last one", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } })),
  );
  localStorage.setItem("inspa:last-selection", JSON.stringify({ frameId: "home", src: "src/Home.tsx:4:7", nth: 0 }));
  await designCommands({} as InspaApi, createSessionStore()).open("second");
  expect(localStorage.getItem("inspa:last-selection")).toBeNull();
});
