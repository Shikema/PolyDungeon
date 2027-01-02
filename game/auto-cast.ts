// game/auto-cast.ts
// DOM-free compatibility adapter between the legacy automatic slash cooldown and
// the general ability runtime. Slash deliberately has no active ability button:
// this adapter is called by the game loop for passive/auto-cast gameplay. The
// separate movement dodge does not use this adapter.

import type { Actor } from '../engine/sim/actor.js';
import type { DefinitionSet } from '../engine/core/definitions.js';
import type { CombatPipeline } from '../engine/core/combat-contracts.js';
import type { World } from '../engine/sim/world.js';
import { HERO_BASIC_ABILITY_IDS_BY_CLASS } from './content/hero-basic-abilities.js';
import {
  abilityCooldownReadyAt,
  abilityCooldownRemaining,
  clearAbilityCooldown,
  requestAutoCast,
  setAbilityCooldown,
} from '../engine/sim/abilities.js';
import { basicAbilityForClass, consumeBasicCooldownRefund, isBaseKitLoadout } from '../engine/sim/base-kit-rules.js';

export interface AutoCastContext {
  world: World;
  defs: DefinitionSet;
  pipe: CombatPipeline;
  player: Actor;
  /** Legacy mirror retained for save compatibility and perfect-dodge refunds. */
  attackCooldownMs: number;
}

const SLASH_ID = 'slash';
export const ARC_BOLT_ID = 'arc_bolt';
// Only absorbs floating-point drift; real legacy cooldowns of any size are honored.
const CLOCK_EPSILON_MS = 1e-9;

/**
 * Synchronize the legacy remaining-time mirror with the runtime's absolute clock.
 * A substantially larger legacy value is an explicit override (old save, debug or
 * test); ordinary mirror drift is at most one fixed step. The returned value is the
 * cooldown the game loop should observe before requesting an automatic cast.
 */
function syncAutoCastCooldown(ctx: AutoCastContext, abilityId: string): number {
  const now = ctx.world.timeMs;
  const legacy = Math.max(0, ctx.attackCooldownMs);
  const readyAt = abilityCooldownReadyAt(ctx.player, abilityId);
  const runtime = readyAt === undefined ? 0 : Math.max(0, readyAt - now);

  // Base-kit passives and charge refunds change the absolute runtime clock after
  // the legacy mirror was last decremented. Honor that explicit refund once rather
  // than misclassifying it as a larger legacy override and restoring the old timer.
  if (isBaseKitLoadout(ctx.player)
    && abilityId === basicAbilityForClass(ctx.player)
    && consumeBasicCooldownRefund(ctx.player)) {
    ctx.attackCooldownMs = runtime;
    return runtime;
  }

  if (runtime > 0) {
    if (legacy > runtime + CLOCK_EPSILON_MS) {
      setAbilityCooldown(ctx.player, abilityId, now + legacy);
      ctx.attackCooldownMs = legacy;
      return legacy;
    }
    ctx.attackCooldownMs = runtime;
    return runtime;
  }

  // Migrate a legacy-only timer once. Once migrated, the absolute runtime clock is
  // authoritative and the normal per-step mirror update keeps the two in sync.
  if (legacy > CLOCK_EPSILON_MS) {
    setAbilityCooldown(ctx.player, abilityId, now + legacy);
    ctx.attackCooldownMs = legacy;
    return legacy;
  }
  ctx.attackCooldownMs = 0;
  return 0;
}

export function syncSlashAutoCastCooldown(ctx: AutoCastContext): number {
  return syncAutoCastCooldown(ctx, SLASH_ID);
}

/**
 * Automatically cast slash at an already validated target. The caller owns target
 * pool rules (dormant boss, summons, scene targets); this function owns cooldown
 * and the common ability/combat pipeline.
 */
export function autoCastSlash(ctx: AutoCastContext, targetId: string, targetPool?: readonly string[]): boolean {
  const remaining = syncSlashAutoCastCooldown(ctx);
  if (remaining > 0) return false;

  const result = requestAutoCast(ctx.world, ctx.defs, ctx.pipe, ctx.player.id, {
    abilityId: SLASH_ID,
    targetId,
    ...(targetPool !== undefined ? { targetPool: [...targetPool] } : {}),
  });
  ctx.attackCooldownMs = abilityCooldownRemaining(ctx.player, SLASH_ID, ctx.world.timeMs);
  return result.accepted;
}

/** Automatic ranged attack uses its own absolute runtime cooldown, never a UI action. */
export function autoCastArcBolt(ctx: AutoCastContext, targetId: string, targetPool?: readonly string[]): boolean {
  if (abilityCooldownRemaining(ctx.player, ARC_BOLT_ID, ctx.world.timeMs) > 0) return false;
  const result = requestAutoCast(ctx.world, ctx.defs, ctx.pipe, ctx.player.id, {
    abilityId: ARC_BOLT_ID,
    targetId,
    ...(targetPool !== undefined ? { targetPool: [...targetPool] } : {}),
  });
  return result.accepted;
}

/** Current broad class's live basic attack, or undefined for legacy actors. */
export function heroBasicAbilityId(player: Actor): string | undefined {
  const classId = player.components.heroAbilities?.heroClass;
  return classId ? HERO_BASIC_ABILITY_IDS_BY_CLASS[classId] : undefined;
}

/**
 * Automatic class-specific basic attack. Runtime absolute cooldowns are authoritative;
 * the legacy remaining-time mirror is updated only for save/HUD compatibility.
 */
export function autoCastHeroBasic(ctx: AutoCastContext, targetId: string, targetPool?: readonly string[]): boolean {
  const abilityId = heroBasicAbilityId(ctx.player);
  if (!abilityId) return false;
  const remaining = syncAutoCastCooldown(ctx, abilityId);
  if (remaining > 0) return false;
  const result = requestAutoCast(ctx.world, ctx.defs, ctx.pipe, ctx.player.id, {
    abilityId,
    targetId,
    ...(targetPool !== undefined ? { targetPool: [...targetPool] } : {}),
  });
  ctx.attackCooldownMs = abilityCooldownRemaining(ctx.player, abilityId, ctx.world.timeMs);
  return result.accepted;
}

/** Perfect dodge refunds the runtime cooldown; the caller clears its legacy mirror. */
export function refundSlashAutoCast(player: Actor): void {
  clearAbilityCooldown(player, SLASH_ID);
  const heroBasic = heroBasicAbilityId(player);
  if (heroBasic) clearAbilityCooldown(player, heroBasic);
}
