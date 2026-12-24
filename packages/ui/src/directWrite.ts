/** Refusals of the direct write that the agent can still do: the typed request goes to it, with the reason as a note. */
export function directNeedsAgent(reason: string | undefined): boolean {
  return (
    reason === "expression" ||
    reason === "no-classname" ||
    reason === "unsupported" ||
    reason === "not-found" ||
    reason === "not-tailwind" ||
    reason === "no-class" ||
    reason === "no-rule" ||
    reason === "ambiguous" ||
    reason === "shared" ||
    reason === "mismatch" ||
    reason === "unchanged"
  );
}
