/** Recipes that carry their scope and checks, and the built-in ones (#1381). */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type EditRequest, type InspaApi, parseRecipes, type Recipe, recipeText } from "./api.js";
import { App } from "./App.js";
import { matchCommands } from "./commands.js";
import { promptCommands } from "./palette/prompt.commands.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import { describeRecipe, recipeBlocked, Recipes } from "./Recipes.js";

afterEach(cleanup);

const PLAIN: Recipe = { name: "Tighten", prompt: "Use the 8px scale" };
const EMPTY: Recipe = {
  name: "Add the empty state",
  prompt: "Add the empty state for this screen",
  scope: "screen",
  checks: ["design", "accessibility"],
  builtIn: true,
  text: "Add the empty state for this screen. Afterwards it must pass the Design Check and the accessibility check.",
};
const MATCH: Recipe = { name: "Make it match the system", prompt: "Make this match the design system", scope: "element", checks: ["design"], builtIn: true };
const CRITIQUE: Recipe = { name: "Critique this screen", prompt: "Critique this screen. Do not change any file.", scope: "screen", checks: ["design", "accessibility"], builtIn: true, readOnly: true };

describe("parseRecipes", () => {
  it("keeps scope, checks, builtIn, readOnly and text; old recipes come through unchanged", () => {
    expect(parseRecipes({ recipes: [PLAIN, EMPTY, CRITIQUE] })).toEqual([PLAIN, EMPTY, CRITIQUE]);
  });

  it("drops what it does not know instead of failing", () => {
    const odd = { name: "x", prompt: "p", scope: "page", checks: ["lint", "design"], builtIn: "yes", text: " " };
    expect(parseRecipes({ recipes: [odd, { name: 1, prompt: "p" }, null, { name: "y", prompt: "q", checks: "design" }] })).toEqual([
      { name: "x", prompt: "p", checks: ["design"] },
      { name: "y", prompt: "q" },
    ]);
    expect(parseRecipes(null)).toEqual([]);
  });

  it("recipeText is the text with its checks line, or the prompt", () => {
    expect(recipeText(PLAIN)).toBe(PLAIN.prompt);
    expect(recipeText(EMPTY)).toBe(EMPTY.text);
  });
});

describe("what a recipe carries", () => {
  it("describes scope, checks and where it comes from", () => {
    expect(describeRecipe(PLAIN)).toBe("");
    expect(describeRecipe(EMPTY)).toBe("Acts on the screen. Checks after: Design check, Accessibility. Built in.");
    expect(describeRecipe(MATCH)).toBe("Acts on the selected element. Checks after: Design check. Built in.");
    expect(describeRecipe(CRITIQUE)).toBe("Acts on the screen. Reports without changing files. Checks after: Design check, Accessibility. Built in.");
    expect(describeRecipe({ name: "n", prompt: "p", scope: "session" })).toBe("Acts on the whole session.");
  });

  it("only an element recipe is held back, and only when nothing is selected", () => {
    expect(recipeBlocked(MATCH, "screen")).toBe("Select an element first");
    expect(recipeBlocked(MATCH, "session")).toBe("Select an element first");
    expect(recipeBlocked(MATCH, "element")).toBeNull();
    expect(recipeBlocked(MATCH, undefined)).toBeNull();
    expect(recipeBlocked(EMPTY, "element")).toBeNull();
    expect(recipeBlocked(PLAIN, "screen")).toBeNull();
  });
});

describe("<Recipes>", () => {
  const chips = () => within(screen.getByRole("list", { name: "Recipes" }));

  const more = () => fireEvent.click(screen.getByRole("button", { name: "More recipes" }));

  it("the built-in recipes are folded behind More recipes, so the row is as small as before", () => {
    render(<Recipes recipes={[PLAIN, EMPTY, MATCH]} prompt="" onPick={() => {}} />);
    expect(chips().getAllByRole("button").map((b) => b.textContent)).toEqual(["Tighten"]);
    const toggle = screen.getByRole("button", { name: "More recipes" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.title).toBe("Show the 2 recipes that ship with Inspa");
    fireEvent.click(toggle);
    expect(chips().getAllByRole("button").map((b) => b.textContent)).toEqual(["Tighten", "Add the empty stateScreen", "Make it match the systemElement"]);
    const fewer = screen.getByRole("button", { name: "Fewer recipes" });
    expect(fewer.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(fewer);
    expect(chips().getAllByRole("button")).toHaveLength(1);
  });

  it("with only built-in recipes there is just the toggle; with none, no toggle", () => {
    const { unmount } = render(<Recipes recipes={[EMPTY]} prompt="" onPick={() => {}} />);
    expect(screen.queryByRole("list", { name: "Recipes" })).toBeNull();
    expect(screen.getByRole("button", { name: "More recipes" })).toBeTruthy();
    unmount();
    render(<Recipes recipes={[PLAIN]} prompt="" onPick={() => {}} />);
    expect(screen.queryByRole("button", { name: "More recipes" })).toBeNull();
  });

  it("a plain recipe's chip is as before; a scoped one shows its scope and says what it carries", () => {
    render(<Recipes recipes={[PLAIN, EMPTY, MATCH]} prompt="" onPick={() => {}} level="element" />);
    more();
    const plain = chips().getByRole("button", { name: "Tighten" });
    expect(plain.textContent).toBe("Tighten");
    expect(plain.title).toBe(PLAIN.prompt);
    expect(plain.hasAttribute("aria-description")).toBe(false);
    expect(plain.hasAttribute("data-scope")).toBe(false);

    const empty = chips().getByRole("button", { name: "Add the empty state" });
    expect(empty.querySelector(".ip-recipe-scope")?.textContent).toBe("Screen");
    expect(empty.querySelector(".ip-recipe-scope")?.getAttribute("aria-hidden")).toBe("true");
    expect(empty.getAttribute("aria-description")).toBe("Acts on the screen. Checks after: Design check, Accessibility. Built in.");
    expect(empty.title).toBe(`${EMPTY.prompt}\nActs on the screen. Checks after: Design check, Accessibility. Built in.`);
    expect(empty.dataset.scope).toBe("screen");
    expect(empty.hasAttribute("data-built-in")).toBe(true);
    expect(chips().getByRole("button", { name: "Make it match the system" }).querySelector(".ip-recipe-scope")?.textContent).toBe("Element");
  });

  it("an element recipe is unavailable, with the reason, until an element is selected", () => {
    const onPick = vi.fn();
    const { rerender } = render(<Recipes recipes={[EMPTY, MATCH]} prompt="" onPick={onPick} level="screen" />);
    more();
    const match = () => chips().getByRole("button", { name: "Make it match the system" }) as HTMLButtonElement;
    expect(match().disabled).toBe(true);
    expect(match().title.startsWith("Select an element first\n")).toBe(true);
    expect(match().getAttribute("aria-description")).toBe("Select an element first. Acts on the selected element. Checks after: Design check. Built in.");
    expect((chips().getByRole("button", { name: "Add the empty state" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(match());
    expect(onPick).not.toHaveBeenCalled();

    rerender(<Recipes recipes={[EMPTY, MATCH]} prompt="" onPick={onPick} level="element" />);
    expect(match().disabled).toBe(false);
    fireEvent.click(match());
    expect(onPick).toHaveBeenCalledWith(MATCH);
  });
});

describe("recipes in the app", () => {
  const APP = "http://localhost:5173";
  const select = (): SelectMessage => ({
    type: "inspa:select",
    version: PROTOCOL_VERSION,
    src: "src/ui/Button.tsx:5:3",
    source: { file: "src/ui/Button.tsx", line: 5, column: 3 },
    component: "Button",
    usage: "src/billing/InvoicesPage.tsx:33:13",
    tag: "button",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<Button> src/ui/Button.tsx:5",
    text: "Save",
    nodeId: "n1",
  });

  async function setup() {
    const api = {
      getConfig: vi.fn(async () => ({ appUrl: APP })),
      edit: vi.fn(async (_req: EditRequest) => ({ ok: true, message: "ok", files: [] as string[] })),
      getRecipes: vi.fn(async () => [PLAIN, EMPTY, MATCH]),
    } satisfies InspaApi;
    render(<App api={api} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    return api;
  }
  const input = () => screen.getByLabelText("Describe the change") as HTMLInputElement;
  const chip = (name: string) => within(screen.getByTestId("recipes")).getByRole("button", { name }) as HTMLButtonElement;
  const showBuiltIn = () => fireEvent.click(chip("More recipes"));

  it("picking a recipe with checks fills the prompt with its checks line; a plain one with its prompt", async () => {
    await setup();
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: select(), origin: APP }));
    });
    showBuiltIn();
    fireEvent.click(chip("Add the empty state"));
    expect(input().value).toBe(EMPTY.text);
    fireEvent.click(chip("Tighten"));
    expect(input().value).toBe(PLAIN.prompt);
  });

  it("an element recipe waits for a selection", async () => {
    await setup();
    showBuiltIn();
    expect(chip("Make it match the system").disabled).toBe(true);
    expect(chip("Add the empty state").disabled).toBe(false);
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: select(), origin: APP }));
    });
    expect(chip("Make it match the system").disabled).toBe(false);
  });
});

describe("recipes in the command palette", () => {
  it("built-in recipes are rows too, and a team recipe still wins its own search", () => {
    const quiet: Recipe = { name: "Quiet button", prompt: "Quiet button: tone this button down" };
    const commands = promptCommands({ canSubmit: true, send: () => {}, pending: false, recipes: [quiet, CRITIQUE, EMPTY, MATCH], pickRecipe: () => {} });
    expect(commands.map((c) => c.id)).toEqual(["send", "recipe-Quiet button", "recipe-Critique this screen", "recipe-Add the empty state", "recipe-Make it match the system"]);
    expect(matchCommands(commands, "recipe quiet")[0]!.title).toBe("Recipe: Quiet button");
    expect(matchCommands(commands, "critique")[0]!.title).toBe("Recipe: Critique this screen");
    expect(matchCommands(commands, "empty state")[0]!.title).toBe("Recipe: Add the empty state");
  });
});
