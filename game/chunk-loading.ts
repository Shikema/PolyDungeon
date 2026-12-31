// Camera-aware chunk coverage for canonical and run-room chunk maps.
// This module is pure: it computes a loading radius, never actor or renderer state.

import { cameraGroundReach } from './render/camera-settings.js';

/** Minimum fallback coverage; camera zoom can request a larger neighbourhood. */
export const MAP_LOAD_RADIUS = 5;

/**
 * Return enough whole chunks to cover the big-map follow camera's ground view.
 * The minimum keeps ordinary sessions covered; portrait and zoomed-out views
 * request additional chunks as needed.
 */
export function mapLoadRadiusForCamera(distance: number, aspect: number, chunkSize: number): number {
  if (!Number.isFinite(chunkSize) || chunkSize <= 0) throw new Error('chunk loading requires a positive chunk size');
  const reach = cameraGroundReach(distance, aspect);
  return Math.max(MAP_LOAD_RADIUS, Math.ceil(Math.max(reach.vertical, reach.horizontal) / chunkSize));
}
