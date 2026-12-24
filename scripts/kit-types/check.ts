// @inspa/kit's hand-written .d.ts files checked against their .js (#514). The kit ships plain ESM with JSDoc types and
// no build step; consumers get the types from motion.d.ts (kit's package.json `exports`), which nothing compared with the code before. `npm run typecheck:kit` (part of `typecheck:built`) first
// emits declarations from the .js themselves (tsconfig.emit.json: allowJs + checkJs, into
// node_modules/.cache/kit-types), then typechecks this file: every export of each hand-written module must exist in
// the generated one and the other way round, and each pair of types must be assignable both ways. A .d.ts that drifts
// from its .js (a renamed or missing export, a changed parameter or return type, a widened constant) fails here and
// the error names the export.
import type * as motionDts from "@inspa/kit/motion";
import type * as motionJs from "../../node_modules/.cache/kit-types/motion.js";

/** `any` is assignable both ways to everything, so an export typed `any` on either side would pass unchecked. */
type IsAny<T> = 0 extends 1 & T ? true : false;
/** For each export of either side: true when both have it and its two types are assignable both ways. */
type Same<Dts, Js> = {
  [K in keyof Dts | keyof Js]: K extends keyof Dts
    ? K extends keyof Js
      ? IsAny<Dts[K]> extends true
        ? "the .d.ts says any"
        : IsAny<Js[K]> extends true
          ? "the .js is untyped (any): add JSDoc"
          : [Dts[K]] extends [Js[K]]
            ? [Js[K]] extends [Dts[K]]
              ? true
              : "the .js type is not assignable to the .d.ts type"
            : "the .d.ts type is not assignable to the .js type"
      : "missing from the .js"
    : "missing from the .d.ts";
};
/** Accepts only a `Same` whose every export is true; a mismatch is a type error naming the export and why. */
declare function check<T extends { [K in keyof T]: true }>(): void;

check<Same<typeof motionDts, typeof motionJs>>();
