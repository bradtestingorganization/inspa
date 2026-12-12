import { describe, expect, it } from "vitest";
import { findCommand } from "./index.js";

/** The answers below are shaped as cli `prototypes.ts` (`createBlankDraftApi`) and core `writeBlankDraft` build them. */
const cmd = (method: "GET" | "POST" | "PUT", path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

const placement = { id: "a", component: "Button", importPath: "src/components/Button.tsx", x: 0, y: 0, width: 120, height: 40, props: { children: "Save" } };

describe("blank draft commands", () => {
  it("are found by method and path", () => {
    expect(findCommand("POST", "/api/drafts/blank")?.name).toBe("edit.newBlankDraft");
    expect(findCommand("GET", "/api/drafts/welcome/arrangement")?.name).toBe("edit.blankArrangement");
    expect(findCommand("PUT", "/api/drafts/welcome/arrangement")?.name).toBe("edit.arrangeBlankDraft");
    expect(findCommand("GET", "/api/drafts/file")?.name).toBe("edit.draftFileDepth");
    expect(findCommand("POST", "/api/drafts/make-page")?.name).toBe("edit.makeDraftPage");
    expect(findCommand("GET", "/api/drafts")).toBeUndefined();
    expect(findCommand("POST", "/api/drafts/welcome/arrangement")).toBeUndefined();
  });

  it("check the file depth answer: repoLinked is a boolean", () => {
    const { response } = cmd("GET", "/api/drafts/file");
    expect(response.safeParse({ repoLinked: true }).success).toBe(true);
    expect(response.safeParse({ repoLinked: false }).success).toBe(true);
    expect(response.safeParse({ repoLinked: "yes" }).success).toBe(false);
    expect(response.safeParse({}).success).toBe(false);
  });

  it("check a new draft: an optional draft name, and the answer", () => {
    const { request, response } = cmd("POST", "/api/drafts/blank");
    expect(request.safeParse({}).success).toBe(true);
    expect(request.safeParse({ name: "welcome" }).success).toBe(true);
    expect(request.safeParse({ name: "Not A Name" }).success).toBe(false);
    const answer = {
      ok: true,
      name: "blank-2",
      href: "/__inspa/proto/blank-2",
      file: "inspa/drafts/blank-2/A.tsx",
      files: ["inspa/drafts/blank-2/A.tsx"],
      step: 2,
    };
    expect(response.safeParse(answer).success).toBe(true);
    expect(response.safeParse({ ...answer, file: "src/A.tsx" }).success).toBe(false);
  });

  it("check an arrangement: core placements or the editor's items, at most 200, finite numbers", () => {
    const { request } = cmd("PUT", "/api/drafts/welcome/arrangement");
    expect(request.safeParse({ placements: [placement] }).success).toBe(true);
    const item = { component: "Button", import: "src/components/Button.tsx", props: {}, x: 0, y: 0, w: 120, h: 40 };
    expect(request.safeParse({ draft: "welcome", items: [item] }).success).toBe(true);
    expect(request.safeParse({ placements: Array.from({ length: 201 }, () => placement) }).success).toBe(false);
    expect(request.safeParse({ placements: [{ ...placement, x: Number.NaN }] }).success).toBe(false);
    expect(request.safeParse({ placements: [{ ...placement, width: -1 }] }).success).toBe(false);
    expect(request.safeParse({ placements: [{ ...placement, props: { children: { nested: true } } }] }).success).toBe(false);
    expect(request.safeParse({}).success).toBe(false);
  });

  it("check the answers: the written layout, and the stored placements", () => {
    const put = cmd("PUT", "/api/drafts/welcome/arrangement").response;
    const layout = {
      root: { kind: "flex", direction: "column", gap: "--space-4", align: "start", justify: "start", children: [{ kind: "item", placement }] },
      offToken: [],
    };
    const answer = { ok: true, name: "welcome", file: "inspa/drafts/welcome/A.tsx", files: ["inspa/drafts/welcome/A.tsx"], layout, offToken: [], step: 3 };
    expect(put.safeParse(answer).success).toBe(true);
    expect(put.safeParse({ ...answer, layout: { ...layout, root: { kind: "stack" } } }).success).toBe(false);
    const got = cmd("GET", "/api/drafts/welcome/arrangement").response;
    expect(got.safeParse({ name: "welcome", placements: [placement] }).success).toBe(true);
    expect(got.safeParse({ name: "welcome", placements: [{ ...placement, id: undefined }] }).success).toBe(false);
  });

  it("check Make it real on a new screen (SR-6): a name or a route, an optional draft, and the page it made", () => {
    const { request, response } = cmd("POST", "/api/drafts/make-page");
    expect(request.safeParse({ name: "Pricing" }).success).toBe(true);
    expect(request.safeParse({ route: "/plans" }).success).toBe(true);
    expect(request.safeParse({ name: "Pricing", route: "/plans", draft: "pricing" }).success).toBe(true);
    expect(request.safeParse({ name: "Pricing", draft: "" }).success).toBe(true);
    expect(request.safeParse({}).success).toBe(false);
    expect(request.safeParse({ name: "  " }).success).toBe(false);
    expect(request.safeParse({ name: "Pricing", draft: "Not A Draft" }).success).toBe(false);
    const answer = {
      ok: true,
      route: "/pricing",
      file: "src/pages/Pricing.tsx",
      component: "Pricing",
      router: "react-router",
      routerFile: "src/App.tsx",
      files: ["src/pages/Pricing.tsx", "src/App.tsx"],
      message: "Made Pricing a page at /pricing",
      step: 4,
    };
    expect(response.safeParse(answer).success).toBe(true);
    const fileRouter = { ok: true, route: "/pricing", file: "src/pages/Pricing.tsx", component: "Pricing", router: "file-routes" };
    expect(response.safeParse({ ...fileRouter, files: ["src/pages/Pricing.tsx"], message: "Made Pricing a page at /pricing" }).success).toBe(true);
    expect(response.safeParse({ ...answer, router: "hand-rolled" }).success).toBe(false);
    expect(response.safeParse({ ...answer, file: "" }).success).toBe(false);
  });

  it("check Make it a page on a declared route (#1462): existing needs the route", () => {
    const { request } = cmd("POST", "/api/drafts/make-page");
    expect(request.safeParse({ name: "Settings", route: "/settings", existing: true }).success).toBe(true);
    expect(request.safeParse({ route: "/settings", existing: true }).success).toBe(true);
    expect(request.safeParse({ name: "Settings", existing: true }).success).toBe(false);
    expect(request.safeParse({ name: "Settings", route: "/settings", existing: "yes" }).success).toBe(false);
    expect(request.safeParse({ name: "Settings", existing: false }).success).toBe(true);
  });
});
