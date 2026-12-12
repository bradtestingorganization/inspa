/** #1611: a selection whose location is the usage of a component with no source in the project: what the agent is told. */
import { describe, expect, it } from "vitest";
import { describeScope } from "@inspa/agents";
import { scopeContext } from "./index.js";

describe("the agent's context for a usage (#1611)", () => {
  it("a component of a sibling package: this use only, and where the component is", () => {
    const scope = scopeContext({
      src: "src/App.tsx:8:7",
      component: "Button",
      usageOf: { component: "Button", from: "outside", definedIn: "../../packages/ui/src/Button.tsx" },
    });
    expect(scope).toEqual({
      kind: "instance",
      component: "Button",
      instance: "src/App.tsx:8:7",
      outside: { from: "outside", where: "../../packages/ui/src/Button.tsx" },
    });
    const text = describeScope(scope).join("\n");
    expect(text).toContain("a USE of the component <Button>, at src/App.tsx:8:7");
    expect(text).toContain("defined outside this project (../../packages/ui/src/Button.tsx)");
    expect(text).toContain("Change only this use");
    expect(text).toContain("Do not edit any file outside this project");
    expect(text).toContain("do not edit an element around the use");
  });

  it("an installed package, and an element nothing records the source of", () => {
    expect(
      describeScope(scopeContext({ src: "src/App.tsx:9:7", usageOf: { component: "Picker", from: "package", package: "date-kit" } })).join("\n"),
    ).toContain("comes from an installed package (date-kit)");
    expect(describeScope(scopeContext({ src: "src/main.tsx:4:5", usageOf: { component: "App", from: "unknown" } })).join("\n")).toContain(
      "is not written as JSX in this project's files",
    );
  });

  it("any other selection is described as before", () => {
    expect(scopeContext({ src: "src/App.tsx:8:7", component: "App" })).toBeUndefined();
    expect(scopeContext({ src: "src/App.tsx:8:7", component: "Button", scope: "instance", definition: "src/Button.tsx:2:10" })).toEqual({
      kind: "instance",
      component: "Button",
      instance: "src/App.tsx:8:7",
      definition: "src/Button.tsx:2:10",
    });
  });
});
