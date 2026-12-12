import { describe, expect, it } from "vitest";
import { INSPA_PUBLISHED_COMMAND, inspaCommand, inspaCommandParts } from "./inspa-command.js";

describe("inspaCommand (#1609, ON-7)", () => {
  it("prints the published form with no launcher", () => {
    expect(INSPA_PUBLISHED_COMMAND).toBe("inspa");
    expect(inspaCommand()).toBe("inspa");
    expect(inspaCommand("mcp")).toBe("inspa mcp");
    expect(inspaCommand("check --base HEAD")).toBe("inspa check --base HEAD");
    expect(inspaCommandParts("mcp")).toEqual({ command: "inspa", args: ["mcp"] });
  });

  it("runs Node with the CLI's bin when nothing is on PATH, quoting paths with spaces", () => {
    const launcher = { kind: "node", node: "/opt/node/bin/node", bin: "/Apps/My Inspa/bin/inspa.js" } as const;
    expect(inspaCommandParts("mcp", launcher)).toEqual({ command: "/opt/node/bin/node", args: ["/Apps/My Inspa/bin/inspa.js", "mcp"] });
    expect(inspaCommand("init", launcher)).toBe('/opt/node/bin/node "/Apps/My Inspa/bin/inspa.js" init');
  });
});
