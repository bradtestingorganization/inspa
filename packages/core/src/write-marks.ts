// moved to @inspa/agents (#200, part 2): inspa's own writes, marked where they happen (src/write-marks.ts), which the
// atomic writer sets. Core's callers keep importing "./write-marks.js"; part 3 drops this file once they import
// @inspa/agents themselves.
export { clearInspaWrites, inspaWroteAt, markInspaWrite, MAX_WRITE_MARKS, WRITE_MARK_TTL_MS } from "@inspa/agents";
