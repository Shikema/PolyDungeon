// Persistent subclass kill counters. The combat pipeline reports player-side deaths;
// this module owns only meta-profile mutation and storage notification.

import {
  createHeroMetaProfile,
  isHeroKitUnlocked,
  loadHeroMetaProfile,
  normalizeHeroMetaProfile,
  recordHeroAchievement,
  saveHeroMetaProfile,
  type HeroMetaProfile,
} from './content/hero-classes.js';
import {
  subclassUnlockForActorDef,
  type SubclassUnlockRequirement,
} from './content/subclass-unlocks.js';

export interface SubclassKillResult {
  profile: HeroMetaProfile;
  requirement?: SubclassUnlockRequirement;
  /** Counter after this kill, capped at the authored requirement. */
  kills: number;
  /** True only when this kill completed the unlock. */
  newlyUnlocked: boolean;
  /** False for unrelated actors and for kills beyond an already-completed counter. */
  changed: boolean;
}

export function subclassUnlockAchievementId(subclassId: string): string {
  return `subclass-unlock:${subclassId}`;
}

/**
 * Apply one qualifying kill without mutating the input profile. Any of the three
 * authored mobs or its named boss maps to the same subclass counter. Unknown actors are ignored.
 */
export function recordSubclassKill(
  profile: HeroMetaProfile,
  actorDefId: string,
): SubclassKillResult {
  const requirement = subclassUnlockForActorDef(actorDefId);
  if (!requirement) {
    return {
      profile,
      kills: 0,
      newlyUnlocked: false,
      changed: false,
    };
  }
  const next = normalizeHeroMetaProfile(profile);
  const subclassId = requirement.subclassId;
  const before = next.subclassKills[subclassId] ?? 0;
  const wasUnlocked = isHeroKitUnlocked(next, subclassId);
  if (before >= requirement.requiredKills) {
    return { profile: next, requirement, kills: before, newlyUnlocked: false, changed: false };
  }
  const kills = before + 1;
  next.subclassKills[subclassId] = kills;
  const newlyUnlocked = kills >= requirement.requiredKills && !wasUnlocked;
  const withAchievement = newlyUnlocked
    ? recordHeroAchievement(next, subclassUnlockAchievementId(subclassId), subclassId)
    : next;
  return {
    profile: withAchievement,
    requirement,
    kills,
    newlyUnlocked,
    changed: true,
  };
}

export interface HeroUnlockTracker {
  readonly profile: HeroMetaProfile;
  recordKill(actorDefId: string): SubclassKillResult;
}

/**
 * A shared tracker can be passed between room and arena sessions. By default it
 * loads and immediately saves the independent hero-profile storage key.
 */
export function createHeroUnlockTracker(
  profile: HeroMetaProfile = loadHeroMetaProfile(),
  onChange?: (profile: HeroMetaProfile) => void,
): HeroUnlockTracker {
  let current = normalizeHeroMetaProfile(profile);
  const notify = onChange ?? ((next: HeroMetaProfile) => { saveHeroMetaProfile(next); });
  return {
    get profile(): HeroMetaProfile {
      return current;
    },
    recordKill(actorDefId: string): SubclassKillResult {
      const result = recordSubclassKill(current, actorDefId);
      current = result.profile;
      if (result.changed) notify(current);
      return { ...result, profile: current };
    },
  };
}

/** Convenience for callers that only need an empty, non-persisted tracker. */
export function createEmptyHeroUnlockTracker(): HeroUnlockTracker {
  return createHeroUnlockTracker(createHeroMetaProfile(), () => undefined);
}
