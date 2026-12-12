// #1178 (V3-01 T-MO-08): a long History mounts its turns a chunk a frame, never all in the open's task.
import { describe, expect, it } from "vitest";
import { FIRST_TURNS, MORE_TURNS, nextTurnLimit, turnsToMount } from "./mount.js";

describe("turnsToMount (#1178)", () => {
  it("draws a short History whole on open", () => {
    expect(turnsToMount(5, FIRST_TURNS)).toBe(5);
    expect(turnsToMount(0, FIRST_TURNS)).toBe(0);
  });

  it("draws the first chunk of a long History on open, then a chunk a frame until every turn is there", () => {
    let limit = FIRST_TURNS;
    const drawn = [turnsToMount(130, limit)];
    while (drawn.at(-1)! < 130) {
      limit = nextTurnLimit(limit);
      drawn.push(turnsToMount(130, limit));
    }
    expect(drawn[0]).toBe(FIRST_TURNS);
    expect(drawn.at(-1)).toBe(130);
    for (let i = 1; i < drawn.length; i++) expect(drawn[i]! - drawn[i - 1]!).toBeLessThanOrEqual(MORE_TURNS);
  });

  it("always draws through the selected turn, even past the chunk", () => {
    expect(turnsToMount(130, FIRST_TURNS, 99)).toBe(100);
    expect(turnsToMount(130, FIRST_TURNS, 3)).toBe(FIRST_TURNS);
    expect(turnsToMount(130, FIRST_TURNS, 129)).toBe(130);
  });
});
