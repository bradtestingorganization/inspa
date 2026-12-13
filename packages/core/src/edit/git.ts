// moved to @inspa/agents (#200, part 2): working-tree snapshots and the repo-paths cache (src/git.ts), which the
// Cursor adapter reads. Core's callers keep importing "./git.js"; part 3 drops this file once they import
// @inspa/agents themselves.
export { diffSnapshots, isGeneratedOutput, repoPaths, snapshotTree, type RepoPaths, type TreeSnapshot } from "@inspa/agents";
