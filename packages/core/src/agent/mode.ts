// moved to @inspa/agents (#200, part 2): scoped and open edit modes (src/mode.ts). Core's agent modules and
// edit/groups.ts keep importing "./mode.js"; part 3 drops this file once they import @inspa/agents themselves.
export {
  editModeFor,
  importedStylesheets,
  OPEN_MAX_TURNS,
  PartIncomplete,
  promptNamedFiles,
  runWithModes,
  SCOPED_MAX_TURNS,
  SCOPED_TOOLS,
  scopedFiles,
  scopedInstructions,
  ScopedRunIncomplete,
  WIDENED_NOTE,
  WIDER_MARKER,
  widerInstructions,
  widerReason,
  type ModeAttempt,
  type WiderRetry,
} from "@inspa/agents";
