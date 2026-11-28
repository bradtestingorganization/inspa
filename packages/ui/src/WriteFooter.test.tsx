// #149: the Design tab's footer says where a direct edit goes; Simple names the element, not the file.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { depthStore } from "./modes/index.js";
import { WriteFooter, WriteFooterView } from "./WriteFooter.js";

afterEach(() => {
  cleanup();
  act(() => depthStore.set("pro"));
});

describe("WriteFooterView", () => {
  it("names the file and the styling in Pro, with the whole path on hover", () => {
    act(() => depthStore.set("pro"));
    render(<WriteFooterView target={{ file: "src/components/StatusPill.tsx", styling: "Tailwind classes" }} name="Status pill" />);
    expect(screen.getByTestId("write-footer").textContent).toBe("Writes to StatusPill.tsx as Tailwind classes. No agent, one undo.");
    expect(screen.getByTestId("write-footer-file").getAttribute("title")).toBe("src/components/StatusPill.tsx");
  });

  it("names the element plainly in Simple, with no file path", () => {
    act(() => depthStore.set("simple"));
    render(<WriteFooterView target={{ file: "src/components/StatusPill.css", styling: "plain CSS" }} name="Status pill" />);
    expect(screen.getByTestId("write-footer").textContent).toBe("Writes to Status pill’s code. No agent, one undo.");
    expect(screen.queryByTestId("write-footer-file")).toBeNull();
    expect(screen.getByTestId("write-footer").textContent).not.toMatch(/\.css|src\//);
  });

  it("says the agent makes an agent-only element's change, with why on hover", () => {
    render(
      <WriteFooterView target={{ file: "src/components/StatusPill.css", styling: "plain CSS", agentOnly: "Its class is shared by 3 elements" }} name="Status pill" />,
    );
    const foot = screen.getByTestId("write-footer");
    expect(foot.textContent).toBe("Writes to StatusPill.css as plain CSS. Your agent makes it, one undo.");
    expect(foot.getAttribute("title")).toBe("Its class is shared by 3 elements. Changes to it go to your agent.");
  });

  it("draws nothing when the target isn't known", () => {
    render(<WriteFooterView target={null} name="Status pill" />);
    expect(screen.queryByTestId("write-footer")).toBeNull();
  });
});

describe("WriteFooter", () => {
  const base = { src: "src/components/StatusPill.tsx:16:10", tailwind: false, rule: null, agentOnly: null, componentView: false, name: "Status pill" };

  it("names the element's own rule's stylesheet in a CSS project", async () => {
    const api = { getConfig: vi.fn(async () => ({ appUrl: "http://x", styling: "CSS Modules" })) };
    render(<WriteFooter api={api} {...base} rule={{ file: "src/components/Pill.module.css" }} />);
    expect(screen.getByTestId("write-footer").textContent).toBe("Writes to Pill.module.css as CSS Modules. No agent, one undo.");
  });

  it("with no rule found, falls back to the element's file, styled as the project says; none in the component view", async () => {
    const api = { getConfig: vi.fn(async () => ({ appUrl: "http://x", styling: "Plain CSS" })) };
    const { rerender } = render(<WriteFooter api={api} {...base} agentOnly={{ reason: "no-class", why: "It has no class of its own" }} />);
    expect((await screen.findByTestId("write-footer")).textContent).toBe("Writes to StatusPill.tsx as plain CSS. Your agent makes it, one undo.");
    expect(api.getConfig).toHaveBeenCalledTimes(1);
    rerender(<WriteFooter api={api} {...base} componentView />);
    expect(screen.queryByTestId("write-footer")).toBeNull();
  });

  it("is Tailwind classes in the element's file in a Tailwind project, whatever the config says", () => {
    const api = { getConfig: vi.fn(() => new Promise<never>(() => {})) };
    render(<WriteFooter api={api} {...base} tailwind componentView />);
    expect(screen.getByTestId("write-footer").textContent).toBe("Writes to StatusPill.tsx as Tailwind classes. No agent, one undo.");
  });
});
