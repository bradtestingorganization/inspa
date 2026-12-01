import { describe, expect, it } from "vitest";
import { configCommand } from "./setup.js";

describe("setup.config frameUpdates (#851)", () => {
  const base = { appUrl: "http://127.0.0.1:5174", edit: true };

  it("keeps how the frame shows an edit of a deployed preview", () => {
    const redeploy = { via: "redeploy", preview: "https://preview.example.dev", message: "Edits are saved to this folder." };
    expect(configCommand.response.parse({ ...base, frameUpdates: redeploy })).toEqual({ ...base, frameUpdates: redeploy });
    const local = { ...redeploy, via: "local", command: "npm run dev" };
    expect(configCommand.response.parse({ ...base, frameUpdates: local })).toEqual({ ...base, frameUpdates: local });
    const running = { ...local, local: { url: "http://127.0.0.1:5180" } };
    expect(configCommand.response.parse({ ...base, frameUpdates: running })).toEqual({ ...base, frameUpdates: running });
  });

  it("is left out for a dev server, and refuses an unknown way", () => {
    expect(configCommand.response.parse(base)).toEqual(base);
    expect(() => configCommand.response.parse({ ...base, frameUpdates: { via: "push", preview: "x", message: "x" } })).toThrow();
    expect(() => configCommand.response.parse({ ...base, frameUpdates: { via: "local", preview: "x", message: "x" } })).toThrow();
  });
});
