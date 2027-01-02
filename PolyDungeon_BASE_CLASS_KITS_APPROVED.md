# Base-class kits — approved design record (2026-12-30)

This document records the approved base-class ideas separately from the frozen
16-kit / 64-binding subclass roster. The four existing basic attacks remain separate.
All abilities below are automatic: there are no new buttons, hotkeys, or directional
inputs. Numeric damage, cooldown, duration, and range values are provisional playtest
balance, not final balance approval.

The implementation sequence is Warrior → Rogue → Mage → Demonologist. A base-kit
loadout is active for a base-class-only hero; explicitly selected subclass kits retain
their existing scheduling and behavior. Base-kit state is serializable and automatic
reactions use the existing ability/combat pipelines.

## Warrior
- `war_base_motion` — **Ритм движения**: while moving, basic cleave cooldown slightly decreases; no damage reduction, low-HP bonus or lifesteal.
- `war_base_turn` — **Разворот**: if an enemy enters melee range from behind, automatically turn and make one cleave; no teleport, stun or forced movement.
- `war_base_reach` — **Дальний замах**: if the nearest visible target is just outside melee range, the next cleave gets slightly increased range for one hit; not a projectile or pierce.
- `war_base_iron_front` — **Железный фронт**: for a short duration, basic cleave hits one additional enemy in the front arc and has slightly faster cooldown; no immunity, teleport or extra pulse sequence.

## Rogue
- `rog_base_combo` — **Комбо**: consecutive hits on one target accumulate combo to a cap; at the cap the next dual slash gets one extra hit, then combo resets; no marks, teleport or lifesteal.
- `rog_base_interrupt` — **Финт**: if an enemy in melee range starts casting, automatically make one dagger hit that interrupts the cast; no root, stun, smoke or untargetable.
- `rog_base_killchain` — **Продолжение комбо**: after a kill with basic dual slash, if another enemy is in melee range, automatically make one dual slash at it; no corpse effects or lifesteal.
- `rog_base_flurry` — **Финальный ритм**: for a short duration, each basic dual slash on the same target gets an extra hit and slightly lower cooldown; no execute, invisibility, teleport or multi-target projectiles.

## Mage
- `mag_base_charge` — **Арканный заряд**: basic-bolt hits accumulate arcane charges to a cap; at the cap the next bolt deals bonus magical damage and refunds part of cooldown; no elemental rotation, curses or lifesteal.
- `mag_base_barrier` — **Арканный барьер**: if an enemy projectile is about to hit the hero, automatically create a small temporary barrier blocking that projectile; no shield, invulnerability or damage.
- `mag_base_reserve` — **Арканный резерв**: when the hero takes damage, preserve one already accumulated arcane charge and make the next bolt slightly faster to recharge; no healing or damage reduction.
- `mag_base_timelock` — **Арканная пауза**: if several enemies are clustered or casting, briefly pause their ability casts/cooldowns; no damage, stun, root, teleport or summon.

## Demonologist
- `dem_base_dread` — **Демонический нажим**: while a casting enemy is nearby, basic demon claw cooldown slightly decreases; no low-HP bonus, healing or Blood Baron attack-speed stacking.
- `dem_base_roar` — **Демонический рёв**: if several enemies are nearby, interrupt their current casts and apply brief fear; fear prevents new casts but does not stun, root or deal damage.
- `dem_base_counter` — **Когти тьмы**: if an enemy misses the hero, automatically make one demon claw hit at it and apply fear; no HP cost, summon or lifesteal.
- `dem_base_chaos` — **Демонический хаос**: for a short duration, basic demon claw hits all enemies in a small front arc and applies fear; no summon, fire trails, HP sacrifice or invulnerability.

## Implementation boundaries

- The approved 64 subclass abilities, their IDs, names, slots, mechanics, triggers,
  targeting, priority, and details are frozen. This document does not redesign them.
- Base-kit passives are persistent rules, not activatable buttons. Short and ultimate
  abilities use the same provisional hero-level tier schedule as subclass kits.
- Combo, arcane charges, one-hit reach/reserve flags, cast control, and projectile
  interception are runtime state/events, not metadata-only placeholders.
- Fear prevents new enemy casts without dealing damage, stunning, rooting, or making
  the hero untargetable. Cast pause delays existing casts/cooldowns rather than dealing
  damage or forcing movement. Interrupt cancels the current cast.
- No base-kit mechanic duplicates subclass marks/traps, smoke/untargetable, elemental
  rotation, healing/cleanse, curses, summons, corpses, fire trails, lifesteal, or
  teleport. Света's bounded resonance/healing scope is unchanged.
