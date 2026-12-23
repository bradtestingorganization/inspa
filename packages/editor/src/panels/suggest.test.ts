import { expect, it } from "vitest";
import { firstAsks } from "./suggest.js";

const pages = (...names: string[]) => names.map((n, i) => ({ id: `f${i}`, name: n, route: `/${n.toLowerCase().replace(/ /g, "-")}` }));
const said = (...names: string[]) => firstAsks(pages(...names)).map((a) => a.text);

it("asks about the app's own pages, never its error or sign-in ones", () => {
  expect(said("401", "Sign in", "Dashboard", "Not found", "Tasks", "Settings", "Users")).toEqual([
    "Make Tasks easier to scan",
    "Try three versions of the dashboard",
    "Make Settings feel shorter and simpler",
  ]);
  expect(said("Home")).toEqual(["Try three versions of the home page", "Make the most important thing on the home page stand out"]);
  expect(said("Home", "Pricing", "About")).toEqual([
    "Try three versions of the home page",
    "Make the main button on Pricing stand out",
    "Give About more room to breathe",
  ]);
  expect(said("404", "Sign in")).toEqual([]);
  expect(said()).toEqual([]);
});
