import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createHeroMetaProfile,
  isHeroKitUnlocked,
  recordHeroAchievement,
} from '../../game/content/hero-classes.js';

test('former default kits require an explicit achievement unlock', () => {
  const profile = createHeroMetaProfile();
  for (const kitId of ['war_berserk', 'rog_assassin', 'mag_elements', 'dem_gate']) {
    assert.equal(isHeroKitUnlocked(profile, kitId), false, kitId);
    const unlocked = recordHeroAchievement(profile, `test-unlock-${kitId}`, kitId);
    assert.equal(isHeroKitUnlocked(unlocked, kitId), true, kitId);
    assert.equal(isHeroKitUnlocked(profile, kitId), false, 'rewarding a copy does not mutate the input profile');
  }
});
