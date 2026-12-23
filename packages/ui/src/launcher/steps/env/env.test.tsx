// The env step (#1478): missing keys as password fields, save, import, ask an engineer, the git refusal, skip.
import { cleanup, fireEvent, render, screen as page, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";
import type { LauncherApi } from "../../api.js";
import { useLauncher } from "../../context.js";
import { Launcher } from "../../Launcher.js";
import { withHome } from "../../test-home.js";
import { steps, type LauncherStep } from "../index.js";
import { askMessage, step } from "./index.js";
import { fakeSecret } from "../../../../test-secrets.js";

afterEach(cleanup);

const SECRET = fakeSecret("stripe-live", "unit_77c1");
const PATH = "/work/shop";
const KEYS = [
  { key: "STRIPE_KEY", comment: "The payments key", hasDefault: false, set: false },
  { key: "DATABASE_URL", comment: null, hasDefault: false, set: false },
  { key: "VITE_TITLE", comment: null, hasDefault: true, set: true },
];
const statusOf = (missing: string[]) => ({
  status: missing.length ? "missing" : "ready",
  file: ".env.local",
  exampleFiles: [".env.example"],
  keys: KEYS,
  missing,
});

type Handler = (body: Record<string, unknown>) => unknown;
function fakeApi(routes: Record<string, Handler>) {
  const post = vi.fn(async (route: string, body: unknown) => {
    const handler = routes[route];
    if (!handler) throw new Error(`no fake for ${route}`);
    return handler(body as Record<string, unknown>);
  });
  const open = vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4555/" }));
  return { api: { get: vi.fn(), post, open } as unknown as LauncherApi, post, open };
}

/** The app that stopped for want of a setting: its way on asks for them. */
function stopped(): LauncherStep {
  let tried = false;
  return {
    id: "devserver",
    title: "Starting your app",
    order: 90,
    needed: () => !tried,
    Component: ({ path }) => {
      const { open } = useLauncher();
      useEffect(() => {
        tried = true;
        open(path, { settings: true });
      }, [open, path]);
      return null;
    },
  };
}

/** Open PATH in a launcher that has this step and an app that stops, and wait for what it shows first. */
async function openWith(routes: Record<string, Handler>) {
  const fake = fakeApi(routes);
  const navigate = vi.fn();
  render(<Launcher steps={[step, stopped()]} api={withHome(fake.api)} navigate={navigate} pickFolder={async () => PATH} />);
  fireEvent.click(page.getByRole("button", { name: "Open a project" }));
  return { ...fake, navigate };
}

const field = (key: string) => page.getByLabelText<HTMLInputElement>(key, { selector: "input" });

describe("env step", () => {
  it("is found in steps/ and is skipped when nothing is missing", async () => {
    expect(steps.some((s) => s.id === "env")).toBe(true);
    const { navigate, post } = await openWith({ "/api/launcher/env/status": () => statusOf([]) });
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(post).toHaveBeenCalledWith("/api/launcher/env/status", { path: PATH });
    expect(page.queryByTestId("launcher-env")).toBeNull();
  });

  it("asks nothing of an app that starts without its settings", async () => {
    const { api } = fakeApi({ "/api/launcher/env/status": () => statusOf(["STRIPE_KEY"]) });
    const navigate = vi.fn();
    render(<Launcher steps={[step]} api={withHome(api)} navigate={navigate} pickFolder={async () => PATH} />);
    fireEvent.click(page.getByRole("button", { name: "Open a project" }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(page.queryByTestId("launcher-env")).toBeNull();
  });

  it("shows each missing key with the example's comment and a password field that can be revealed", async () => {
    await openWith({ "/api/launcher/env/status": () => statusOf(["STRIPE_KEY", "DATABASE_URL"]) });
    const stripe = await waitFor(() => field("STRIPE_KEY"));
    expect(stripe.type).toBe("password");
    expect(stripe.getAttribute("autocomplete")).toBe("off");
    expect(page.getByText("The payments key").id).toBe(stripe.getAttribute("aria-describedby"));
    expect(field("DATABASE_URL").type).toBe("password");
    expect(page.queryByLabelText("VITE_TITLE", { selector: "input" })).toBeNull();

    const show = page.getByRole("button", { name: "Show STRIPE_KEY" });
    expect(show.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(show);
    expect(stripe.type).toBe("text");
    expect(show.getAttribute("aria-pressed")).toBe("true");
    expect(field("DATABASE_URL").type).toBe("password");
  });

  it("saves what was pasted, keeps asking for the rest, and finishes when nothing is missing", async () => {
    const save = vi
      .fn<Handler>()
      .mockReturnValueOnce({ ok: true, file: ".env.local", written: ["STRIPE_KEY"], skipped: [], rejected: [], missing: ["DATABASE_URL"] })
      .mockReturnValueOnce({ ok: true, file: ".env.local", written: ["DATABASE_URL"], skipped: [], rejected: [], missing: [] });
    const { navigate } = await openWith({ "/api/launcher/env/status": () => statusOf(["STRIPE_KEY", "DATABASE_URL"]), "/api/launcher/env/save": save });
    fireEvent.change(await waitFor(() => field("STRIPE_KEY")), { target: { value: SECRET } });
    fireEvent.click(page.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(page.getByRole("status").textContent).toBe("Saved 1 value to .env.local. 1 value is still missing."));
    expect(save).toHaveBeenLastCalledWith({ path: PATH, values: { STRIPE_KEY: SECRET }, defaults: true });
    expect(page.queryByLabelText("STRIPE_KEY", { selector: "input" })).toBeNull();
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(navigate).not.toHaveBeenCalled();

    fireEvent.change(field("DATABASE_URL"), { target: { value: "postgres://x" } });
    fireEvent.click(page.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4555/"));
  });

  it("does not send an empty form", async () => {
    const save = vi.fn<Handler>();
    await openWith({ "/api/launcher/env/status": () => statusOf(["STRIPE_KEY"]), "/api/launcher/env/save": save });
    await waitFor(() => field("STRIPE_KEY"));
    fireEvent.click(page.getByRole("button", { name: "Save" }));
    expect(page.getByRole("status").textContent).toMatch(/Paste at least one value/);
    expect(save).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field("STRIPE_KEY"));
  });

  it("shows git's refusal with the exact line to add, and offers no way to edit .gitignore", async () => {
    const message =
      ".env.local is not ignored by git, so it could be committed and shared by mistake. Nothing was written. Add this line to .gitignore first: .env.local";
    const { post } = await openWith({
      "/api/launcher/env/status": () => statusOf(["STRIPE_KEY"]),
      "/api/launcher/env/save": () => ({ ok: false, reason: "not-ignored", message, ignoreLine: ".env.local", missing: ["STRIPE_KEY"] }),
    });
    fireEvent.change(await waitFor(() => field("STRIPE_KEY")), { target: { value: SECRET } });
    fireEvent.click(page.getByRole("button", { name: "Save" }));
    const alert = await page.findByRole("alert");
    expect(alert.textContent).toContain(message);
    expect(alert.querySelector("code")!.textContent).toBe(".env.local");
    // What was typed is still there, and the only actions are the step's own plus copying the line.
    expect(field("STRIPE_KEY").value).toBe(SECRET);
    expect(page.getByRole("button", { name: "Copy the line" })).toBeTruthy();
    expect(page.queryByRole("button", { name: /gitignore/i })).toBeNull();
    expect(post.mock.calls.map(([route]) => route).filter((route) => route !== "/api/launcher/recents" && !route.startsWith("/api/launcher/env/"))).toEqual([]);
  });

  it("imports a file, and asks before saving keys the example does not name", async () => {
    const text = `STRIPE_KEY=${SECRET}\nDATABASE_URL=postgres://x\nEXTRA_TOKEN=abc\n`;
    const done = { ok: true, file: ".env.local", skipped: [], empty: [], rejected: [], missing: [] };
    const imported = vi
      .fn<Handler>()
      .mockReturnValueOnce({ ...done, set: ["STRIPE_KEY", "DATABASE_URL"], unknown: ["EXTRA_TOKEN"] })
      .mockReturnValueOnce({ ...done, set: ["EXTRA_TOKEN"], unknown: [] });
    const { navigate } = await openWith({ "/api/launcher/env/status": () => statusOf(["STRIPE_KEY", "DATABASE_URL"]), "/api/launcher/env/import": imported });
    await waitFor(() => field("STRIPE_KEY"));
    expect(page.getByRole("button", { name: "Import a file" })).toBeTruthy();
    const file = new File([text], "shop.env");
    file.text = async () => text; // jsdom's File has no text()
    fireEvent.change(page.getByTestId("launcher-env-file"), { target: { files: [file] } });

    const ask = await page.findByTestId("launcher-env-unknown");
    expect(ask.textContent).toContain("EXTRA_TOKEN");
    expect(imported).toHaveBeenLastCalledWith({ path: PATH, text });
    expect(page.getByRole("status").textContent).toBe("Filled 2 values from the file.");
    expect(page.queryByRole("button", { name: "Save" })).toBeNull();
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(navigate).not.toHaveBeenCalled();

    fireEvent.click(page.getByRole("button", { name: "Save them too" }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(imported).toHaveBeenLastCalledWith({ path: PATH, text, include: ["EXTRA_TOKEN"] });
  });

  it("takes a dropped file the same way", async () => {
    const text = "STRIPE_KEY=abc\n";
    const imported = vi.fn<Handler>(() => ({
      ok: true,
      file: ".env.local",
      set: ["STRIPE_KEY"],
      skipped: [],
      unknown: [],
      empty: [],
      rejected: [],
      missing: [],
    }));
    const { navigate } = await openWith({ "/api/launcher/env/status": () => statusOf(["STRIPE_KEY"]), "/api/launcher/env/import": imported });
    await waitFor(() => field("STRIPE_KEY"));
    const file = new File([text], ".env");
    file.text = async () => text;
    fireEvent.drop(page.getByTestId("launcher-env"), { dataTransfer: { files: [file] } });
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(imported).toHaveBeenCalledWith({ path: PATH, text });
  });

  it("Ask an engineer copies the key names and never a value", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await openWith({ "/api/launcher/env/status": () => statusOf(["STRIPE_KEY", "DATABASE_URL"]) });
    fireEvent.change(await waitFor(() => field("STRIPE_KEY")), { target: { value: SECRET } });
    fireEvent.click(page.getByRole("button", { name: "Ask an engineer" }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const copied = String(writeText.mock.calls[0]);
    expect(copied).toBe(askMessage("shop", ["STRIPE_KEY", "DATABASE_URL"], [".env.example"], ".env.local"));
    expect(copied).toContain("- STRIPE_KEY");
    expect(copied).toContain("- DATABASE_URL");
    expect(copied).not.toContain(SECRET);
    await waitFor(() => expect(page.getByRole("status").textContent).toMatch(/Copied a message/));
  });

  it("Skip for now moves on without saving", async () => {
    const save = vi.fn<Handler>();
    const { navigate, open } = await openWith({ "/api/launcher/env/status": () => statusOf(["STRIPE_KEY"]), "/api/launcher/env/save": save });
    fireEvent.click(await page.findByRole("button", { name: "Skip for now" }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(open).toHaveBeenCalledWith(PATH, undefined, undefined);
    expect(save).not.toHaveBeenCalled();
  });
});
