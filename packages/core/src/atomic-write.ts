// moved to @inspa/agents (#200, part 2): the atomic source write (src/atomic-write.ts), which the fake agent's open
// runs call. Core's callers keep importing "./atomic-write.js"; part 3 drops this file once they import
// @inspa/agents themselves.
export { writeFileAtomic, writeFileAtomicSync } from "@inspa/agents";
