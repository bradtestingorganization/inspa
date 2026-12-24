// Connecting GitHub from Settings and Create PR: Inspa's own sign-in when the build has it, else gh's.
import { describe, expect, it, vi } from "vitest";
import { createGithubAccount } from "./github-account.js";
import type { GithubAuth, GithubStatus } from "./launcher/github-auth.js";

function auth(over: Partial<GithubAuth> = {}) {
  let login: string | null = null;
  let now: GithubStatus = { signedIn: false, login: null, avatarUrl: null, pending: true };
  const made: GithubAuth = {
    configured: true,
    start: async () => ({ userCode: "AB12-CD34", verificationUri: "https://github.com/login/device", expiresIn: 900, interval: 5 }),
    poll: async () => now,
    cancel: vi.fn(),
    logout: () => void (login = null),
    login: () => login,
    token: () => null,
    ...over,
  };
  return {
    auth: made,
    finish(error?: "denied") {
      if (!error) login = "ana";
      now = { ...now, pending: false, signedIn: !error, ...(error ? { error, message: "Sign-in was cancelled on GitHub." } : {}) };
    },
  };
}
const nobody = async () => false;

describe("GitHub on this computer", () => {
  it("connects with a code, then signs out", async () => {
    const own = auth();
    const github = createGithubAccount({ auth: own.auth, gh: nobody, pollMs: 1 });
    expect(await github.state()).toEqual({ state: "signed-out" });
    github.connect();
    await expect.poll(() => github.state()).toEqual({ state: "waiting", code: "AB12-CD34", url: "https://github.com/login/device" });
    own.finish();
    await expect.poll(() => github.state()).toEqual({ state: "connected", login: "ana" });
    expect(github.connecting()).toEqual({ state: "connected" });
    github.signOut();
    expect(await github.state()).toEqual({ state: "signed-out" });
  });

  it("says why it didn't work", async () => {
    const own = auth();
    const github = createGithubAccount({ auth: own.auth, gh: nobody, pollMs: 1 });
    github.connect();
    own.finish("denied");
    await expect.poll(() => github.state()).toEqual({ state: "signed-out", problem: "Sign-in was cancelled on GitHub." });
    const offline = createGithubAccount({ auth: auth({ start: () => Promise.reject(new Error("Can't reach GitHub.")) }).auth, gh: nobody });
    offline.connect();
    await expect.poll(() => offline.state()).toEqual({ state: "signed-out", problem: "Can't reach GitHub." });
  });

  it("cancelled while GitHub is asked for a code: the code is not shown when it comes", async () => {
    let answer = () => {};
    const own = auth();
    const start = () => new Promise<void>((r) => (answer = r)).then(own.auth.start);
    const github = createGithubAccount({ auth: { ...own.auth, start }, gh: nobody, pollMs: 1 });
    github.connect();
    github.cancel();
    answer();
    await new Promise((r) => setTimeout(r, 10));
    expect(await github.state()).toEqual({ state: "signed-out" });
  });

  it("gh that is signed in is connected, with nothing for Inspa to sign out", async () => {
    expect(await createGithubAccount({ auth: auth().auth, gh: async () => true }).state()).toEqual({ state: "connected" });
  });

  it("without a sign-in of its own, gh's is used, and with neither it is missing", async () => {
    const none = auth({ configured: false }).auth;
    let finish = (_: { code: number | null }) => {};
    const github = createGithubAccount({
      auth: none,
      gh: async (args) => args[0] === "--version",
      login: (_cmd, onLine) => {
        onLine("! First copy your one-time code: AB12-CD34");
        onLine("Open this URL to continue in your web browser: https://github.com/login/device");
        return new Promise((r) => (finish = r));
      },
    });
    expect(github.ownSignIn).toBe(false);
    github.connect();
    expect(await github.state()).toEqual({ state: "waiting", code: "AB12-CD34", url: "https://github.com/login/device" });
    finish({ code: 0 });
    await expect.poll(() => github.connecting()).toEqual({ state: "connected" });
    expect(await createGithubAccount({ auth: none, gh: nobody }).state()).toEqual({ state: "missing" });
  });
});
