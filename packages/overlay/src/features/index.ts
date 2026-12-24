/**
 * The overlay's self-contained features: one line each. `installOverlay()` (../client.ts)
 * installs every installer exported here (in name order) with the shared `OverlayContext`,
 * adds its `onMessage` handlers to the dispatch table, and calls its `render` / `dispose`.
 *
 * To add a feature, write `./<name>.ts` (see ../features.ts) and add its line below.
 * Only installers may be exported from this file.
 */
export { installDataWorker } from "./data-worker.js";
export { installDraw } from "./draw.js";
export { installFidelity } from "./fidelity.js";
export { installFileDrop } from "./file-drop.js";
export { installFrameError } from "./frame-error.js";
export { installGlint } from "./glint.js";
export { installInspect } from "./inspect.js";
export { installLanded } from "./landed.js";
export { installLinks } from "./links.js";
export { installMotionReplay } from "./motion-replay.js";
export { installProposed } from "./proposed.js";
export { installRedrawn } from "./redrawn.js";
export { installStateRecipe } from "./state-recipe.js";
export { installSelectionProof } from "./selection-proof.js";
