// The launcher shell (#1465): screens and steps come from their folders, opening runs the steps then the editor,
// and a folder that will not open says why. No list of screens, steps or files is pinned here.
import { act, cleanup, fireEvent, render, screen as page, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskUrlError, createLauncherApi, LauncherApiError, NO_ANSWER, type LauncherApi } from "./api.js";
import { addressOf } from "./AskUrl.js";
import { useLauncher } from "./context.js";
import { folderName, Launcher, nativeFolderPicker } from "./Launcher.js";
import { collect } from "./registry.js";
import { screens, type LauncherScreen } from "./screens/index.js";
import { steps, type LauncherStep } from "./steps/index.js";

afterEach(cleanup);

function fakeApi(open: LauncherApi["open"]): LauncherApi {
  return { get: vi.fn(), post: vi.fn(), open };
}

const NOT_A_PROJECT =
  "/tmp/notes doesn't look like an app Inspa can open: Inspa can't tell what kind of app is in it (package.json names no known framework). " +
  "It looked for a package.json that depends on Vite, Next.js, React Router, Remix, Astro, Create React App (react-scripts) or webpack, or an index.html. " +
  "Choose your app's folder, or start your dev server yourself and enter the address it runs on.";

describe("launcher registries", () => {
  it("finds the screens in screens/ and the steps in steps/ without a list", () => {
    expect(screens.some((s) => s.id === "open-folder")).toBe(true);
    expect(new Set(screens.map((s) => s.id)).size).toBe(screens.length);
    expect(Array.isArray(steps)).toBe(true);
  });

  it("orders by `order` then id, skips helper modules, and refuses a duplicate id", () => {
    const mods = {
      "./b/index.tsx": { screen: { id: "b" } },
      "./a/index.tsx": { screen: { id: "a" } },
      "./first/index.tsx": { screen: { id: "z", order: 1 } },
      "./helper/index.tsx": { useThing: () => 1 },
    };
    expect(collect(mods, "screen").map((s) => s.id)).toEqual(["z", "a", "b"]);
    expect(() => collect({ ...mods, "./again/index.tsx": { screen: { id: "a" } } }, "screen")).toThrow(
      /"a" is defined twice: in \.\/a\/index\.tsx and \.\/again\/index\.tsx/,
    );
    expect(() => collect({ "./x/index.tsx": { screen: {} } }, "screen")).toThrow(/needs an id/);
  });
});

describe("launcher home", () => {
  it("opens a typed folder from the keyboard and goes to its editor", async () => {
    const open = vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4555/" }));
    const navigate = vi.fn();
    render(<Launcher api={fakeApi(open)} navigate={navigate} pickFolder={null} />);
    const field = page.getByLabelText("Folder path");
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "  /work/invoices " } });
    fireEvent.submit(field.closest("form")!);
    expect(page.getByRole("heading", { name: "Opening invoices" })).toBeTruthy();
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4555/"));
    expect(open).toHaveBeenCalledWith("/work/invoices", undefined);
  });

  it("says in plain words why a folder is not a project, and keeps what was typed", async () => {
    const navigate = vi.fn();
    render(<Launcher api={fakeApi(async () => Promise.reject(new LauncherApiError(422, NOT_A_PROJECT)))} navigate={navigate} pickFolder={null} />);
    const field = page.getByLabelText<HTMLInputElement>("Folder path");
    fireEvent.change(field, { target: { value: "/tmp/notes" } });
    fireEvent.click(page.getByRole("button", { name: "Open a folder" }));
    const alert = await page.findByRole("alert");
    expect(alert.textContent).toBe(NOT_A_PROJECT);
    expect(navigate).not.toHaveBeenCalled();
    expect(field.value).toBe("/tmp/notes");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toBe(alert.id);
    // The field takes focus in an effect of the commit that draws the alert (#1777). `findByRole` resolves on that
    // commit, and on a busy machine the effect's task can come after it: wait for focus to arrive, do not race it.
    await waitFor(() => expect(document.activeElement).toBe(field));
    // Typing again is a new try: the field is no longer marked.
    fireEvent.change(field, { target: { value: "/tmp/notes2" } });
    expect(field.getAttribute("aria-invalid")).toBeNull();
  });

  it("asks for the address a folder it can't place runs on, and opens the folder on it (#1423)", async () => {
    const open = vi.fn<LauncherApi["open"]>(async (_path, url) => {
      if (!url) throw new AskUrlError(NOT_A_PROJECT);
      if (url === "http://localhost:4001/") throw new LauncherApiError(500, "Nothing answers at http://localhost:4001/.");
      return { editorUrl: "http://127.0.0.1:4557/" };
    });
    const navigate = vi.fn();
    render(<Launcher api={fakeApi(open)} navigate={navigate} pickFolder={null} />);
    expect(page.getByText("Choose the folder of your web app on this computer.")).toBeTruthy();
    fireEvent.change(page.getByLabelText("Folder path"), { target: { value: "/tmp/notes" } });
    fireEvent.click(page.getByRole("button", { name: "Open a folder" }));
    const address = await page.findByLabelText<HTMLInputElement>("Enter the address it runs on");
    expect(page.getByRole("alert").textContent).toBe(NOT_A_PROJECT);
    expect(address.getAttribute("aria-describedby")).toContain(page.getByRole("alert").id);
    // Focus is on the address, not the folder path the open-folder screen would take it back to.
    await waitFor(() => expect(document.activeElement).toBe(address));

    // Not an address: said under the field, nothing is sent.
    fireEvent.change(address, { target: { value: "nope" } });
    fireEvent.submit(address.closest("form")!);
    expect(address.getAttribute("aria-invalid")).toBe("true");
    expect(page.getByText("Enter the full address, like http://localhost:3000.")).toBeTruthy();
    expect(open).toHaveBeenCalledTimes(1);

    // An address that does not open comes back with the reason, and what was typed.
    fireEvent.change(address, { target: { value: "localhost:4001" } });
    fireEvent.submit(address.closest("form")!);
    await waitFor(() => expect(open).toHaveBeenLastCalledWith("/tmp/notes", "http://localhost:4001/"));
    await waitFor(() => expect(page.getByRole("alert").textContent).toBe("Nothing answers at http://localhost:4001/."));
    const again = page.getByLabelText<HTMLInputElement>("Enter the address it runs on");
    expect(again.value).toBe("http://localhost:4001/");

    fireEvent.change(again, { target: { value: "http://localhost:4000" } });
    fireEvent.click(page.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4557/"));
    expect(open).toHaveBeenLastCalledWith("/tmp/notes", "http://localhost:4000/");
  });

  it("opens on an address without the step that starts a dev server (#1423)", async () => {
    const ran: string[] = [];
    const step = (id: string): LauncherStep => ({
      id,
      title: id,
      order: id === "devserver" ? 90 : 10,
      needed: () => true,
      Component: ({ onDone }) => {
        useEffect(() => {
          ran.push(id);
          onDone();
        }, [onDone]);
        return null;
      },
    });
    const open = vi.fn<LauncherApi["open"]>(async (_path, url) => {
      if (!url) throw new AskUrlError(NOT_A_PROJECT);
      return { editorUrl: "http://127.0.0.1:4558/" };
    });
    const navigate = vi.fn();
    render(<Launcher api={fakeApi(open)} steps={[step("install"), step("devserver")]} navigate={navigate} pickFolder={null} />);
    fireEvent.change(page.getByLabelText("Folder path"), { target: { value: "/tmp/notes" } });
    fireEvent.click(page.getByRole("button", { name: "Open a folder" }));
    const address = await page.findByLabelText("Enter the address it runs on");
    expect(ran).toEqual(["install", "devserver"]);
    fireEvent.change(address, { target: { value: "http://localhost:4000/" } });
    fireEvent.submit(address.closest("form")!);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4558/"));
    expect(ran).toEqual(["install", "devserver", "install"]);
  });

  it("asks for no address when a folder is refused for another reason", async () => {
    render(
      <Launcher
        api={fakeApi(async () => Promise.reject(new LauncherApiError(422, "There is no folder at /tmp/gone.")))}
        navigate={vi.fn()}
        pickFolder={null}
      />,
    );
    fireEvent.change(page.getByLabelText("Folder path"), { target: { value: "/tmp/gone" } });
    fireEvent.click(page.getByRole("button", { name: "Open a folder" }));
    await page.findByRole("alert");
    expect(page.queryByLabelText("Enter the address it runs on")).toBeNull();
  });

  it("does nothing with an empty path", () => {
    const open = vi.fn();
    render(<Launcher api={fakeApi(open)} navigate={vi.fn()} pickFolder={null} />);
    fireEvent.click(page.getByRole("button", { name: "Open a folder" }));
    expect(open).not.toHaveBeenCalled();
    expect(page.queryByRole("alert")).toBeNull();
  });

  it("uses the desktop app's folder dialog when there is one", async () => {
    const open = vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4556/" }));
    const navigate = vi.fn();
    const pickFolder = vi.fn<() => Promise<string | null>>().mockResolvedValueOnce(null).mockResolvedValueOnce("/picked/app");
    render(<Launcher api={fakeApi(open)} navigate={navigate} pickFolder={pickFolder} />);
    expect(page.queryByLabelText("Folder path")).toBeNull();
    fireEvent.click(page.getByRole("button", { name: "Open a folder" }));
    await waitFor(() => expect(pickFolder).toHaveBeenCalledTimes(1));
    expect(open).not.toHaveBeenCalled(); // dismissed
    fireEvent.click(page.getByRole("button", { name: "Open a folder" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4556/"));
    expect(open).toHaveBeenCalledWith("/picked/app", undefined);
  });
});

describe("launcher shell", () => {
  function Opener() {
    const { open, opening } = useLauncher();
    return (
      <button type="button" onClick={() => open("/work/shop")}>
        {opening ? "busy" : "Open shop"}
      </button>
    );
  }
  const home: LauncherScreen = { id: "opener", title: "Projects", Component: Opener };
  const account: LauncherScreen = { id: "account", slot: "header", Component: () => <span>Not connected</span> };
  const stepOf = (id: string, extra: Partial<LauncherStep> = {}): LauncherStep => ({
    id,
    title: `Step ${id}`,
    Component: ({ path, onDone }) => (
      <button type="button" onClick={onDone}>
        finish {id} of {path}
      </button>
    ),
    ...extra,
  });

  it("draws home screens as titled sections and header screens in the bar", () => {
    render(<Launcher screens={[home, account]} steps={[]} api={fakeApi(vi.fn())} navigate={vi.fn()} pickFolder={null} />);
    expect(page.getByRole("region", { name: "Projects" }).contains(page.getByRole("button", { name: "Open shop" }))).toBe(true);
    expect(page.getByRole("banner").textContent).toContain("Not connected");
    expect(page.getByRole("heading", { level: 1, name: "Inspa" })).toBeTruthy();
  });

  it("runs the steps a project needs, one at a time, then opens it", async () => {
    const open = vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4557/" }));
    const navigate = vi.fn();
    const skipped = stepOf("skipped", { needed: async () => false });
    const broken = stepOf("broken", { needed: () => Promise.reject(new Error("no such folder")) });
    const all = [stepOf("one", { needed: () => true }), skipped, broken, stepOf("two")];
    render(<Launcher screens={[home]} steps={all} api={fakeApi(open)} navigate={navigate} pickFolder={null} />);
    fireEvent.click(page.getByRole("button", { name: "Open shop" }));
    const one = await page.findByRole("heading", { name: "Step one" });
    await waitFor(() => expect(document.activeElement).toBe(one));
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(page.getByRole("button", { name: "finish one of /work/shop" }));
    await page.findByRole("heading", { name: "Step two" });
    expect(page.queryByText(/finish (skipped|broken)/)).toBeNull();
    fireEvent.click(page.getByRole("button", { name: "finish two of /work/shop" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4557/"));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("Cancel returns to the home and a late answer is ignored", async () => {
    let answer!: (v: { editorUrl: string }) => void;
    const navigate = vi.fn();
    render(<Launcher screens={[home]} steps={[]} api={fakeApi(() => new Promise((ok) => (answer = ok)))} navigate={navigate} pickFolder={null} />);
    fireEvent.click(page.getByRole("button", { name: "Open shop" }));
    // A wait is only said once it has lasted: an open that answers at once shows no sentence in between.
    expect(page.getByRole("status").textContent).toBe("");
    expect((await page.findByText(/Starting the project/)).getAttribute("role")).toBe("status");
    await waitFor(() => expect(answer).toBeTypeOf("function"));
    fireEvent.click(page.getByRole("button", { name: "Cancel" }));
    expect(page.getByRole("button", { name: "Open shop" })).toBeTruthy();
    await act(async () => answer({ editorUrl: "http://127.0.0.1:1/" }));
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("the open-project flow in the shell (#1484)", () => {
  function Opener() {
    const { open, stopping } = useLauncher();
    return (
      <button type="button" data-stopping={stopping} onClick={() => open("/work/shop")}>
        Open shop
      </button>
    );
  }
  const home: LauncherScreen = { id: "opener", title: "Projects", Component: Opener };
  /** Records every heading text and whether the busy line was ever drawn with words. */
  function watch() {
    const headings: string[] = [];
    const waits: string[] = [];
    const read = () => {
      const h = document.querySelector("#ipl-setup-title")?.textContent;
      if (h && headings.at(-1) !== h) headings.push(h);
      const w = document.querySelector(".ipl-busy")?.textContent;
      if (w) waits.push(w);
    };
    const observer = new MutationObserver(read);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    return { headings, waits, stop: () => observer.disconnect() };
  }

  it("shows which step, how many, and each step's state in words; the heading is described by the count", async () => {
    const navigate = vi.fn();
    const steps: LauncherStep[] = [
      { id: "skipped", title: "Never drawn", needed: async () => false, Component: () => <p>never</p> },
      {
        id: "install",
        title: "Installing",
        Component: ({ onDone, report }) => (
          <>
            <button type="button" onClick={() => report?.("failed")}>
              break
            </button>
            <button type="button" onClick={onDone}>
              finish install
            </button>
          </>
        ),
      },
      {
        id: "env",
        title: "Settings",
        Component: ({ onDone, report }) => {
          useEffect(() => report?.("needs-you"), [report]);
          return (
            <button type="button" onClick={onDone}>
              finish env
            </button>
          );
        },
      },
    ];
    const seen = watch();
    render(
      <Launcher screens={[home]} steps={steps} api={fakeApi(async () => ({ editorUrl: "http://127.0.0.1:4558/" }))} navigate={navigate} pickFolder={null} />,
    );
    fireEvent.click(page.getByRole("button", { name: "Open shop" }));
    const heading = await page.findByRole("heading", { name: "Installing" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    const count = page.getByTestId("open-progress-count");
    expect(count.textContent).toBe("Step 1 of 2");
    expect(heading.getAttribute("aria-describedby")).toBe(count.id);
    const list = page.getByRole("list", { name: "Set-up steps" });
    const rows = () => [...list.querySelectorAll("li")].map((li) => `${li.dataset.step}:${li.dataset.state}:${li.getAttribute("aria-current") ?? ""}`);
    expect(rows()).toEqual(["install:running:step", "env:pending:"]);
    expect(list.textContent).toContain("In progress");
    expect(list.textContent).not.toContain("Never drawn");

    fireEvent.click(page.getByRole("button", { name: "break" }));
    expect(rows()[0]).toBe("install:failed:step");
    expect(list.textContent).toContain("Did not work");
    // A failed step stays: the same heading, the same step, nothing opened.
    expect(page.getByRole("heading", { name: "Installing" })).toBeTruthy();

    fireEvent.click(page.getByRole("button", { name: "finish install" }));
    const next = await page.findByRole("heading", { name: "Settings" });
    await waitFor(() => expect(document.activeElement).toBe(next));
    expect(page.getByTestId("open-progress-count").textContent).toBe("Step 2 of 2");
    await waitFor(() => expect(rows()).toEqual(["install:done:", "env:needs-you:step"]));
    expect(list.textContent).toContain("Needs you");
    fireEvent.click(page.getByRole("button", { name: "finish env" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4558/"));
    seen.stop();
    // One continuous sequence: no "Opening shop" between two steps, and no sentence that only flashes.
    expect(seen.headings).toEqual(["Opening shop", "Installing", "Settings", "Opening shop"]);
    expect(seen.waits).toEqual([]);
  });

  it("a project that needs one step, or none, shows no list", async () => {
    const one: LauncherStep = { id: "only", title: "Only", Component: () => <p>only step</p> };
    render(<Launcher screens={[home]} steps={[one]} api={fakeApi(vi.fn())} navigate={vi.fn()} pickFolder={null} />);
    fireEvent.click(page.getByRole("button", { name: "Open shop" }));
    await page.findByText("only step");
    expect(page.queryByTestId("open-progress")).toBeNull();
    expect(page.getByRole("heading", { name: "Only" }).getAttribute("aria-describedby")).toBeNull();
  });

  it("Cancel puts focus back where the open began, and `stopping` lasts until the step has stopped what it started", async () => {
    let stopped!: () => void;
    const starts: LauncherStep = {
      id: "starts",
      title: "Starting",
      Component: function Starts() {
        const { settle } = useLauncher();
        useEffect(() => () => settle(new Promise<void>((ok) => (stopped = ok))), [settle]);
        return <p>running</p>;
      },
    };
    const open = vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4559/" }));
    const asked = vi.fn(async () => true);
    render(<Launcher screens={[home]} steps={[{ ...starts, needed: asked }]} api={fakeApi(open)} navigate={vi.fn()} pickFolder={null} />);
    const opener = page.getByRole("button", { name: "Open shop" });
    opener.focus();
    fireEvent.click(opener);
    await page.findByText("running");
    fireEvent.click(page.getByRole("button", { name: "Cancel" }));
    // The home is back at once, with focus where it was.
    expect(page.queryByTestId("launcher-setup")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
    await waitFor(() => expect(opener.dataset.stopping).toBe("true"));
    // Opening again while it stops: nothing is asked of the project until what was started has gone.
    fireEvent.click(opener);
    await new Promise((r) => setTimeout(r, 20));
    expect(asked).toHaveBeenCalledTimes(1);
    await act(async () => stopped());
    await page.findByText("running");
    expect(asked).toHaveBeenCalledTimes(2);
    expect(opener.dataset.stopping).toBe("false");
    expect(open).not.toHaveBeenCalled();
  });

  it("a step can ask for the folder to be opened again: only what is still needed comes up", async () => {
    let filled = false;
    const env: LauncherStep = {
      id: "env",
      title: "Settings",
      needed: () => !filled,
      Component: ({ onDone }) => (
        <>
          <button type="button" onClick={onDone}>
            skip
          </button>
          <button type="button" onClick={() => ((filled = true), onDone())}>
            save
          </button>
        </>
      ),
    };
    const dev: LauncherStep = {
      id: "dev",
      title: "Starting",
      Component: function Dev({ path, onDone }) {
        const { open } = useLauncher();
        return filled ? (
          <button type="button" onClick={onDone}>
            started
          </button>
        ) : (
          <button type="button" onClick={() => open(path)}>
            Fill in the settings
          </button>
        );
      },
    };
    const navigate = vi.fn();
    render(
      <Launcher
        screens={[home]}
        steps={[env, dev]}
        api={fakeApi(async () => ({ editorUrl: "http://127.0.0.1:4560/" }))}
        navigate={navigate}
        pickFolder={null}
      />,
    );
    fireEvent.click(page.getByRole("button", { name: "Open shop" }));
    fireEvent.click(await page.findByRole("button", { name: "skip" }));
    fireEvent.click(await page.findByRole("button", { name: "Fill in the settings" }));
    await page.findByRole("heading", { name: "Settings" });
    fireEvent.click(page.getByRole("button", { name: "save" }));
    fireEvent.click(await page.findByRole("button", { name: "started" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4560/"));
  });
});

describe("launcher helpers", () => {
  it("reads an address the way a browser's address bar does (#1423)", () => {
    expect(addressOf("localhost:3000")).toBe("http://localhost:3000/");
    expect(addressOf(" http://127.0.0.1:5173/app ")).toBe("http://127.0.0.1:5173/app");
    expect(addressOf("https://staging.example.test")).toBe("https://staging.example.test/");
    expect(addressOf("")).toBeNull();
    expect(addressOf("not an address")).toBeNull();
    expect(addressOf("nope")).toBeNull();
    expect(addressOf("http://devbox")).toBe("http://devbox/");
    expect(addressOf("devbox:8080")).toBe("http://devbox:8080/");
    expect(addressOf("[::1]:3000")).toBe("http://[::1]:3000/");
    expect(addressOf("ftp://localhost:21")).toBeNull();
  });

  it("names a folder by the last part of its path", () => {
    expect(folderName("/Users/dana/projects/invoices/")).toBe("invoices");
    expect(folderName("C:\\work\\shop")).toBe("shop");
  });

  it("finds the native folder dialog only inside the desktop app", async () => {
    expect(nativeFolderPicker({})).toBeNull();
    const open = vi.fn(async () => "/a/b");
    expect(await nativeFolderPicker({ __TAURI__: { dialog: { open } } })!()).toBe("/a/b");
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ directory: true }));
    const invoke = vi.fn(async () => null);
    expect(await nativeFolderPicker({ __TAURI__: { core: { invoke } } })!()).toBeNull();
    expect(invoke).toHaveBeenCalledWith("plugin:dialog|open", { options: expect.objectContaining({ directory: true }) });
  });

  it("the API client posts JSON and turns a refusal into its sentence", async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const answers = [
      new Response(JSON.stringify({ editorUrl: "http://127.0.0.1:9/" })),
      new Response(JSON.stringify({ error: NOT_A_PROJECT }), { status: 422 }),
      new Response(JSON.stringify({ error: NOT_A_PROJECT, askUrl: true }), { status: 422 }),
      new Response("oops", { status: 500 }),
    ];
    const api = createLauncherApi("", async (url, init) => {
      calls.push([String(url), init]);
      return answers.shift()!;
    });
    expect(await api.open("/p", "http://localhost:5173")).toEqual({ editorUrl: "http://127.0.0.1:9/" });
    expect(calls[0]![0]).toBe("/api/launcher/open");
    expect(calls[0]![1]).toMatchObject({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "/p", url: "http://localhost:5173" }),
    });
    // A plain 422 is a LauncherApiError; one with `askUrl` is an AskUrlError (#1423).
    await expect(
      api.open("/tmp/notes").catch((e: unknown) => [e instanceof AskUrlError, (e as LauncherApiError).status, (e as Error).message]),
    ).resolves.toEqual([false, 422, NOT_A_PROJECT]);
    await expect(
      api.open("/tmp/notes").catch((e: unknown) => [e instanceof AskUrlError, (e as LauncherApiError).status, (e as Error).message]),
    ).resolves.toEqual([true, 422, NOT_A_PROJECT]);
    await expect(api.get("/api/launcher/health")).rejects.toMatchObject({ status: 500, message: expect.stringContaining("500") });
    const down = createLauncherApi("", () => Promise.reject(new TypeError("fetch failed")));
    await expect(down.get("/api/launcher/health")).rejects.toMatchObject({ status: 0, message: NO_ANSWER });
  });
});
