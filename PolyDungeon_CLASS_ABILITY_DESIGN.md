# PolyDungeon — 64 automatic class abilities

**Status:** **DESIGN_ONLY** for the 64 subclass abilities, except the bounded Mage and Warrior
vertical slices noted below, 2026-12-30.

This document is a design brief for the later subclass runtime milestone. It does not add
classes, class-bound acquisition, rewards, currencies, controls, or live subclass content
beyond those explicitly bounded slices.
The separate general owned-skill room-clear offer slice is documented in `PolyDungeon_STATUS.md`;
it does not acquire or enable additional player subclass combat beyond the bounded Mage and Warrior slices.

> **Revision note (2026-12-30):** user feedback supersedes parts of this proposal: no teleport on
> Assassin, no unbounded lifesteal/projectile synergy, and boss-only stun immunity/untargetable
> phase. See `PolyDungeon_CLASS_SKILLSETS_DRAFT.md` for the iterative redesign. Other kits remain
> proposals until reviewed; this document is still DESIGN_ONLY outside the bounded Mage and Warrior slices.

> **Bounded runtime exception (2026-12-30):** the selected **Маг → Четыре стихии** slice
> implements only `mag_elements_rotation`, `mag_elements_bolt`, `mag_elements_nova` and
> `mag_elements_convergence` from section 5, with save/load and automatic casting. The
> alternative void-pull/ice-rain/lava-puddle/chain-lightning and steam variants in the
> iterative draft remain DESIGN_ONLY and are not live player content.

> **Warrior runtime exception (2026-12-30):** all four authored Warrior kits — **Берсерк,
> Страж, Палладин, Метатель топоров** — are live as a provisional playtest slice: four persistent
> passives, eight short-cooldown casts and four ultimates, with automatic scheduling, scene target
> pools and v2 save/load. Their numeric values are provisional, not final balance approval. Enemy
> adaptations remain separate and do not approve additional player mechanics.

> **Separate base-attack verification (2026-12-30):** all four authored base automatic attacks now
> have focused gameplay regressions, including attack/cooldown/kill-XP/save-load, scene target pools
> and persisted projectile pools. These regressions do not add subclass abilities or approve balance.

## 1. Agreed structure

- **4 base heroes:** Воин, Вор, Маг, Демонолог.
- **4 subclasses per hero:** 16 subclass kits in total.
- **4 abilities per kit:** 1 persistent passive, 2 short-cooldown automatic abilities,
  and 1 long-cooldown ultimate automatic ability.
- Therefore **4 × 4 × 4 = 64 subclass abilities**: 16 kits × 4 abilities.
- The persistent upgrade pool in section 7 is **separate from the 64** and is not counted
  as additional subclass abilities.
- For Mage, “4 стихий” is interpreted as **one subclass, Четыре стихии**, with a deterministic
  rotation through four elements. The other Mage subclasses are Света, Тьмы and Повелитель духов.

### Class-change rule (proposed runtime contract)

- The kit's **passive remains owned and active after a subclass change**, at its current level.
- Global upgrade passives also remain owned and active after a subclass change.
- The two short abilities and the ultimate are **class-bound**: changing subclass deactivates
  them and installs the new kit's class-bound abilities. Their immutable definitions and authored
  levels are not deleted; their runtime cooldowns are reset on the class-change boundary.
- Passive upgrades have explicit per-upgrade caps. There is no implicit engine-wide stack cap.
- The current 12-owned-skill limit is not sufficient for a large persistent upgrade pool. A later
  runtime must separate persistent upgrade state/capacity from class-bound skill state rather than
  silently raising or bypassing an existing limit.

## 2. Automatic-cast contract

| Slot | Runtime behavior |
|---|---|
| Passive | Always-on rule or explicit automatic passive proc. No button, hotkey, or input action. |
| Short ability | `autoCast` with an authored trigger and a short cooldown. The scheduler chooses the target. |
| Ultimate | `autoCast` with an additional authored condition and a long cooldown. It never becomes a manual button. |

The scheduler must be deterministic: stable ability priority, stable target tie-breaking, and
caller-owned RNG only if a design explicitly needs randomness. Existing movement and dodge controls
are not ability controls. New trigger types, healing, shields, summons, multishot, returning
projectiles, blink/charge, and dynamic procs are runtime extensions, not claims that they already
work. All numeric damage and cooldown values remain for the later balance milestone.

No production class-selection UI, class-bound reward hook, drop, currency, or acquisition economy
is part of this design.

## 3. Воин

### Берсерк — risk/reward damage

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `war_berserk_fury` — Кровавая ярость | Outgoing damage increases as current HP decreases. Always-on while owned; remains after subclass change. |
| Short · auto | `war_berserk_rend` — Рваный удар | When an enemy enters melee range, make a melee hit that applies bleeding damage over time. Short cooldown. |
| Short · auto | `war_berserk_charge` — Рывок ярости | When the nearest enemy is at medium range, automatically close the distance and damage the landing area. No directional input. Short cooldown. |
| Ultimate · auto | `war_berserk_red_storm` — Красная буря | At critical HP or against a surrounding group, spin through nearby enemies, apply bleeding, and gain a brief lifesteal effect. Long cooldown. |

### Страж — defense and control

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `war_guard_stance` — Неподвижная стена | Damage taken decreases while the hero is not moving. Remains after subclass change. |
| Short · auto | `war_guard_shield_bash` — Щитовой удар | When an enemy enters melee range, strike and briefly stun it, then grant a small self shield. Short cooldown. |
| Short · auto | `war_guard_taunt` — Провокация | When an enemy is casting nearby, taunt it and reduce incoming damage briefly. Short cooldown. |
| Ultimate · auto | `war_guard_last_stand` — Последний рубеж | At critical HP, create a brief invulnerable safe zone around the hero and cleanse movement-blocking effects. Long cooldown. |

### Палладин — holy support

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `war_paladin_blessing` — Благословенный огонь | Holy damage and blessed effects are strengthened while the passive is owned. Remains after subclass change. |
| Short · auto | `war_paladin_light_strike` — Световой удар | When an enemy enters melee range, deal holy damage and apply blessed to the hero. Short cooldown. |
| Short · auto | `war_paladin_cleanse` — Очищение | When the hero has a debuff, automatically cleanse it and restore a small amount of HP. Short cooldown. |
| Ultimate · auto | `war_paladin_judgment` — Суд Божий | Against a group or a low-HP boss target, deal a large holy area hit and curse the affected enemies. Long cooldown. |

### Метатель топоров — ranged/melee hybrid

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `war_axe_marksman` — Меткая рука | Projectile damage increases with distance. Remains after subclass change. |
| Short · auto | `war_axe_return` — Возвращающийся топор | At medium range, throw an axe that pierces on the way out and returns through the target area. Short cooldown. |
| Short · auto | `war_axe_fan` — Веер топоров | Against two or more enemies in a lane, automatically throw a fan of axes without aiming input. Short cooldown. |
| Ultimate · auto | `war_axe_rain` — Дождь топоров | Against a clustered group, call down an area axe rain that damages and knockbacks enemies. Long cooldown. |

## 4. Вор

### Ассасин — stealth and repositioning

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `rog_assassin_shadow` — Тень | Damage increases after a dodge or against an isolated target. Remains after subclass change. |
| Short · auto | `rog_assassin_blink_strike` — Теневой удар | At medium range, automatically blink behind the nearest enemy and make a melee strike. Short cooldown. |
| Short · auto | `rog_assassin_poison` — Отравленный кинжал | When the target is not poisoned, make a melee hit that applies poison over time. Short cooldown. |
| Ultimate · auto | `rog_assassin_shadow_network` — Теневая сеть | Against a group or a low-HP target, mark enemies from shadow and perform a burst of automatic repositioning strikes. Long cooldown. |

### Рейнджер — marking and traps

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `rog_ranger_tracker` — Следопыт | Range, line-of-sight reliability, and mark duration are improved. Remains after subclass change. |
| Short · auto | `rog_ranger_mark` — Метка охоты | At a distant visible target, fire a shot that marks it and increases damage taken. Short cooldown. |
| Short · auto | `rog_ranger_snare` — Петля | When an enemy approaches, place an automatic snare at its position that roots it briefly. Short cooldown. |
| Ultimate · auto | `rog_ranger_long_shot` — Дальний выстрел | At the farthest eligible target or a critical-HP target, fire a long-range piercing shot that roots on impact. Long cooldown. |

### Укротитель — minion command

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `rog_tamer_bond` — Узы зверя | Summoned beasts receive additional damage and speed. Remains after subclass change. |
| Short · auto | `rog_tamer_call` — Призыв зверя | When no beast is active and an enemy is in range, automatically summon one. Short cooldown. |
| Short · auto | `rog_tamer_command` — Команда | When a beast and an enemy are active, order an automatic area attack or taunt. Short cooldown. |
| Ultimate · auto | `rog_tamer_pack` — Стая | Against a group or at critical HP, summon a pack and grant the beasts a brief haste buff. Long cooldown. |

### Лучник — projectile pressure

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `rog_archer_precision` — Точность | Long-range projectile hits deal increased damage deterministically. Remains after subclass change. |
| Short · auto | `rog_archer_pierce` — Проникающая стрела | When enemies are aligned, fire a piercing arrow through the line. Short cooldown. |
| Short · auto | `rog_archer_multishot` — Мультишот | Against two or more targets, automatically fire at multiple nearest enemies. Short cooldown. |
| Ultimate · auto | `rog_archer_arrow_rain` — Дождь стрел | Against a clustered group, call down arrow rain that damages and slows the area. Long cooldown. |

## 5. Маг

### Четыре стихии — deterministic elemental rotation

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `mag_elements_rotation` — Ротация стихий | Each automatic cast advances fire → ice → lightning → void. The order is data-driven and does not use World RNG. Remains after subclass change. |
| Short · auto | `mag_elements_bolt` — Стихийный снаряд | At a target in range, fire the current element's projectile and explicitly apply its authored status. Short cooldown. |
| Short · auto | `mag_elements_nova` — Стихийная нова | Against two or more enemies in an area, release the current element's area effect. Short cooldown. |
| Ultimate · auto | `mag_elements_convergence` — Схождение стихий | Against a group or at critical HP, release four sequential elemental waves with different shapes and statuses. Long cooldown. |

### Света — healing and protection

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `mag_light_aegis` — Светлый барьер | A small shield regenerates after the hero avoids damage for a short period. Remains after subclass change. |
| Short · auto | `mag_light_ray` — Луч света | At a visible target, fire a holy projectile and bless the hero or the selected ally. Short cooldown. |
| Short · auto | `mag_light_heal` — Исцеление | When the hero is below an HP threshold or has a debuff, automatically heal and cleanse. Short cooldown. |
| Ultimate · auto | `mag_light_last_light` — Последний свет | At critical HP before death, heal, cleanse, and grant brief invulnerability once per encounter. Long cooldown and explicit use cap. |

### Тьмы — curse and drain

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `mag_dark_pact` — Теневой пакт | Cursed enemies take increased damage, while the hero takes a small damage penalty while curses are active. Remains after subclass change. |
| Short · auto | `mag_dark_bolt` — Теневой снаряд | At a target in range, fire a void projectile that applies cursed. Short cooldown. |
| Short · auto | `mag_dark_drain` — Поглощение | When a cursed target is in range, drain HP from it to the hero. Short cooldown. |
| Ultimate · auto | `mag_dark_abyss` — Бездна | Against three or more cursed enemies, pull them into an area, curse them, and apply damage over time. Long cooldown. |

### Повелитель духов — spirit summons

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `mag_spirit_aura` — Духовная аура | Active spirits receive additional damage. Remains after subclass change. |
| Short · auto | `mag_spirit_call` — Призыв духа | When no spirit is active and an enemy is in range, automatically summon one. Short cooldown. |
| Short · auto | `mag_spirit_lance` — Духовное копьё | While a spirit is alive, order a piercing spirit projectile or a chain to a marked target. Short cooldown. |
| Ultimate · auto | `mag_spirit_funeral` — Похороны душ | When multiple enemies are dead or the hero is at critical HP, raise spirits from the dead and curse the area. Long cooldown. |

## 6. Демонолог

### Привратник ада — zones and portals

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `dem_gate_aura` — Адская аура | Enemies close to the hero periodically take fire damage. Remains after subclass change. |
| Short · auto | `dem_gate_portal` — Адские врата | Against a clustered group, place a temporary portal hazard at the target area. Short cooldown. |
| Short · auto | `dem_gate_wall` — Пламенная стена | When an enemy is in a line, create a temporary fire wall that applies burning. Short cooldown. |
| Ultimate · auto | `dem_gate_chaos` — Врата Хаоса | Against a group or at critical HP, open a portal that summons a demon and leaves a fire zone. Long cooldown. |

### Некромант — death and armies

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `dem_necro_soul_harvest` — Сбор душ | Killing an enemy grants a stacking outgoing-damage bonus with an explicit cap. Remains after subclass change. |
| Short · auto | `dem_necro_bone` — Костяной снаряд | At a target in range, fire a bone projectile that applies cursed. Short cooldown. |
| Short · auto | `dem_necro_raise` — Поднять труп | When an enemy dies nearby, automatically raise a skeleton minion. Short cooldown. |
| Ultimate · auto | `dem_necro_army` — Армия мертвых | Against multiple dead enemies or at critical HP, summon an army and release a bone area attack. Long cooldown. |

### Кровавый барон — lifesteal and bleeding

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `dem_blood_pact` — Кровавый пакт | Damage dealt restores a small amount of HP; the effect becomes stronger at low HP. Remains after subclass change. |
| Short · auto | `dem_blood_bolt` — Кровавый снаряд | At a target in range, fire a blood projectile that applies bleeding. Short cooldown. |
| Short · auto | `dem_blood_siphon` — Кровавое поглощение | When a bleeding target is in range and the hero is below an HP threshold, drain the target and heal. Short cooldown. |
| Ultimate · auto | `dem_blood_feast` — Кровавый пир | Against a group of bleeding enemies or at critical HP, drain the area and summon a blood minion. Long cooldown. |

### Архидемон — transformation and bruiser control

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `dem_arch_ward` — Панцирь Архидемона | Damage taken decreases while at least one demon minion is alive. Remains after subclass change. |
| Short · auto | `dem_arch_roar` — Адский рёв | When enemies are close, release an area roar that knockbacks and applies vulnerability. Short cooldown. |
| Short · auto | `dem_arch_claw` — Пламенный коготь | At a target in melee range, make a fire melee hit that applies burning. Short cooldown. |
| Ultimate · auto | `dem_arch_transformation` — Преображение | At critical HP or against a group, transform temporarily: gain a damage/summon buff and release an area attack. Long cooldown. |

## 7. Persistent upgrade passives (separate from the 64)

These are proposed **run-persistent** upgrades. They remain through subclass changes and save/load.
Some are always-on modifiers; others are automatic passive procs. None requires an ability button.
All caps and proc cooldowns must be authored explicitly; no production reward acquisition is implied.

| ID / name | Persistent rule |
|---|---|
| `up_blood_memory` — Кровавая память | After taking damage, the next automatic hit within a short window deals bonus damage. Automatic proc with an explicit cooldown. |
| `up_echo_step` — Эхо шага | Every third existing dodge leaves a damaging echo. Uses the current dodge action; adds no ability button. |
| `up_hunter_mark` — Охотничья метка | The first target hit by each automatic ability is marked; marked targets take increased damage. Explicit mark cap. |
| `up_shared_fate` — Общая участь | Once per encounter, lethal damage leaves the hero at 1 HP and cleanses debuffs. Automatic proc with an explicit use cap. |
| `up_summon_bond` — Узы призыва | Summons inherit a portion of the owner's persistent passive modifiers. Always-on while owned. |
| `up_element_memory` — Память стихий | Using different elements in sequence grants a stacking damage bonus with an explicit cap; the sequence is deterministic. |
| `up_gravity_seal` — Гравитационная печать | Each ultimate briefly pulls nearby enemies toward the hero. Automatic proc tied to the existing ultimate, not a new input. |
| `up_thorn_ward` — Терновая защита | When the hero is hit, the attacker is briefly slowed. Automatic proc with an explicit cooldown. |
| `up_last_light` — Последний свет | At critical HP, cleanse and reduce incoming damage once per encounter. Automatic proc with an explicit use cap. |
| `up_hunter_eye` — Охотничий глаз | Projectile hits against marked targets can pierce one additional enemy, with an explicit per-hit cap. |
| `up_grave_debt` — Могильный долг | Killing an enemy reduces the current ultimate cooldown by a small authored amount. Automatic proc. |
| `up_class_memory` — Память класса | Each different subclass used during the run grants a small persistent bonus, with an explicit cap; it remains after subsequent class changes. |

## 8. Runtime work required before content can go live

The design deliberately does not pretend that all mechanics already exist. The next implementation
milestone needs, in bounded increments:

1. Hero/subclass definitions and a class-change state machine.
2. Separate class-bound ability state from persistent passive/upgrade state, including JSON restore.
3. A deterministic automatic scheduler with triggers, priorities, cooldowns, and no player ability actions.
4. Explicit runtime support for the chosen mechanics: healing/shields, bleeding/poison, summons,
   multishot/returning projectiles, blink/charge, and automatic procs.
5. Balance and abuse review before any class-bound production acquisition or reward hook.

The bounded vertical slices cover **Маг → Четыре стихии** and the four Warrior kits. Together they
provide **15 active casts and 5 persistent rotation/passive rules** (20 authored bindings with live
behavior). The **44 bindings in the other 11 kits** remain metadata-only; no class-bound reward or
acquisition hook is enabled. Non-activatable passive bindings still have live rules where explicitly
listed above.
