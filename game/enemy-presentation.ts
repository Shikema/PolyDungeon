// Presentation-only enemy ability language and motion metadata.
// Combat definitions remain authoritative; this module only translates them for views.

import type { Actor } from '../engine/sim/actor.js';
import type {
  AbilityDef,
  ActorDef,
  BossPatternDef,
  BossPatternStage,
  DefinitionSet,
  SummonSpec,
  StatusDef,
} from '../engine/core/definitions.js';
import type { EnemyProceduralMesh } from '../engine/core/assembly.js';

export type EnemyAbilityVisualKind = 'melee' | 'projectile' | 'area' | 'support' | 'summon' | 'control' | 'basic';

export interface EnemyAbilityCue {
  /** Stable view identifier. Pattern cues use the pattern id; ability cues use the ability id. */
  id: string;
  /** Underlying combat id when this cue represents an ability or pattern hit. */
  abilityId?: string;
  /** Pattern identity lets the active boss beat win even when several beats share a hit id. */
  patternId?: string;
  color: number;
  shape: EnemyProceduralMesh;
  kind: EnemyAbilityVisualKind;
  animationId: string;
}

export interface EnemyMotionCue {
  speed: number;
  direction: { x: number; y: number };
}

export interface EnemyPresentation {
  /** Active/current ability first; remaining cues retain deterministic content order. */
  abilities: EnemyAbilityCue[];
  /** Defined only while a real active cast/pattern matches this kit. */
  activeCue?: EnemyAbilityCue;
  motion: EnemyMotionCue;
}

export interface EnemyPresentationOptions {
  /** Explicit scene allow-list; null means every registered pattern. */
  patternIds?: readonly string[] | null;
  activePatternId?: string;
  activeAbilityId?: string;
  activeStageIndex?: number;
}

/** Keep the active cue and rotate the remaining compact kit for large boss kits. */
export function visibleEnemyAbilityCues(
  cues: readonly EnemyAbilityCue[] | undefined,
  options: { activeCueId?: string; activePatternId?: string; activeAbilityId?: string; timeMs?: number; limit?: number } = {},
): EnemyAbilityCue[] {
  if (!cues?.length) return [];
  const limit = Math.max(1, options.limit ?? 4);
  let activeIndex = options.activeCueId === undefined
    ? -1
    : cues.findIndex((cue) => cue.id === options.activeCueId);
  if (activeIndex < 0) {
    const activePatternIndex = options.activePatternId === undefined
      ? -1
      : cues.findIndex((cue) => cue.patternId === options.activePatternId);
    const activeAbilityIndex = options.activeAbilityId === undefined
      ? -1
      : cues.findIndex((cue) => cue.abilityId === options.activeAbilityId);
    activeIndex = activePatternIndex >= 0 ? activePatternIndex : activeAbilityIndex;
  }
  const active = activeIndex >= 0 ? cues[activeIndex] : undefined;
  if (cues.length <= limit) {
    return active ? [active, ...cues.filter((_, index) => index !== activeIndex)] : [...cues];
  }
  const rest = cues.filter((_, index) => index !== activeIndex);
  const offset = Math.floor(Math.max(0, options.timeMs ?? 0) / 3000) % Math.max(1, rest.length);
  const rotated = rest.length ? [...rest.slice(offset), ...rest.slice(0, offset)] : [];
  return [active, ...rotated].filter((cue): cue is EnemyAbilityCue => cue !== undefined).slice(0, limit);
}

const CONTROL_STATUSES = new Set(['rooted', 'frozen', 'taunted', 'webbed', 'stunned']);

function shapeForKind(kind: EnemyAbilityVisualKind): EnemyProceduralMesh {
  switch (kind) {
    case 'melee': return 'shard';
    case 'projectile': return 'wing';
    case 'area':
    case 'support': return 'shell';
    case 'summon':
    case 'basic': return 'faceted';
    case 'control': return 'capsule';
  }
}

function isSupport(ability: AbilityDef): boolean {
  return (ability.healAmount ?? 0) > 0
    || (ability.cleanseStatusIds?.length ?? 0) > 0
    || (ability.baseAmount === 0 && (
      (ability.selfStatusIds?.length ?? 0) > 0 || ability.supportTargeting !== undefined
    ));
}

function kindForAbility(ability: AbilityDef): EnemyAbilityVisualKind {
  if (ability.summon?.length) return 'summon';
  if (isSupport(ability)) return 'support';
  if (ability.pull || ability.appliesStatusIds?.some((id) => CONTROL_STATUSES.has(id))) return 'control';
  if (ability.attackType === 'projectile') return 'projectile';
  if ((ability.areaRadius ?? 0) > 0 || ability.targeting === 'point' || ability.areaOrigin === 'caster') return 'area';
  if (ability.attackType === 'melee') return 'melee';
  return 'basic';
}

function colorForAbility(ability: AbilityDef): number {
  const kind = kindForAbility(ability);
  if (kind === 'support') return 0x4ade80;
  if (kind === 'summon') return 0xc084fc;
  if (kind === 'control') return 0x38bdf8;
  if (ability.element === 'ice') return 0x67e8f9;
  if (ability.element === 'fire') return 0xf97316;
  if (ability.element === 'lightning') return 0xfde047;
  if (ability.element === 'void' || ability.damageType === 'cursed') return 0xa855f7;
  if (ability.damageType === 'holy') return 0xfef08a;
  if (ability.damageType === 'physical') return 0xef4444;
  if (ability.damageType === 'magical') return 0x38bdf8;
  if (ability.damageType === 'pure') return 0xf8fafc;
  return 0x94a3b8;
}

function cueForAbility(ability: AbilityDef | undefined, fallbackId: string): EnemyAbilityCue {
  if (!ability) return { id: fallbackId, color: 0x94a3b8, shape: 'faceted', kind: 'basic', animationId: fallbackId };
  const kind = kindForAbility(ability);
  return {
    id: ability.id,
    abilityId: ability.id,
    color: colorForAbility(ability),
    shape: shapeForKind(kind),
    kind,
    animationId: ability.animationId ?? `enemy_${ability.id}`,
  };
}

function behaviorCue(def: ActorDef, ability: AbilityDef | undefined, fallbackId: string): EnemyAbilityCue {
  const cue = cueForAbility(ability, fallbackId);
  if (def.kind === 'minion' && cue.kind === 'basic') {
    return { ...cue, kind: 'melee', shape: 'shard' };
  }
  if ((def.kind === 'hazard' || def.kind === 'deployable') && cue.kind === 'basic') {
    const kind: EnemyAbilityVisualKind = def.summonBehavior?.knockback ? 'control' : 'area';
    return { ...cue, kind, shape: shapeForKind(kind) };
  }
  return cue;
}

function statusCue(status: StatusDef | undefined, fallbackId: string): EnemyAbilityCue {
  const kind = status?.kind;
  const color = kind === 'burn' ? 0xf97316
    : kind === 'slow' || kind === 'stun' ? 0x38bdf8
      : kind === 'curse' || kind === 'poison' ? 0xa855f7
        : 0x4ade80;
  return {
    id: fallbackId,
    abilityId: status?.id,
    color,
    shape: kind === 'stun' || kind === 'slow' ? 'capsule' : 'shell',
    kind: kind === 'stun' || kind === 'slow' ? 'control' : 'support',
    animationId: `status_${fallbackId}`,
  };
}

function patternBeats(pattern: BossPatternDef): Array<Partial<BossPatternStage> & { abilityId?: string }> {
  if (pattern.stages?.length) return pattern.stages;
  return [{
    abilityId: pattern.abilityId,
    dangerArea: pattern.dangerArea,
    dangerAreas: pattern.dangerAreas,
    summon: pattern.summon,
    pull: pattern.pull,
  }];
}

function patternKind(pattern: BossPatternDef, beat: Partial<BossPatternStage>, ability: AbilityDef | undefined): EnemyAbilityVisualKind {
  if (beat.pull || pattern.pull) return 'control';
  const shape = beat.dangerArea?.shape ?? beat.dangerAreas?.[0]?.shape ?? pattern.dangerArea?.shape ?? pattern.dangerAreas?.[0]?.shape;
  if (shape === 'cone') return 'melee';
  if (shape === 'line' || shape === 'aabb' || shape === 'bar') return 'projectile';
  if (shape !== undefined) return 'area';
  if (ability) return kindForAbility(ability);
  if (beat.summon?.length || pattern.summon?.length) return 'summon';
  return 'basic';
}

function patternCue(
  pattern: BossPatternDef,
  defs: DefinitionSet,
  stageIndex = 0,
): EnemyAbilityCue {
  const beats = patternBeats(pattern);
  const beat = beats[Math.max(0, Math.min(beats.length - 1, stageIndex))] ?? beats[0];
  const abilityId = beat?.abilityId ?? pattern.abilityId;
  const ability = abilityId ? defs.abilities.tryGet(abilityId) : undefined;
  const kind = patternKind(pattern, beat ?? {}, ability);
  const color = ability ? colorForAbility(ability) : kind === 'projectile' ? 0xfde047 : kind === 'melee' ? 0xef4444 : kind === 'control' ? 0x38bdf8 : 0xa855f7;
  return {
    id: pattern.id,
    ...(abilityId ? { abilityId } : {}),
    patternId: pattern.id,
    color,
    shape: shapeForKind(kind),
    kind,
    animationId: pattern.id,
  };
}

function summonCue(spec: SummonSpec, defs: DefinitionSet): EnemyAbilityCue | undefined {
  const def = defs.actors.tryGet(spec.defId);
  const behavior = def?.summonBehavior;
  const ability = behavior?.abilityId ? defs.abilities.tryGet(behavior.abilityId) : undefined;
  if (ability) {
    return { ...cueForAbility(ability, ability.id), id: `summon_${spec.defId}`, kind: 'summon', color: 0xc084fc, shape: 'faceted' };
  }
  if (behavior?.statusId) {
    return { ...statusCue(defs.statuses.tryGet(behavior.statusId), behavior.statusId), id: `summon_${spec.defId}`, kind: 'summon', color: 0xc084fc, shape: 'faceted' };
  }
  return {
    id: `summon_${spec.defId}`,
    color: 0xc084fc,
    shape: 'faceted',
    kind: 'summon',
    animationId: `summon_${spec.defId}`,
  };
}

function addCue(cues: EnemyAbilityCue[], cue: EnemyAbilityCue): void {
  if (!cues.some((existing) => existing.id === cue.id)) cues.push(cue);
}

function hslToHex(hue: number, saturation: number, lightness: number): number {
  const s = saturation / 100;
  const l = lightness / 100;
  const k = (n: number) => (n + hue / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const color = (k(n) - 3 + 9) % 12 - 1;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(color - 3, 9 - color, 1))));
  };
  return (channel(0) << 16) | (channel(8) << 8) | channel(4);
}

// Large kits need more than the base element palette when many abilities share a category.
const DISAMBIGUATION_COLORS = Array.from({ length: 48 }, (_, index) => hslToHex(
  (index * 137.508) % 360,
  65 + (index % 2) * 15,
  48 + (index % 4) * 7,
));

function colorHash(id: string): number {
  let hash = 2166136261;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Keep same-kind abilities distinguishable when their combat metadata shares a color. */
function disambiguateCueColors(cues: EnemyAbilityCue[]): void {
  const used = new Set<number>();
  for (const cue of cues) {
    let color = cue.color;
    if (used.has(color)) {
      const start = colorHash(cue.id) % DISAMBIGUATION_COLORS.length;
      for (let offset = 0; offset < DISAMBIGUATION_COLORS.length; offset += 1) {
        const candidate = DISAMBIGUATION_COLORS[(start + offset) % DISAMBIGUATION_COLORS.length];
        if (!used.has(candidate)) {
          color = candidate;
          break;
        }
      }
    }
    cue.color = color;
    used.add(color);
  }
}

function genericCue(actor: Actor, def: ActorDef | undefined): EnemyAbilityCue {
  const color = actor.kind === 'boss' ? 0xa855f7
    : actor.kind === 'elite' ? 0xf59e0b
      : actor.kind === 'minion' ? 0xf97316
        : actor.kind === 'hazard' ? 0x84cc16
          : actor.kind === 'deployable' ? 0x38bdf8
            : 0xef4444;
  const id = def?.id ?? actor.defId;
  return { id, color, shape: 'faceted', kind: 'basic', animationId: id };
}

/**
 * Build a renderer-neutral ability/motion cue for any enemy actor.
 * Ability-only AI, pattern AI, summons and generic enemies all use the same path.
 */
export function enemyPresentation(
  actor: Actor,
  def: ActorDef | undefined,
  defs: DefinitionSet,
  options: EnemyPresentationOptions = {},
): EnemyPresentation | undefined {
  if (actor.team !== 'enemy') return undefined;
  const cues: EnemyAbilityCue[] = [];
  for (const id of def?.abilityIds ?? []) {
    const ability = defs.abilities.tryGet(id);
    addCue(cues, cueForAbility(ability, id));
    for (const spec of ability?.summon ?? []) {
      const cue = summonCue(spec, defs);
      if (cue) addCue(cues, cue);
    }
  }

  const behavior = def?.summonBehavior;
  if (behavior?.abilityId) {
    const ability = defs.abilities.tryGet(behavior.abilityId);
    addCue(cues, def ? behaviorCue(def, ability, behavior.abilityId) : cueForAbility(ability, behavior.abilityId));
  } else if (behavior?.statusId) addCue(cues, statusCue(defs.statuses.tryGet(behavior.statusId), behavior.statusId));
  if (def?.enemyKit?.bossSummons) {
    addCue(cues, {
      id: 'boss_summons', color: 0xc084fc, shape: 'faceted', kind: 'summon', animationId: 'boss_summons',
    });
  }

  const patternIds = options.patternIds === null
    ? defs.bossPatterns.ids()
    : options.patternIds !== undefined
      ? options.patternIds
      : def?.ai?.patternPool === 'boss'
        ? undefined
        : def?.ai?.patternIds;
  for (const id of patternIds ?? []) {
    const pattern = defs.bossPatterns.tryGet(id);
    if (!pattern) continue;
    addCue(cues, patternCue(pattern, defs, options.activePatternId === id ? options.activeStageIndex ?? 0 : 0));
    for (const beat of patternBeats(pattern)) {
      for (const spec of beat.summon ?? []) {
        const cue = summonCue(spec, defs);
        if (cue) addCue(cues, cue);
      }
    }
  }
  if (cues.length === 0) addCue(cues, genericCue(actor, def));
  disambiguateCueColors(cues);

  const activePatternId = options.activePatternId ?? actor.components.castControl?.patternId;
  const activePattern = activePatternId ? defs.bossPatterns.tryGet(activePatternId) : undefined;
  const activeAbilityId = options.activeAbilityId
    ?? actor.components.abilities?.cast?.abilityId
    ?? activePattern?.abilityId
    ?? activePattern?.stages?.[options.activeStageIndex ?? 0]?.abilityId;
  const activePatternIndex = activePatternId === undefined
    ? -1
    : cues.findIndex((cue) => cue.patternId === activePatternId);
  const activeAbilityIndex = activeAbilityId === undefined
    ? -1
    : cues.findIndex((cue) => cue.abilityId === activeAbilityId);
  const activeIndex = activePatternIndex >= 0 ? activePatternIndex : activeAbilityIndex;
  const activeCue = activeIndex >= 0 ? cues[activeIndex] : undefined;
  if (activeIndex > 0) cues.unshift(...cues.splice(activeIndex, 1));

  const speed = Math.hypot(actor.vel.x, actor.vel.y);
  const direction = speed > 1e-6 ? { x: actor.vel.x / speed, y: actor.vel.y / speed } : { x: 0, y: 0 };
  return { abilities: cues, activeCue, motion: { speed, direction } };
}
