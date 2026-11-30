/**
 * The editor's pure rules, with no React and no styles, for the classic canvas the editor is folded into (#312):
 * `@inspa/editor/pure`. The camera's range, presets and bounds, the grid, the level of detail and the minimap's map
 * (master doc › E03 SH-1 to SH-5), so the classic canvas moves, steps and fits the way this one does.
 */
export {
  boundCamera,
  CAMERA_MAX_ZOOM,
  CAMERA_MIN_ZOOM,
  clampCameraZoom,
  easeCamera,
  gridSpacing,
  readoutStep,
  stepZoom,
  ZOOM_PRESETS,
} from "./camera.js";
export { centreOn, clipToMap, fromMap, isMinimapKey, MAP_H, MAP_INNER, MAP_W, mapFit, panByMap, toMap, viewBoxOf, type MapFit } from "./map-geometry.js";
export {
  BLOCK_BELOW,
  CROSSFADE_MS,
  inReach,
  KEEP_ALIVE_MS,
  LIVE_FROM,
  MAX_LIVE,
  MAX_WARM,
  showSkeleton,
  SKELETON_MS,
  zoomTier,
  type Detail,
} from "./lod.js";
export { cameraRect, planDetail, type LodFrame, type LodInput, type LodPlan } from "./lod.js";
export { FAINT, layoutConnectors, STRAIGHT_BELOW_ZOOM, type ConnectorInput, type ConnectorLayout } from "./flow/connectors.js";
export { arrangeByFlow, COL_GAP, flowOrder, ROW_GAP, type ArrangeFrame, type ArrangeLink } from "./flow/arrange.js";
