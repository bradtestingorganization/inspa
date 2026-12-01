// moved to @inspa/agents (#200, part 2): `ask_designer` for Claude Code (src/claude-ask.ts). claude.ts keeps
// importing "./claude-ask.js"; part 3 drops this file once it imports @inspa/agents itself.
export { ASK_TOOL, askServer, type AskSdk } from "@inspa/agents";
