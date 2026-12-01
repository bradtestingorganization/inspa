// moved to @inspa/agents (#200, part 2): the provider-neutral edit prompt (src/prompt.ts) and the prompt lines it builds on
// (src/prompt-parts.ts). Core's adapters keep importing "./prompt.js"; part 3 drops this file once they import @inspa/agents.
export {
  buildEditPrompt,
  describeAlso,
  describeDesignReference,
  describeElementSource,
  describeHistory,
  describeMarks,
  describePart,
  describeScope,
  type EditPromptOptions,
  withoutFigmaMcp,
} from "@inspa/agents";
