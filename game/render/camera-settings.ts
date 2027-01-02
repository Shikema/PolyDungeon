// Pure camera-distance settings shared by the renderer and browser controls.
// The automatic arena/portrait fit remains separate from the user's distance choice.

export const CAMERA_DISTANCE_MIN = 0.35;
export const CAMERA_DISTANCE_MAX = 3;
export const CAMERA_DISTANCE_DEFAULT = 0.9;
export const CAMERA_DISTANCE_STEP = 0.05;

/** Portrait/fit scale used for chunk coverage; the renderer keeps its existing fit policy. */
export function cameraFitScale(aspect: number): number {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? Math.max(0.1, aspect) : 1;
  const portraitOut = safeAspect < 1 ? Math.min(1.8, Math.max(1, 1.25 / safeAspect)) : 1;
  return 1.15 * portraitOut;
}

/**
 * Conservative ground-plane reach for the big-map follow camera. The coefficients
 * include a small margin over the perspective projection at the supported aspect
 * range; chunk loading uses the larger axis and rounds out to whole chunks.
 */
export function cameraGroundReach(distance: number, aspect: number): { vertical: number; horizontal: number } {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? Math.max(0.1, aspect) : 1;
  const scale = cameraFitScale(safeAspect) * sanitizeCameraDistance(distance);
  return { vertical: 13 * scale, horizontal: 11 * scale * safeAspect };
}

export interface CameraOffset {
  /** Three.js Y offset (height above the floor). */
  height: number;
  /** Three.js Z offset (distance behind the focus in the existing camera angle). */
  back: number;
}

/** Invalid input falls back to the readable default; finite values are clamped. */
export function sanitizeCameraDistance(value: number): number {
  if (!Number.isFinite(value)) return CAMERA_DISTANCE_DEFAULT;
  return Math.min(CAMERA_DISTANCE_MAX, Math.max(CAMERA_DISTANCE_MIN, value));
}

/**
 * Keep the existing perspective angle while scaling its distance.
 * `fitScale` is the automatic scene/portrait framing scale; `distance` is the
 * player-controlled multiplier. The default is deliberately a little closer than
 * the old fixed camera, without changing its orientation.
 */
export function cameraOffset(
  fitScale: number,
  distance: number = CAMERA_DISTANCE_DEFAULT,
): CameraOffset {
  const scale = fitScale * sanitizeCameraDistance(distance);
  return { height: 13 * scale, back: 8.5 * scale };
}
