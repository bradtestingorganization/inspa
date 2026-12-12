// moved to @inspa/agents (#200, part 2): the per-file result cache (src/file-cache.ts) the breakpoint helpers use.
// components.ts and context.ts keep importing "./file-cache.js"; part 3 drops this file once they import @inspa/agents.
export { FileCache, type FileStamp, fileStamp } from "@inspa/agents";
