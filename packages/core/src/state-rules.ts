// moved to @inspa/agents (#200, part 2): the state-rule writer (src/state-rules.ts) the fake agent calls. Core's
// index and fake.ts keep importing "./state-rules.js"; part 3 drops this file once they import @inspa/agents themselves.
export { applyStateRule, restSelector, setDeclarations, stateSelector, stateSuffix } from "@inspa/agents";
