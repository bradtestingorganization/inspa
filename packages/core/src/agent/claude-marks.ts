// moved to @inspa/agents (#200, part 2): the marks of a Claude run's start (src/claude-marks.ts). claude.ts and
// claude-warm.ts keep importing "./claude-marks.js"; part 3 drops this file once they import @inspa/agents themselves.
export { contextOf, shortSession, StartMarks, type StartMarksOptions } from "@inspa/agents";
