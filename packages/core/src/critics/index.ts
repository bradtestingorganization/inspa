/**
 * Critics (#455): built-in reviewers the check pass (RN-11, #444) runs after every file-writing step. Their input and
 * findings are typed in `@inspa/protocol` (`Critic`, `CriticInput`, `CriticFinding`, `CriticReport`).
 */
export { ACCESSIBILITY_CRITIC_ID, accessibilityCritic, reviewAccessibility } from "./accessibility.js";
export {
  addedUiStrings,
  casingProblems,
  COPY_CRITIC_ID,
  copyCritic,
  parseStyleGuide,
  readStyleGuide,
  reviewCopy,
  STYLE_GUIDE_FILE,
  type CopyScope,
  type StyleRule,
  type UiString,
} from "./copy.js";
export {
  CLOSE_COLOR_DISTANCE,
  createDesignSystemCritic,
  DESIGN_SYSTEM_CRITIC_ID,
  designSystemCritic,
  reviewDesignSystem,
  type DesignSystemCriticOptions,
} from "./design-system.js";
export { blockingFindings, builtinCritics, runCritics, type BuiltinCriticsOptions, type RunCriticsOptions } from "./registry.js";
