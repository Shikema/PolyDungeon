// Presentation-only procedural geometry for enemy assemblies.
// The engine/content contracts stay renderer-neutral; this module owns Three.js objects.

import * as THREE from 'three';
import type { EnemyProceduralMesh } from '../../engine/core/assembly.js';

/** Center and normalize a geometry to the same unit bounds as the primitive pools. */
function unitGeometry(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (!box) throw new Error('procedural mesh has no bounding box');
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  geometry.translate(-center.x, -center.y, -center.z);
  if (size.x <= 0 || size.y <= 0 || size.z <= 0) {
    geometry.dispose();
    throw new Error('procedural mesh has an empty bounding box');
  }
  geometry.scale(1 / size.x, 1 / size.y, 1 / size.z);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/** A swept, tapered wing in the local X/Z plane with thickness on Y. */
function wingGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.5, -0.18);
  shape.lineTo(0.5, 0);
  shape.lineTo(0.1, 0.45);
  shape.lineTo(-0.5, 0.18);
  shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 1,
    steps: 1,
    bevelEnabled: false,
  });
  // ExtrudeGeometry is authored in XY with depth on Z. Rotate it so the
  // renderer's existing (world X, world Y, height Z) instance mapping applies.
  geometry.rotateX(Math.PI / 2);
  return unitGeometry(geometry);
}

/**
 * Build one cached geometry for a data-only procedural mesh identifier.
 * The returned geometry is centered and has unit extents; callers dispose it.
 */
export function createProceduralMeshGeometry(mesh: EnemyProceduralMesh): THREE.BufferGeometry {
  switch (mesh) {
    case 'capsule':
      return unitGeometry(new THREE.CapsuleGeometry(0.5, 0.5, 4, 12));
    case 'faceted':
      return unitGeometry(new THREE.IcosahedronGeometry(0.5, 1));
    case 'wing':
      return wingGeometry();
    case 'shell':
      return unitGeometry(new THREE.SphereGeometry(
        0.5, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2,
      ));
    case 'shard':
      return unitGeometry(new THREE.OctahedronGeometry(0.5, 0));
    default:
      throw new Error(`unknown procedural mesh '${String(mesh)}'`);
  }
}
