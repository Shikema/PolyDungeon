# PolyDungeon — iterative class skillset drafts

**Status:** **ITERATIVE USER-DESIGN COMPANION; APPROVED ROSTER CONTROLS CONFLICTS**, 2026-12-30.
The 64 current subclass bindings are approved design and require implementation. Use
`PolyDungeon_CLASS_SKILLSETS_APPROVED.md` and the machine-readable `game/content/hero-kits.ts`
for the current roster. This file remains an important record of user corrections and detailed
design notes; do not discard entries that exist only here. Where it conflicts with the approved
roster, the approved roster wins and the conflict must be reconciled explicitly with the user.

The four base automatic attacks are separate live gameplay and each now has focused automated
verification, including attack/cooldown/kill-XP/save-load. Human manual and final balance acceptance
remain open. The tables below preserve iterative history, including superseded proposals; ascension
ideas below remain design-only unless separately approved.

> **Revision note (2026-12-30):** a later provisional playtest prototype adds a
> level-30 +1 effective tier for current-kit abilities and a themed primitive mesh. That prototype
> does not approve the 16 ascension ideas, their unlock rules, the proposed 50-level cap, or any
> subclass combat mechanics below outside the bounded Mage and Warrior slices. The runtime boundary remains explicit in `PolyDungeon_STATUS.md`.
>
> **Slice boundary:** the live Mage vertical slice uses the deterministic rotation mapping in
> `PolyDungeon_CLASS_ABILITY_DESIGN.md` section 5. The four provisional Warrior playtest kits are
> separate runtime exceptions documented in `PolyDungeon_STATUS.md`; their balance is not final.
> The void-pull/ice-rain/lava-puddle/chain-lightning mapping and the later steam-rotation variant
> below remain design drafts, not live player abilities.

## 1. User decisions that override earlier proposals

- **No teleport on Assassin.** The previous teleport-chain idea is rejected because it can pull the
  player into a crowd and remove tempo/control. The replacement is a smoke bomb with a bounded
  untargetable phase and no forced movement.
- **No unbounded lifesteal + projectile synergy.** Lifesteal must not turn many hits/projectiles
  into effectively immortal sustain. Any future vampirism needs source restrictions, an internal
  cooldown, an explicit healing cap and a balance review.
- **Boss defensive phases and one explicit player exception.** Stun immunity and untargetable phase
  are primarily boss mechanics. The user later explicitly approved a brief untargetable phase for
  Assassin's smoke bomb as a bounded exception; other player kits do not receive these immunities.
  Ordinary enemies can still be stunned.
- **Base heroes have one simple automatic attack each.** The attack is unique to the base hero,
  not a collection of Q/R/U abilities. Subclass kits contain the persistent passive, two short
  automatic abilities and one long automatic ultimate. The basic attack is not counted in the 64.
- **Superseded Mage mapping:** the earlier passive void tightening / ice rain / lava puddle /
  chain-lightning proposal is retained only as design history. The bounded runtime slice instead
  uses the deterministic fire → ice → lightning → void rotation for bolt, nova and convergence;
  the old cyclone never pulls the player and is not live player content.
- **Ascension ideas are drafted for review.** The user requested ideas for every subclass;
  mechanics, the unlock rule and the proposed 50-level cap remain unapproved design inputs.
- All abilities below are automatic. There are no new ability buttons, hotkeys or production
  acquisition/reward hooks. Numeric damage and cooldown values remain for a later balance pass.

## 2. Vampirism research — principles, not copied balance

- In **Brotato**, life steal is a chance per hit to restore 1 HP with a 0.1-second internal
  cooldown (approximately 10 HP/s maximum). Extra projectiles, pierce and bounce can trigger it;
  explosions, burning, turrets and similar effects do not. This is exactly why projectile count
  can make lifesteal explode in value. [1](https://brotato.wiki.spellsandguns.com/Life_Steal)
- In **Vampire Survivors**, Bloody Tear restores HP only when it causes a critical hit, with a
  separate one-second delay before another such heal. [2](https://vampire.survivors.wiki/w/Bloody_Tear)

For PolyDungeon, the useful lesson is the **event and cooldown boundary**, not these numbers:
only an explicitly approved direct-hit event should be eligible; extra projectiles, AoE ticks,
DoT and minion hits should not all generate healing; and multiple lifesteal sources must not
stack into an unbounded heal. Exact values and caps remain unapproved.

## 3. Воин — base automatic attack

`war_basic_cleave` — **Широкий мечевой замах**. The automatic attack makes a wide sword arc toward
the nearest eligible enemy, hits enemies in the front arc and applies a small knockback. It has
no lifesteal and no directional input. All Warrior subclasses use this same simple base attack;
subclass abilities are separate and are not additional basic attacks.

**Verified base-class slice (2026-12-30):** class selection, automatic targeting, front-arc/AoE
resolution, knockback, cooldown, kill XP/progression and v2 save/load are covered by automated tests.
Scene target pools are retained through AoE and projectile flight. Rogue, Mage and Demonologist also
have focused base-attack regressions. This verifies only authored base attacks; the separate bounded
Mage/Warrior subclass runtime boundaries and numeric balance are tracked in `PolyDungeon_STATUS.md`.

## 4. Воин — subclass kit proposals

### Берсерк — риск и давление, без вампиризма

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `war_berserk_fury` — Кровавая ярость | Outgoing damage increases as current HP decreases, with an explicit later cap. No healing is attached to this passive. |
| Short · auto | `war_berserk_rend` — Рваный удар | When an enemy enters melee range, make one melee hit and apply bleeding damage over time. Short cooldown. |
| Short · auto | `war_berserk_ground_pound` — Удар о землю | When two or more enemies are close, make an instant area hit around the hero and knock them back to create space. No forced movement. Short cooldown. |
| Ultimate · auto | `war_berserk_red_storm` — Красная буря | When the hero is surrounded or at critical HP with a nearby group, perform several melee pulses around the hero and apply bleeding. No teleport, lifesteal or player immunity. Long cooldown. |

### Страж — защита и контроль пространства

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `war_guard_stance` — Неподвижная стена | Damage taken decreases while the hero is not moving, with an explicit later cap. This is not immunity. |
| Short · auto | `war_guard_shield_bash` — Щитовой удар | When an enemy enters melee range, strike it, briefly stun ordinary enemies and grant a small self shield. Bosses do not receive stun. Short cooldown. |
| Short · auto | `war_guard_taunt` — Провокация | When an enemy is casting nearby, taunt it and briefly reduce incoming damage. No movement or teleport. Short cooldown. |
| Ultimate · auto | `war_guard_last_stand` — Последний рубеж | At critical HP, create a defensive zone that pushes enemies away, grants a shield and cleanses movement-blocking effects. No invulnerability or untargetable phase. Long cooldown. |

### Палладин — holy damage, cleanse and bounded healing

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `war_paladin_blessing` — Благословенный огонь | Every third automatic hit adds a deterministic holy proc and refreshes blessed on the hero. The counter and proc cap are explicit later data. |
| Short · auto | `war_paladin_light_strike` — Световой удар | When an enemy enters melee range, deal holy damage and apply blessed to the hero. Short cooldown. |
| Short · auto | `war_paladin_cleanse` — Очищение | When the hero has a debuff, automatically cleanse it and restore a small amount of HP. Healing has an explicit per-encounter cap; it is not lifesteal. Short cooldown. |
| Ultimate · auto | `war_paladin_judgment` — Суд Божий | Against a group or a low-HP boss target, deal a holy area hit and apply cursed to affected enemies. No execute and no player immunity. Long cooldown. |

### Метатель топоров — returning axe and bounded pressure

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `war_axe_marksman` — Меткая рука | Projectile damage increases with distance, with an explicit later cap. There is no lifesteal modifier. |
| Short · auto | `war_axe_return` — Возвращающийся топор | At medium range, throw one axe that pierces on the way out and returns through the target area. No aiming input. Short cooldown. |
| Short · auto | `war_axe_spin` — Топорный разворот | When enemies are close on both sides, make a melee spin hit and knock them back instead of adding an unbounded projectile fan. Short cooldown. |
| Ultimate · auto | `war_axe_rain` — Дождь топоров | Against a clustered group, call down an area axe rain that damages and knocks back enemies. Area hits do not generate lifesteal. Long cooldown. |

## 5. Boss defensive rules — separate from player kits

- Stun immunity and untargetable phase are **boss mechanics**, except for the explicitly approved
  brief untargetable phase on Assassin's smoke bomb.
- Boss phases must later have explicit phase/telegraph/duration state and save/load handling; they
  are not permanent or spammable player abilities. The smoke-bomb exception has its own explicit
  duration/cooldown and no movement.
- Other player kits deliberately contain no stun immunity and no untargetable phase.

## 6. Маг — base automatic attack

`mag_basic_arcane_bolt` — **Арканный снаряд**. One simple automatic arcane projectile at the nearest
eligible visible enemy. It has no elemental status, no lifesteal and no directional input. The Mage
subclasses do not add another basic attack; their abilities are separate automatic kit abilities.

## 7. Маг — subclass kit proposals

### Четыре стихии — superseded void pull / ice slow / fire DoT / chain-lightning design

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `mag_elements_void_pull` — Пустотная стяжка | After an elemental cast, a small void cyclone briefly pulls enemies toward the center of the target area. It never moves the player and has an explicit proc cooldown/cap. |
| Short · auto | `mag_elements_ice_rain` — Ледяной дождь | At a visible target area, call down ice rain that damages and applies chilled/slow. Short cooldown. |
| Short · auto | `mag_elements_lava_puddle` — Лавовая лужа | At a target area, create a temporary fire zone that applies burning damage over time. Short cooldown. |
| Ultimate · auto | `mag_elements_chain_lightning` — Цепная молния | Against a group, chain lightning through nearby enemies in deterministic order with damage falloff. No teleport or lifesteal. Long cooldown. |

### Света — protection, cleanse and bounded recovery

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `mag_light_resonance` — Световой резонанс | When the hero cleanses a debuff, the next automatic hit emits a small holy echo around the target and applies blessed to the hero. Explicit proc cooldown/cap; no shield, healing or immunity. |
| Short · auto | `mag_light_ray` — Луч света | At a visible enemy, fire a holy beam that deals holy damage and blesses the hero. Short cooldown. |
| Short · auto | `mag_light_heal` — Исцеление | When the hero is below an HP threshold or has a debuff, automatically cleanse and heal a small amount. Healing has an explicit per-encounter cap and is not lifesteal. Short cooldown. |
| Ultimate · auto | `mag_light_last_light` — Последний свет | At critical HP, cleanse, heal and grant a brief shield or damage reduction once per encounter. No full heal, invulnerability or untargetable phase. Long cooldown. |

### Тьмы — curse conversion without HP lifesteal

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `mag_dark_pact` — Теневой пакт | Cursed enemies take increased damage; reaching the explicit curse cap detonates the curse for void damage. This variant has no hero self-damage penalty. |
| Short · auto | `mag_dark_bolt` — Теневой снаряд | At a visible target, fire one void projectile and apply cursed. Short cooldown. |
| Short · auto | `mag_dark_consume` — Поглощение проклятия | When a cursed target is in range, consume one curse stack to deal void damage and reduce its outgoing damage. No HP healing. Short cooldown. |
| Ultimate · auto | `mag_dark_abyss` — Бездна | Against three or more cursed enemies, detonate their curse stacks in a deterministic sequence of void explosions. No HP healing or player teleport. Long cooldown. |

### Повелитель духов — spirit summons and automatic spirit attacks

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `mag_spirit_aura` — Духовная аура | Each active spirit grants a small damage/speed bonus to spirits, with an explicit minion cap. No player healing. |
| Short · auto | `mag_spirit_call` — Призыв духа | When no spirit is active and an enemy is in range, automatically summon one spirit. Short cooldown. |
| Short · auto | `mag_spirit_lance` — Духовное копьё | While a spirit is alive, order an automatic piercing spirit projectile through a line. No aiming input or lifesteal. Short cooldown. |
| Ultimate · auto | `mag_spirit_funeral` — Похороны душ | When multiple enemies die nearby, raise up to the explicit spirit cap from the dead; the spirits automatically attack nearby enemies for a short duration. No player heal, teleport or immunity. Long cooldown. |

## 8. Вор — base automatic attack

`rog_basic_dual_slash` — **Двойной укол**. One simple automatic attack makes two quick dagger hits
against the nearest eligible enemy in melee range. It is single-target, has no projectile, no
lifesteal and no directional input. All Rogue subclasses use this same base attack; their kit
abilities are separate and are not counted as additional basic attacks.

## 9. Вор — subclass kit proposals

### Общий rogue core: метка охоты

Ассасин и Рейнджер не сливаются, но используют общий status `rog_hunted` с explicit duration/cap.
Ассасин применяет её для close-range detonation и burst, а также имеет smoke-bomb escape;
Рейнджер использует её для target priority, immobilizing traps и long-range root. Mark is a combo
tag, not a separate damage ability.

### Ассасин — smoke bomb, marks and burst, without teleport

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `rog_assassin_shadow` — Тень | After the existing dodge action, the next automatic hit deals bonus damage with an explicit proc cooldown/cap. This uses normal dodge only; no perfect-dodge rule or new movement. |
| Short · auto | `rog_assassin_shadow_strike` — Теневой удар | When an enemy enters melee range, make a melee hit and apply `rog_hunted`; isolated targets take bonus damage. No blink, teleport or forced movement. Short cooldown. |
| Short · auto | `rog_assassin_smoke_bomb` — Дымовая шашка | When enemies are close or the hero is targeted, create smoke at the hero's position and grant a brief untargetable phase. Enemies lose the target, but the hero does not move. Explicit duration/cooldown, no stacking and no teleport. Short cooldown category; exact values remain later balance data. |
| Ultimate · auto | `rog_assassin_shadow_burst` — Теневой разрыв | When two or more enemies have `rog_hunted`, detonate their marks in small areas and apply vulnerability. Fixed target cap; no teleport, execute or lifesteal. Long cooldown. |

### Рейнджер — immobilizing traps and long-range control

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `rog_ranger_tracker` — Следопыт | Marked enemies are prioritized by automatic targeting and traps placed against them last longer, with an explicit cap. No damage bonus. |
| Short · auto | `rog_ranger_snare` — Обездвиживающая ловушка | When an enemy approaches, place a trap at its position; on trigger, root it briefly and apply `rog_hunted`. Short cooldown. |
| Short · auto | `rog_ranger_web` — Ловчая сеть | Enemies caught in the net are rooted while inside it and lose **10% armor** for the same duration. Short cooldown. |
| Ultimate · auto | `rog_ranger_long_shot` — Дальний выстрел | At the farthest `rog_hunted` target, or when an enemy is below an authored HP threshold, fire a long-range piercing shot that roots on impact. No execute or lifesteal. Long cooldown. |

### Укротитель — bounded beast command

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `rog_tamer_bond` — Узы зверя | Each living beast grants a small damage/speed bonus to beasts, with an explicit cap. No player healing. |
| Short · auto | `rog_tamer_call` — Призыв зверя | When no beast is active and an enemy is in range, automatically summon one beast. Short cooldown. |
| Short · auto | `rog_tamer_command` — Команда | When a beast and an enemy are active, order the beast to make an area attack around its target and knock back nearby enemies. Deterministic target priority; no player input. Short cooldown. |
| Ultimate · auto | `rog_tamer_pack` — Стая | Against a group or at critical HP, summon a pack and grant the beasts a brief haste buff. Explicit minion cap; no player heal, teleport or immunity. Long cooldown. |

### Лучник — piercing lines and deterministic crossfire

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `rog_archer_precision` — Точность | Long-range projectile hits deal increased damage deterministically, with an explicit later cap. No lifesteal modifier. |
| Short · auto | `rog_archer_pierce` — Проникающая стрела | When enemies are aligned, fire a piercing arrow through the line. Short cooldown. |
| Short · auto | `rog_archer_multishot` — Мультишот | Against two or more targets, fire a fixed authored volley at the nearest eligible targets. Extra arrows cannot trigger lifesteal. Short cooldown. |
| Ultimate · auto | `rog_archer_crossfire` — Перекрёстный огонь | Against three or more visible targets, fire arrows that curve between targets in deterministic order, hitting each target once. Fixed target cap; no teleport or lifesteal. Long cooldown. |

## 10. Демонолог — base automatic attack

`dem_basic_demon_claw` — **Демонический коготь**. One simple automatic short-range melee hit against
the nearest eligible enemy, using cursed damage. It has no projectile, no status application and no
lifesteal by itself. All Demonologist subclasses use this same base attack.

## 11. Демонолог — subclass kit proposals

### Привратник ада — soul charges and demon summons

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `dem_gate_soul_reaper` — Душегуб | When enemies are close, automatically drain their souls. Each drained soul charges the other abilities of the current Demonologist kit; charges are spent automatically to empower the next cast, with an explicit cap/cooldown. No HP healing. |
| Short · auto | `dem_gate_cerberus` — Цербер | When no Cerberus is active and an enemy is in range, automatically summon a Cerberus minion. It makes melee attacks with an explicit cap and lifetime. Short cooldown. |
| Short · auto | `dem_gate_succubus` — Суккуб | When no Succubus is active and an enemy is in range, automatically summon a Succubus. It makes ranged cursed attacks and applies cursed; no HP healing. Short cooldown. |
| Ultimate · auto | `dem_gate_chaos_rider` — Всадник Хаоса | Against a group or at critical HP, automatically summon a Rider of Chaos for a short duration. It makes deterministic area attacks and leaves a fire trail; explicit summon cap, no player teleport, rewards or immunity. Long cooldown. |

### Некромант — curse aura and ability-less risen enemies

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `dem_necro_curse_aura` — Аура порчи | Enemies deal **10% less damage to summoned creatures**. Aura radius and any stacking rule are explicit later data; no healing. |
| Short · auto | `dem_necro_bone` — Костяной снаряд | At a visible target, fire a bone projectile and apply cursed. No lifesteal. Short cooldown. |
| Short · auto | `dem_necro_raise` — Поднять труп | When an enemy dies nearby, raise that defeated enemy as an ability-less minion. It has only the engine's basic physical melee attack and no special abilities, statuses or summons; explicit minion cap and lifetime. Short cooldown. |
| Ultimate · auto | `dem_necro_bone_vortex` — Вихрь костей | When multiple summoned creatures are active, create a bone vortex around them that damages nearby enemies. Explicit cap; no player heal, teleport or immunity. Long cooldown. |

### Кровавый барон — low-HP pressure and cursed blood

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `dem_blood_thirst` — Жажда крови | Damage to an enemy increases as that enemy's HP decreases. There is no hero attack-speed modifier in the base kit; low-HP attack speed is deferred to ascension. Explicit caps are later balance data; no healing. |
| Short · auto | `dem_blood_corpse_burst` — Взрыв трупов | When an enemy dies nearby, automatically explode the corpse in a small area, damaging nearby enemies. No healing. Short cooldown. |
| Short · auto | `dem_blood_cursed_blood` — Проклятая кровь | When an enemy damages the hero, apply cursed blood to that enemy, reducing its outgoing damage for a short duration. Explicit cooldown/cap; no HP healing. Short cooldown. |
| Ultimate · auto | `dem_blood_sacrifice` — Кровавый обряд | Only when hero HP is above 50%, spend **25% max HP** and splash enemies in a radius with cursed blood, applying the second skill's damage-reduction debuff. Never auto-cast at or below 50% HP, so the cost cannot kill the hero. Additional splash damage is later balance data. Long cooldown. |

### Архидемон — hellish step and fire trails

| Slot | ID / name | Automatic behavior |
|---|---|---|
| Passive · persists | `dem_arch_hell_step` — Адская поступь | A fire trail is always present under the hero and damages enemies. When the hero moves, old trail segments fade over time while a new segment remains under the hero; explicit segment cap/lifetime. The <5% HP explosion is deferred to ascension and is not in the base passive. |
| Short · auto | `dem_arch_devil_claws` — Когти дьявола | At the nearest enemy in melee range, make a physical hit that ignores **25% of the target's armor**. No additional status. Short cooldown. |
| Short · auto | `dem_arch_fire_breath` — Огненное дыхание | Toward the nearest eligible enemy, release a cone of fire that damages and applies burning; also create or extend hellish step in the same radius. No directional input. Short cooldown. |
| Ultimate · auto | `dem_arch_hellstorm` — Адский вихрь | Against a group or at critical HP, summon small demons. The demons deal no direct damage but run chaotically around the map on deterministic seeded paths, leaving small fire trails that use the same damage pipeline. Hellish step stays at its normal radius; the radius increase is deferred to ascension. Explicit demon/trail caps; no player immunity or teleport. Long cooldown. |

## 12. Ascension — IDEAS FOR REVIEW

**STATUS:** **DESIGN_ONLY / FOR REVIEW.** The user requested ascension ideas for every subclass.
These are proposals, not approved balance or runtime. The suggested **50-level cap** and the exact
unlock rule remain unapproved.

Each subclass has **one proposed authored ascension**. It is an enhancement of the existing kit,
not a fifth ability and not part of the 64-ability count.

- **Unlock (later):** the ascension is considered when the kit reaches its authored maximum upgrade
  level while that subclass is active. The relationship with `maxProgressionLevel` and
  `ascensionUnlockLevel` must be content data; the proposed 50-level cap and the exact unlock rule
  require playtesting and are not hardcoded here.
- **Effect:** automatically enhance all four abilities of that kit — passive, two short abilities
  and ultimate. Prefer a new mechanical mode or interaction over only a damage multiplier. There
  is no ascension button and no production reward hook.
- **Scope:** this is a run-scoped design proposal. Permanent Armory upgrades, ascension branches,
  currencies and other meta-progression are separate and not authorized here.
- **Class change:** proposed class-bound state. An ascension remains saved for its subclass but is
  active only while that subclass is current; it does not transfer its buff to another kit. This
  preserves the existing rule that class-bound abilities are replaced. Cross-class ascension would
  require a separate explicit decision.
- **Save/load:** the unlocked flag, current subclass, progression level and active ascension state
  must serialize without duplicating immutable definitions.

### User-assigned ascension candidates

These effects are intentionally removed from the base kits and reserved for the later ascension
pass; their final values and interactions are not approved yet:

- **Кровавый барон:** attack speed increases as the hero's HP decreases.
- **Архидемон:** enemies below 5% HP explode when hit by hellish step.
- **Архидемон:** the ultimate increases the hellish-step radius.

### Reference research for the unlock level

- **Deep Rock Galactic: Rogue Core** uses a class-specific level 15 for the first ascension and
  increases subsequent rank requirements by three levels; it is a prestige system, not a copyable
  PolyDungeon balance rule. [1](https://deeprockgalactic.wiki.gg/wiki/Rogue_Core:Ascension)
- **Vampire Survivors** evolutions typically require a fully leveled base weapon, a required
  passive and an evolution chest; evolved weapons generally keep base stats and add new effects.
  [2](https://vampire.survivors.wiki/w/Evolution)

For PolyDungeon, the useful lesson is that a max-level milestone should produce a **mechanical
transformation**, not just a larger percentage. The earlier 15–20 reference range and the user's
50-level idea are both deferred inputs for the later playtest; neither is an approved cap. No
chest/reward acquisition is imported.

### Proposed ascensions by subclass

These are **ideas for review**, not approved numeric balance or runtime claims. Each row describes
how the ascension enhances all four existing abilities: passive, two short abilities and ultimate.
“Cap/cooldown” means later authored data, not a new numeric decision. No ascension adds an ability
button, a new ability slot or a second base automatic attack. Blood Baron's user-assigned low-HP
attack-speed modifier enhances the existing attack; it does not add a second attack.

#### Воин

| Subclass / ascension | How all four abilities change |
|---|---|
| **Берсерк — «Эпицентр ярости»** | **Кровавая ярость:** низкий HP создаёт ограниченное **кольцо давления**, без лечения. **Рваный удар:** наложение кровотечения добавляет сегмент кольца. **Удар о землю:** трата сегмента превращает knockback в один ограниченный импульс по кольцу. **Красная буря:** импульсы идут по кольцу, а оставшиеся сегменты добавляют ограниченные импульсы и кровотечение. |
| **Страж — «Живой форт»** | **Неподвижная стена:** неподвижность проецирует переднюю **защитную дугу**. **Щитовой удар:** якорит дугу и стунит обычных врагов; боссы по-прежнему не получают stun. **Провокация:** создаёт связь с заклинателем, замедляет его и удлиняет дугу. **Последний рубеж:** зона становится закрытым **периметром**, выталкивающим врагов и снимающим движение-блокирующие эффекты; без неуязвимости и untargetable. |
| **Палладин — «Священный алтарь»** | **Благословенный огонь:** третий автоматический удар **consecrates** область у цели с явным лимитом кругов. **Световой удар:** расширяет или перемещает ближайший круг к цели и даёт blessed. **Очищение:** снимает дебафф и переносит ближайший круг к герою, сохраняя лимит лечения. **Суд Божий:** активные круги становятся движущимся **священным шествием** вокруг героя, наносящим holy damage и накладывающим cursed; без execute и player immunity. |
| **Метатель топоров — «Топорный круговорот»** | **Меткая рука:** попадания на пути туда и обратно заряжают ограниченный **топорный круг**. **Возвращающийся топор:** трата заряда даёт один дополнительный возврат через зону цели. **Топорный разворот:** трата заряда делает разворот с стороны последнего броска. **Дождь топоров:** трата зарядов добавляет одну ограниченную **возвратную волну** после дождя; без lifesteal. |

#### Маг

| Subclass / ascension | How all four abilities change |
|---|---|
| **Четыре стихии — «Паровой круговорот»** | **Пустотная стяжка:** циклон притягивает **пар** к центру и накапливает ограниченный заряд пара; игрока он не двигает. **Ледяной дождь:** по горящим врагам создаёт пар. **Лавовая лужа:** по замедленным врагам создаёт пар. **Цепная молния:** проходит через пар и даёт один authored дополнительный прыжок, расходуя заряд; базовые четыре заклинания сохраняются. |
| **Света — «Световой хор»** | **Световой резонанс:** снятие дебаффа создаёт **световую частицу на орбите героя**; старый holy echo и blessed остаются. **Луч света:** луч выпускает одну частицу к цели и возвращает её на орбиту. **Исцеление:** снятие и лечение добавляют одну частицу, без дополнительного лечения за пределами капа. **Последний свет:** все частицы запускаются по фиксированной радиальной схеме и дают ограниченные holy pulses; старый shield/damage reduction остаётся once per encounter, без full heal, invulnerability и untargetable. |
| **Тьмы — «Теневой обмен»** | **Теневой пакт:** при капе проклятия один стак **переносится к врагу с наибольшим outgoing damage** вместо мгновенного detonate. **Теневой снаряд:** накладывает cursed и выбирает партнёра для переноса. **Поглощение проклятия:** трата стака уменьшает outgoing damage и переносит оставшийся cursed к партнёру. **Бездна:** проклятия проходят по группе в детерминированном цикле, затем детонируют в этом порядке; без HP healing и teleport. |
| **Повелитель духов — «Духовный хор»** | **Духовная аура:** существующий бонус и лимит духов сохраняются, а духи связываются в детерминированный **порядок хора**. **Призыв духа:** заполняет следующий слот хора. **Духовное копьё:** следующий дух повторяет ту же проникающую линию из своей позиции с фиксированным лимитом повторов. **Похороны душ:** поднятые духи выполняют ограниченную последовательность атак из позиций появления; без player heal, teleport и immunity. |

#### Вор

| Subclass / ascension | How all four abilities change |
|---|---|
| **Ассасин — «Теневой двойник»** | **Тень:** после существующего dodge бонус следующей атаки сохраняется и оставляет **теневого двойника** на позиции dodge; новых перемещений нет. **Теневой удар:** накладывает `rog_hunted`, а двойник повторяет один ограниченный melee hit из своей позиции. **Дымовая шашка:** дым якорит двойников и враги теряют цель; существующий кратковременный untargetable остаётся ограниченным, без stacking и teleport. **Теневой разрыв:** помеченные враги детонируют, а каждый двойник даёт один ограниченный pulse на своей позиции; фиксированный лимит целей, без execute, lifesteal и teleport. |
| **Рейнджер — «Ловчий контур»** | **Следопыт:** приоритет помеченных целей и duration ловушек сохраняются; nearby traps объединяются в **контур**. **Обездвиживающая ловушка:** root и `rog_hunted`, плюс связь с ближайшей ловушкой или сетью. **Ловчая сеть:** root и **−10% брони** внутри сети, плюс связь с ловушкой. **Дальний выстрел:** активирует связанные ловушки вдоль линии выстрела, иммобилизует врагов и сохраняет снижение брони на время действия эффектов ловушек; без execute и lifesteal. |
| **Укротитель — «Командная стая»** | **Узы зверя:** существующий бонус и лимит зверей сохраняются; звери автоматически получают **front/flank роли** по позиции цели. **Призыв зверя:** заполняет следующий роль-слот. **Команда:** выбранный зверь наносит area hit и knockback; если есть другой зверь, он автоматически становится на противоположный фланг, без player teleport. **Стая:** стая образует **живой периметр** вокруг героя и атакует врагов, пересекающих его; без player heal, teleport и immunity. |
| **Лучник — «Перекрёстный контур»** | **Точность:** бонус к дальним попаданиям сохраняется и **записывает линию выстрела** с лимитом. **Проникающая стрела:** оставляет временную **линию выстрела** на своём пути. **Мультишот:** фиксированный залп заполняет записанные линии по одной стреле, без бесконечного веера. **Перекрёстный огонь:** стрелы изгибаются по перпендикулярным записанным линиям и бьют каждую цель один раз в детерминированном порядке; фиксированный лимит целей, без teleport и lifesteal. |

#### Демонолог

| Subclass / ascension | How all four abilities change |
|---|---|
| **Привратник ада — «Адские якоря»** | **Душегуб:** разряд душ по-прежнему заряжает abilities, а душа оставляет **якорь души** на позиции поглощённого врага с лимитом. **Цербер:** появляется у ближайшего якоря и бьёт в melee из него. **Суккуб:** появляется у другого якоря; дистанционные cursed атаки связывают якоря. **Всадник Хаоса:** открывает **врата между активными якорями**; всадник и минионы атакуют из обоих концов и оставляют fire trail с явными лимитами, без player teleport, rewards и immunity. |
| **Некромант — «Костяной каркас»** | **Аура порчи:** существующее снижение урона по summoned creatures на 10% сохраняется; аура становится **костяным каркасом** вокруг них, охват которого зависит от узлов. **Костяной снаряд:** cursed снаряд задаёт узел каркаса в цели или около трупа. **Поднять труп:** поднятый враг становится узлом каркаса, но остаётся ability-less minion только с basic physical melee. **Вихрь костей:** вихрь вращается вокруг каркаса и наносит урон nearby enemies с явным лимитом; без player heal, teleport и immunity. |
| **Кровавый барон — «Кровавый долг»** | **Жажда крови:** бонус к урону по низко-HP врагам сохраняется; низкий HP героя увеличивает **attack speed** и создаёт ограниченный **кровавый долг**, без лечения. **Взрыв трупов:** взрыв трупа переносит сохранённый долг nearby enemies в виде cursed blood и снижения outgoing damage. **Проклятая кровь:** при уроне по герою накладывает cursed blood и **перенимает кровавый долг героя**. **Кровавый обряд:** условие HP выше 50% и стоимость **25% max HP** сохраняются; долг распространяется cursed blood в радиусе splash, без автоприменения при HP ≤50% и без лечения. |
| **Архидемон — «Адская дорога»** | **Адская поступь:** trail сохраняет и позволяет направлять направление сегментов; враги ниже **5% HP**, попавшие под trail, взрываются с явным лимитом. **Когти дьявола:** сохраняют игнор **25% брони** цели и направляют следующий существующий сегмент trail к цели. **Огненное дыхание:** cone damage и burning **превращают trail в веер** в том же радиусе. **Адский вихрь:** демоны бегут по trail, а ultimate **увеличивает радиус адской поступи**; явные лимиты trail, без player immunity и teleport. |

### Uniqueness review

The primary transformations are intentionally different: pressure ring, defensive geometry,
consecrated ground, returning-axe charges, steam reactions, orbiting light motes, curse routing,
spirit chorus, shadow decoys, trap circuit, beast flanking, firing lanes, soul anchors, bone frame,
blood debt and steerable fire path. No row is intended to copy another subclass's ascension. Final
interactions, caps, cooldowns and balance still require review.

## 13. Next in sequence

All four hero base-kit drafts are present: **Воин, Маг, Вор и Демонолог**. Section 12 now contains
**16 ascension ideas for review**, one for each subclass, with all four kit abilities addressed.
The next review should compare mechanical uniqueness, class-change/save-load behavior, and the
later unlock/cap/balance questions. The proposed **50-level cap** remains unapproved; no runtime
implementation is authorized by this draft.
