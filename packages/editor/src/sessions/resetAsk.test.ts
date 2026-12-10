import { describe, expect, it } from "vitest";
import { resetAsk } from "./resetAsk.js";

const GIT = /\b(commit|branch|PR|pull request|main|merge|push|rebase|diff)\b/i;

describe("resetAsk (SF-7)", () => {
  it("names the destructive verb on its button, never OK, and is a danger ask", () => {
    for (const ship of [true, false]) {
      const a = resetAsk(ship);
      expect(a.action).not.toMatch(/^ok$/i);
      expect(a.danger).toBe(true);
      expect(a.body).toMatch(/History/);
    }
    expect(resetAsk(true).action).toBe("Reset");
    expect(resetAsk(false).action).toBe("Start over");
  });

  it("uses no git words unless I ship code is on", () => {
    const a = resetAsk(false);
    expect(`${a.title} ${a.body} ${a.action}`).not.toMatch(GIT);
    expect(resetAsk(true).title).toBe("Reset this session to main?");
  });
});
