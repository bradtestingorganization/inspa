/** One cleanup for every way the CLI ends while its dev server runs (#1568, #1447). */
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { EXIT_SIGNALS, killOnExit, onExitSignal, type ExitHost } from "./cleanup.js";

function fakeProcess() {
  const host = new EventEmitter() as EventEmitter & ExitHost & { exits: number[] };
  host.exits = [];
  host.exit = (code?: number) => void host.exits.push(code ?? 0);
  return host;
}

describe("killOnExit", () => {
  it.each([
    ["SIGHUP", 129],
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)("on %s with no handler of the command's own: kills what was started and exits %i", (signal, code) => {
    const host = fakeProcess();
    const killed: string[] = [];
    killOnExit(() => killed.push("a"), host);
    killOnExit(() => killed.push("b"), host);
    host.emit(signal);
    expect(killed).toEqual(["a", "b"]);
    expect(host.exits).toEqual([code]);
  });

  it("leaves the stopping to the command when it handles the signal itself, and still kills on exit", () => {
    const host = fakeProcess();
    const killed: string[] = [];
    killOnExit(() => killed.push("server"), host);
    let handled = 0;
    const off = onExitSignal(() => handled++, host);
    host.emit("SIGHUP");
    expect(handled).toBe(1);
    expect(killed).toEqual([]);
    expect(host.exits).toEqual([]);
    off();
    host.emit("exit");
    expect(killed).toEqual(["server"]);
  });

  it("forgets a server that was stopped, and removes its listeners with the last one", () => {
    const host = fakeProcess();
    const killed: string[] = [];
    const forgetA = killOnExit(() => killed.push("a"), host);
    const forgetB = killOnExit(() => killed.push("b"), host);
    forgetA();
    host.emit("exit");
    expect(killed).toEqual(["b"]);
    forgetB();
    forgetB();
    for (const event of ["exit", ...EXIT_SIGNALS]) expect(host.listenerCount(event)).toBe(0);
    host.emit("SIGHUP");
    expect(host.exits).toEqual([]);
  });

  it("one kill that throws does not stop the others", () => {
    const host = fakeProcess();
    const killed: string[] = [];
    killOnExit(() => {
      throw new Error("ESRCH");
    }, host);
    killOnExit(() => killed.push("b"), host);
    host.emit("SIGTERM");
    expect(killed).toEqual(["b"]);
    expect(host.exits).toEqual([143]);
  });
});

describe("onExitSignal", () => {
  it("covers Ctrl+C, kill and a closed terminal", () => {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) expect(EXIT_SIGNALS).toContain(signal);
    const host = fakeProcess();
    const seen: string[] = [];
    const off = onExitSignal((signal) => seen.push(signal), host);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) host.emit(signal);
    expect(seen).toEqual(["SIGINT", "SIGTERM", "SIGHUP"]);
    off();
    host.emit("SIGHUP");
    expect(seen).toHaveLength(3);
  });
});
