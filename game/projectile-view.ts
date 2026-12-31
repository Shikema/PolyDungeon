// View-only adapter for transient projectile state. No gameplay mutation happens here.

import type { DefinitionSet } from '../engine/core/definitions.js';
import type { World } from '../engine/sim/world.js';
import type { ViewProjectile } from './view-state.js';

export function projectileViews(world: World, defs?: DefinitionSet): ViewProjectile[] {
  return (world.projectiles ?? []).map((projectile) => ({
    id: projectile.id,
    defId: projectile.defId,
    x: projectile.pos.x,
    y: projectile.pos.y,
    dir: { ...projectile.dir },
    radius: projectile.radius,
    color: defs?.projectiles.tryGet(projectile.defId)?.viewColor ?? 0xf59e0b,
  }));
}
