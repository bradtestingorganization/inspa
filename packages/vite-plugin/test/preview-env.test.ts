import { describe, expect, it } from "vitest";
import * as previewEnv from "../src/preview-env.js";
import { previewDecision, previewLogLine } from "../src/preview-env.js";

const on = (env: Record<string, string>, option?: boolean) => previewDecision({ ...env }, option).on;

describe("previewDecision: hosts no longer turn it on (https://inspa.app/docs/no-project-hosting.html)", () => {
  // Inspa does not host whole apps: a host's preview build is a plain production build unless preview mode is asked for.
  const hosts: [string, Record<string, string>][] = [
    ["Vercel preview", { VERCEL: "1", VERCEL_ENV: "preview" }],
    ["Netlify deploy preview", { NETLIFY: "true", CONTEXT: "deploy-preview" }],
    ["Netlify branch deploy", { NETLIFY: "true", CONTEXT: "branch-deploy" }],
    ["Render pull request preview", { RENDER: "true", IS_PULL_REQUEST: "true" }],
    ["Cloudflare Pages branch", { CF_PAGES: "1", CF_PAGES_BRANCH: "feature-x" }],
    ["GitHub Actions", { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request" }],
    ["nothing", {}],
  ];
  for (const [name, env] of hosts) {
    it(`${name}: off`, () => expect(previewDecision({ ...env })).toEqual({ on: false, reason: "", source: "none" }));
  }

  it("has no host table any more", () => {
    expect("PREVIEW_HOSTS" in previewEnv).toBe(false);
  });
});

describe("previewDecision: explicit settings", () => {
  it("INSPA_PREVIEW=1 / true / yes / on turns it on", () => {
    for (const v of ["1", "true", "yes", "on", "TRUE"]) expect(on({ INSPA_PREVIEW: v })).toBe(true);
  });

  it("INSPA_PREVIEW=0 / false / no / off, or an unrecognised value, leaves it off", () => {
    for (const v of ["0", "false", "no", "off", "maybe", ""]) expect(on({ INSPA_PREVIEW: v })).toBe(false);
  });

  it("reads the pre-rename variable name", () => {
    expect(on({ INPLACE_PREVIEW: "1" })).toBe(true); // respa-rename: keep
    expect(on({ INPLACE_PREVIEW: "0" })).toBe(false); // respa-rename: keep
  });

  it("the plugin option wins over the environment", () => {
    expect(on({ INSPA_PREVIEW: "1" }, false)).toBe(false);
    expect(on({ INSPA_PREVIEW: "0" }, true)).toBe(true);
    expect(on({}, true)).toBe(true);
  });
});

describe("previewLogLine", () => {
  it("says it is on and why, on one line, with what the build ships and to whom", () => {
    const line = previewLogLine(previewDecision({ INSPA_PREVIEW: "1" }));
    expect(line).toContain("[inspa] Preview mode on: INSPA_PREVIEW=1.");
    expect(line).not.toContain("\n");
    for (const part of ["project-relative source file path", "line and column", "component names", "overlay script", "anyone who can open it", "no source text"]) {
      expect(line).toContain(part);
    }
    expect(line).not.toContain("Cloud");
  });

  it("gives the way to turn it off that works for how it was turned on", () => {
    expect(previewLogLine(previewDecision({ INSPA_PREVIEW: "1" }))).toContain("set INSPA_PREVIEW=0 to turn it off");
    const byOption = previewLogLine(previewDecision({ INSPA_PREVIEW: "0" }, true));
    expect(byOption).toContain("set preview: false in the plugin options to turn it off");
    expect(byOption).not.toContain("INSPA_PREVIEW=0");
  });
});
