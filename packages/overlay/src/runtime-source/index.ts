/**
 * Runtime source (#1419): stamp the DOM with `data-inspa-src` / `-component` / `-usage` from
 * what the framework knows at run time, for apps that don't run the build plugin.
 * Installed by ../features/runtime-source.ts (#1420), which decides when a page needs it.
 */
export { findReactFiber, reactMajor } from "./detect.js";
export { type FiberLike, type ReadHints } from "./fibers.js";
export { hashSource, MARK_LENGTH, sourceMark, type SourceMark } from "./hash.js";
export { marksOf } from "./marks.js";
export { createReact18Reader } from "./react18.js";
export { createSourceVersions, revsOf, setSourceVersions, sourceVersionsOf, type SourceVersions } from "./versions.js";
export { fileBaseName, outsideFile, relativeToRoot, type OutsideFile } from "./paths.js";
export { notePlacement, placementOf, whyNotSelectable, type Placement } from "./placed.js";
export { isOutsideStamp, pluginUsageReader } from "./plugin-usage.js";
export { hostBetween, nearestUsage, sameInstance } from "./usage.js";
export { react18Reader, sourceOfFiber } from "./react18.js";
export { DEFAULT_READERS, installRuntimeStamper, type RuntimeStamper, type RuntimeStamperOptions } from "./stamper.js";
export { installCapture, type Capture, type CapturedCall } from "./react19/capture.js";
export { createMapLoader, loadMapFor, type MapLoader } from "./react19/maps.js";
export { createReact19Reader, react19Reader } from "./react19/reader.js";
export { decodeSourceMap, originalPosition, type DecodedSourceMap, type OriginalPosition } from "./react19/sourcemap.js";
export { frameOfStack, type JsxFrame, type StackFrame } from "./react19/stack.js";
export { formatLocation, MISS_REASONS, type DefinedIn, type MissReason, type NoUsage, type RuntimeSource, type SourceLocation, type SourceReader, type StaleSource, type UnstampedCounts, type UsageMemo, type UsageSource } from "./types.js";
