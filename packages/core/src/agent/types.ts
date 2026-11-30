// moved to @inspa/agents (#200, part 2): the adapter interface (src/adapter.ts) and the planner requests
// (src/plan-requests.ts). Core's agent modules keep importing "./types.js"; part 3 drops this file once they import
// @inspa/agents themselves.
export * from "@inspa/agents";
