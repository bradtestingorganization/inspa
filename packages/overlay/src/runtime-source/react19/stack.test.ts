import { describe, expect, it } from "vitest";
import { viteRecordings } from "../test/recordings.mjs";
import { frameOfStack } from "./stack.js";

const V8 = (...frames: string[]) => ["Error: react-stack-top-frame", ...frames.map((f) => `    at ${f}`)].join("\n");
const RT = "http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=8367a873";
const DOM = "http://localhost:5173/node_modules/.vite/deps/react-dom_client.js?v=8367a873";

describe("frameOfStack", () => {
  it("finds the JSX frame in every stack the spike recorded on Vite", () => {
    const recordings = viteRecordings().filter((r) => Object.values(r.stacks).some(Boolean));
    expect(recordings.length).toBeGreaterThanOrEqual(4);
    for (const recording of recordings) {
      const marks = Object.keys(recording.expected);
      expect(marks).toHaveLength(20);
      for (const mark of marks) {
        const frame = frameOfStack(recording.stacks[mark]);
        expect([recording.name, mark, typeof frame]).toEqual([recording.name, mark, "object"]);
        expect(Object.keys(recording.scripts)).toContain((frame as { url: string }).url);
      }
    }
  });

  it("skips React's frame and the wrapper's, whatever they are called by", () => {
    const want = { url: "http://localhost:5173/src/App.tsx", line: 38, column: 26 };
    const app = `App (${want.url}:38:26)`;
    const tail = `Object.react_stack_bottom_frame (${DOM}:20257:20)`;
    expect(frameOfStack(V8(`exports.jsxDEV (${RT}:244:31)`, app, tail))).toEqual(want);
    expect(frameOfStack(V8(`exports.jsxDEV (${RT}:244:31)`, `__inspaJsxDEV (http://localhost:5173/__inspa/early.js:22:36)`, app, tail))).toEqual(want);
    expect(
      frameOfStack(V8(`exports.jsxDEV (${RT}:244:31)`, `Object.__inspaJsxDEV [as jsxDEV] (http://localhost:5173/__inspa/early.js:22:36)`, app, tail)),
    ).toEqual(want);
    expect(frameOfStack(V8(`exports.jsxs (${RT}:300:12)`, app))).toEqual(want);
    expect(frameOfStack(V8(`exports.jsx (${RT}:290:12)`, app))).toEqual(want);
    expect(frameOfStack(V8(`exports.createElement (http://localhost:5173/node_modules/.vite/deps/react.js?v=1:900:14)`, app))).toEqual(want);
    // Two frames inside React's own module (an unminified build that does not inline).
    expect(frameOfStack(V8(`jsxDEVImpl (${RT}:200:10)`, app))).toBeNull();
    expect(frameOfStack(V8(`exports.jsxDEV (${RT}:244:31)`, `jsxDEV (${RT}:10:3)`, app))).toEqual(want);
  });

  it("reads an anonymous frame, a URL with a query and a URL with parentheses", () => {
    expect(frameOfStack(V8(`exports.jsxDEV (${RT}:244:31)`, `http://127.0.0.1:5333/src/Marked.jsx?t=1731600000000:83:31`, `Array.map (<anonymous>)`))).toEqual({
      url: "http://127.0.0.1:5333/src/Marked.jsx?t=1731600000000",
      line: 83,
      column: 31,
    });
    expect(
      frameOfStack(
        V8(
          `exports.jsxDEV (webpack-internal:///(app-pages-browser)/./node_modules/next/dist/compiled/react/cjs/react-jsx-dev-runtime.development.js:323:31)`,
          `Marked (webpack-internal:///(app-pages-browser)/./src/Marked.jsx:38:26)`,
        ),
      ),
    ).toEqual({ url: "webpack-internal:///(app-pages-browser)/./src/Marked.jsx", line: 38, column: 26 });
  });

  it("does not skip a function of the app that is called like one of React's", () => {
    // `jsx()` here is the app's own helper in src/html.tsx: it wrote the JSX, so it is the frame.
    expect(
      frameOfStack(V8(`exports.jsxDEV (${RT}:244:31)`, `jsx (http://localhost:5173/src/html.tsx:4:10)`, `App (http://localhost:5173/src/App.tsx:9:3)`)),
    ).toEqual({
      url: "http://localhost:5173/src/html.tsx",
      line: 4,
      column: 10,
    });
  });

  it("reads Firefox and Safari lines (name@url:line:column), and leaves every frame in that notation to prove (#1713)", () => {
    const firefox = [
      `exports.jsxDEV@${RT}:244:31`,
      `__inspaJsxDEV@http://localhost:5173/__inspa/early.js:22:36`,
      `App@http://localhost:5173/src/App.tsx?t=17316:38:26`,
      `react_stack_bottom_frame@${DOM}:20257:20`,
      "",
    ].join("\n");
    expect(frameOfStack(firefox)).toEqual({ url: "http://localhost:5173/src/App.tsx?t=17316", line: 38, column: 26, unproven: true });
    // An arrow function inside `.map()` in Firefox, and a path with an `@` in it.
    expect(frameOfStack([`jsxDEV@${RT}:244:31`, `App/<@http://localhost:5173/@fs/Users/dev/@acme/ui/List.tsx:12:9`].join("\n"))).toEqual({
      url: "http://localhost:5173/@fs/Users/dev/@acme/ui/List.tsx",
      line: 12,
      column: 9,
      unproven: true,
    });
    // Safari: an anonymous function has no name and no `@`. With React's frame NAMED (JavaScriptCore has not printed
    // that name since 2019, but a build that did would still drop tail calls' frames): unproven all the same.
    const safari = [`jsxDEV@${RT}:244:40`, `http://localhost:5173/src/App.tsx:83:31`, `map@[native code]`, `App@http://localhost:5173/src/App.tsx:82:52`].join(
      "\n",
    );
    expect(frameOfStack(safari)).toEqual({ url: "http://localhost:5173/src/App.tsx", line: 83, column: 31, unproven: true });
    expect(frameOfStack([`jsxDEV@${RT}:244:40`, `@http://localhost:5173/src/App.tsx:83:31`].join("\n"))).toEqual({
      url: "http://localhost:5173/src/App.tsx",
      line: 83,
      column: 31,
      unproven: true,
    });
  });

  it("names React's placeholder stack and a Server Component's stack", () => {
    expect(frameOfStack(V8(`UnknownOwner (${RT}:210:12)`, `Object.react_stack_bottom_frame (${RT}:205:20)`, `${RT}:330:5`))).toBe("placeholder");
    expect(frameOfStack([`UnknownOwner@${RT}:210:12`, `react_stack_bottom_frame@${RT}:205:20`].join("\n"))).toBe("placeholder");
    expect(
      frameOfStack(
        V8(`fakeJSXCallSite (about://React/Server/file:///app/app/layout.jsx?0:1:1)`, `RootLayout (about://React/Server/file:///app/app/layout.jsx?1:12:5)`),
      ),
    ).toBe("server");
  });

  it("gives null, not a guess, for anything else", () => {
    for (const stack of [
      undefined,
      null,
      42,
      "",
      "Error: react-stack-top-frame",
      V8(`App (http://localhost:5173/src/App.tsx:38:26)`, `renderWithHooks (${DOM}:5927:24)`), // does not start in React
      V8(`exports.jsxDEV (${RT}:244:31)`), // nothing after React's frame
      V8(`exports.jsxDEV (${RT}:244:31)`, `Array.map (<anonymous>)`), // a frame with no position
      V8(`exports.jsxDEV (${RT}:244:31)`, `__inspaJsxDEV (http://localhost:5173/__inspa/early.js:22:36)`),
      "something else entirely\nline two",
    ]) {
      expect([stack, frameOfStack(stack)]).toEqual([stack, null]);
    }
  });
});
