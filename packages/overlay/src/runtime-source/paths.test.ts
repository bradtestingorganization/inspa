import { describe, expect, it } from "vitest";
import { outsideFile, relativeToRoot } from "./paths.js";

const ROOT = "/Users/dev/app";

describe("relativeToRoot on a dev server's URLs (#1422)", () => {
  it("reads the path a Vite dev server serves the project root at", () => {
    expect(relativeToRoot("http://localhost:5173/src/App.tsx", ROOT)).toBe("src/App.tsx");
    expect(relativeToRoot("http://127.0.0.1:5333/src/ui/Button.tsx?t=1731600000000", ROOT)).toBe("src/ui/Button.tsx");
    expect(relativeToRoot("https://app.test/src/My%20Page.tsx", ROOT)).toBe("src/My Page.tsx");
  });

  it("reads /@fs/ and absolute paths, inside the project only", () => {
    expect(relativeToRoot("http://localhost:5173/@fs/Users/dev/app/src/App.tsx", ROOT)).toBe("src/App.tsx");
    expect(relativeToRoot("http://localhost:5173/@fs/Users/dev/shared/Button.tsx", ROOT)).toBeNull();
    expect(relativeToRoot("http://localhost:5173/Users/dev/app/src/App.tsx", ROOT)).toBe("src/App.tsx");
    expect(relativeToRoot("http://localhost:5173/@fs/C:/work/app/src/App.tsx", "C:\\work\\app")).toBe("src/App.tsx");
    expect(relativeToRoot("http://localhost:5173/c:/work/app/src/App.tsx", "C:\\work\\app")).toBe("src/App.tsx");
  });

  it("gives no file for node_modules, a path that climbs out, or a URL that is not one", () => {
    expect(relativeToRoot("http://localhost:5173/node_modules/.vite/deps/some-ui.js?v=1", ROOT)).toBeNull();
    expect(relativeToRoot("http://localhost:5173/node_modules/some-ui/src/Button.jsx", ROOT)).toBeNull();
    expect(relativeToRoot("http://localhost:5173/", ROOT)).toBeNull();
    expect(relativeToRoot("http://localhost:5173/src/%E0%A4%A.tsx", ROOT)).toBeNull();
    expect(relativeToRoot("http://", ROOT)).toBeNull();
  });

  it("leaves the forms it already knew as they were", () => {
    expect(relativeToRoot("/Users/dev/app/src/App.tsx", ROOT)).toBe("src/App.tsx");
    expect(relativeToRoot("file:///Users/dev/app/src/App.tsx", ROOT)).toBe("src/App.tsx");
    expect(relativeToRoot("src/App.tsx", ROOT)).toBe("src/App.tsx");
    expect(relativeToRoot("/Users/dev/other/App.tsx", ROOT)).toBeNull();
  });
});

describe("relativeToRoot on Turbopack's names (#1530)", () => {
  it("reads [project]/ as the project root, and still refuses node_modules and climbing out", () => {
    expect(relativeToRoot("[project]/src/A.tsx", ROOT)).toBe("src/A.tsx");
    expect(relativeToRoot("[project]/components/ui/Badge.tsx", ROOT)).toBe("components/ui/Badge.tsx");
    expect(relativeToRoot("[project]/node_modules/next/dist/client/index.js", ROOT)).toBeNull();
    expect(relativeToRoot("[project]/../other/A.tsx", ROOT)).toBeNull();
  });
  it("in a design, whose Turbopack root is the project above it", () => {
    const design = `${ROOT}/.inspa/worktrees/designs/new-design`;
    expect(relativeToRoot("[project]/.inspa/worktrees/designs/new-design/ui/Tabs.tsx", design)).toBe("ui/Tabs.tsx");
    expect(
      relativeToRoot(`[project]/apps/web/.inspa/worktrees/designs/new-design/apps/web/ui/Tabs.tsx`, "/r/apps/web/.inspa/worktrees/designs/new-design/apps/web"),
    ).toBe("ui/Tabs.tsx");
    expect(relativeToRoot("[project]/node_modules/next/dist/client/index.js", design)).toBeNull();
  });
});

describe("outsideFile: a file that is not one of the project's own (#1611)", () => {
  const root = "/Users/dev/repo/apps/web";
  it("a sibling package of the workspace: its path from the project root", () => {
    expect(outsideFile("/Users/dev/repo/packages/ui/src/Button.tsx", root)).toEqual({ from: "outside", path: "../../packages/ui/src/Button.tsx" });
    expect(outsideFile("http://localhost:5173/@fs/Users/dev/repo/packages/ui/src/Button.tsx?t=1", root)).toEqual({
      from: "outside",
      path: "../../packages/ui/src/Button.tsx",
    });
    expect(relativeToRoot("/Users/dev/repo/packages/ui/src/Button.tsx", root)).toBeNull();
  });
  it("node_modules: the package's name, scoped or not, also through a symlinked store", () => {
    expect(outsideFile(`${root}/node_modules/date-kit/dist/Picker.js`, root)).toEqual({ from: "package", name: "date-kit" });
    expect(outsideFile("/Users/dev/repo/node_modules/.pnpm/@acme+ui@1.0.0/node_modules/@acme/ui/dist/index.js", root)).toEqual({
      from: "package",
      name: "@acme/ui",
    });
    expect(outsideFile("http://localhost:5173/node_modules/.vite/deps/some-ui.js?v=1", root)).toEqual({ from: "package", name: "some-ui" });
  });
  it("a file of the project is not outside", () => {
    expect(outsideFile(`${root}/src/App.tsx`, root)).toBeNull();
    expect(outsideFile("", root)).toBeNull();
  });
});
