// moved to @inspa/agents (#200, part 2): chain editing's history steps and their byte cap (src/history.ts). Core keeps
// exporting them from here so its callers are unchanged; part 3 drops this file once they import @inspa/agents.
export { capHistory, EditHistory, historyStep, historyStepSize, MAX_HISTORY_BYTES, MAX_HISTORY_STEPS } from "@inspa/agents";
