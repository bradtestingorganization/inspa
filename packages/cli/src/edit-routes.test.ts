import { describe, expect, it } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import { EDIT_ROUTES, createEditRoutes, type EditRouteFactory } from "./edit-routes.js";
import { createEditApi } from "./edit-api.js";
import { createTokenRenameApi } from "./token-rename-api.js";
import { createSetAttrApi } from "./set-attr-api.js";
import { createTailwindApi } from "./tailwind-api.js";
import { createNewTokenApi } from "./token-new-api.js";
import { createTextEditApi } from "./edit-routes/text-edit.js";
import { createUndoApi } from "./edit-routes/undo.js";
import { createDetachApi } from "./edit-routes/detach.js";
import { createIconsApi } from "./icons-api.js";
import { createStyleEditApi } from "./style-edit-api.js";
import { createIntentionalApi } from "./intentional-api.js";

describe("edit route registry (#552)", () => {
  it("lists every edit tool once, /api/edit first", () => {
    expect(EDIT_ROUTES[0]).toBe(createEditApi);
    expect(EDIT_ROUTES).toContain(createTokenRenameApi);
    expect(EDIT_ROUTES).toContain(createSetAttrApi);
    expect(EDIT_ROUTES).toContain(createTailwindApi);
    expect(EDIT_ROUTES).toContain(createNewTokenApi);
    expect(EDIT_ROUTES).toContain(createIconsApi);
    expect(new Set(EDIT_ROUTES).size).toBe(EDIT_ROUTES.length);
    // #957: the routes split out of edit-api.ts are registered here too.
    expect(EDIT_ROUTES).toContain(createTextEditApi);
    expect(EDIT_ROUTES).toContain(createUndoApi);
    expect(EDIT_ROUTES).toContain(createDetachApi);
    expect(EDIT_ROUTES).toContain(createStyleEditApi); // Direct write (#1373)
    expect(EDIT_ROUTES).toContain(createIntentionalApi); // #1376
    // No count pin: a pinned length made every PR that adds a route edit this line too, and two such PRs conflict
    // (it did, on this very line, while this change was open: main went from 21 to 23).
    expect(EDIT_ROUTES.length).toBeGreaterThanOrEqual(23);
  });

  it("tries factories in order and stops at the first that handles the path", () => {
    const calls: string[] = [];
    const make = (name: string, owns: string): EditRouteFactory => (opts) => {
      expect(opts.root).toBe("/proj");
      return (_req, _res, path) => {
        calls.push(name);
        return path === owns;
      };
    };
    const handle = createEditRoutes({ root: "/proj" } as never, [make("a", "/api/a"), make("b", "/api/b"), make("c", "/api/c")]);
    const req = {} as IncomingMessage;
    const res = {} as ServerResponse;
    expect(handle(req, res, "/api/b")).toBe(true);
    expect(calls).toEqual(["a", "b"]);
    calls.length = 0;
    expect(handle(req, res, "/api/none")).toBe(false);
    expect(calls).toEqual(["a", "b", "c"]);
  });
});
