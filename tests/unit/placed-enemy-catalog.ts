// Test-only legacy catalog used by view/persistence tests that need stable actor ids.
// Production scene content is intentionally empty of ordinary enemies; these fixtures
// exercise the same runtime with explicit placements without changing that contract.

import type { SceneCatalog } from '../../engine/core/scene.js';
import { WORLD_SCENE_CATALOG } from '../../game/content/scenes.js';

export function placedEnemyCatalog(): SceneCatalog {
  return {
    ...WORLD_SCENE_CATALOG,
    scenes: WORLD_SCENE_CATALOG.scenes.map((scene) => {
      if (scene.id === 'training') {
        return {
          ...scene,
          actors: [
            { id: 'training_dummy_0', defId: 'training_dummy', pos: { x: -6, y: 7 } },
            { id: 'training_dummy_1', defId: 'training_dummy', pos: { x: 0, y: 7 } },
            { id: 'training_dummy_2', defId: 'training_dummy', pos: { x: 6, y: 7 } },
          ],
        };
      }
      if (scene.id === 'trial') {
        return {
          ...scene,
          actors: [
            { id: 'trial_guard_0', defId: 'trial_guard', pos: { x: 12, y: -6 } },
            { id: 'trial_guard_1', defId: 'trial_quadruped', pos: { x: 12, y: 6 } },
            { id: 'trial_guard_2', defId: 'trial_biped', pos: { x: 0, y: -9 } },
          ],
        };
      }
      if (scene.id === 'manual') {
        return {
          ...scene,
          actors: [
            { id: 'manual_dummy_0', defId: 'training_dummy', pos: { x: -5, y: 0 } },
            { id: 'manual_legacy_dummy_0', defId: 'dummy', pos: { x: -5, y: -3 } },
            { id: 'manual_guard_0', defId: 'trial_guard', pos: { x: 0, y: 0 } },
            { id: 'manual_biped_0', defId: 'trial_biped', pos: { x: 5, y: 0 } },
            { id: 'manual_quadruped_0', defId: 'trial_quadruped', pos: { x: -5, y: 5 } },
            { id: 'manual_flyer_0', defId: 'trial_flyer', pos: { x: 0, y: 5 } },
            { id: 'manual_crawler_0', defId: 'trial_crawler', pos: { x: 5, y: 5 } },
            { id: 'manual_boss_0', defId: 'warden', pos: { x: 22, y: -10 } },
          ],
        };
      }
      return scene;
    }),
  };
}
