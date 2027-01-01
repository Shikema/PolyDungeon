# PolyDungeon — разбор старых abilities и upgrades

**Status:** **DESIGN_ONLY**, 2026-12-30.  
**Source:** прилагаемый `PolyDungeon_abilities_upgrades.md` (inventory от 2026-12-28).  
**Scope:** оценить механические идеи для текущих 4 heroes / 16 subclasses и предложить adaptations.
Этот документ не меняет согласованный roster из 64 abilities и не добавляет runtime,
acquisition, rewards, currencies, economy или ability controls.

> **Superseded recommendations (2026-12-30):** teleport-chain and unbounded lifesteal/projectile
> ideas in this review are not approved. User corrections and the iterative Warrior draft are in
> `PolyDungeon_CLASS_SKILLSETS_DRAFT.md`; boss-only stun immunity/untargetable phase also overrides
> earlier player-kit suggestions.

## 1. Короткий вердикт

Старый проект даёт хороший **словарь механик**, но не готовый roster для текущего проекта:

- Самые сильные идеи — низкий HP → урон/lifesteal, щит и контрудар после блока, poison stacks,
  deterministic elemental rotation, curse/mark, minion packs, deployable zones и automatic echoes.
- Старый roster нельзя просто скопировать: там base heroes — Воин, Ассасин, Маг, Призыватель,
  а в текущем design — Воин, Вор, Маг, Демонолог. Нужно переносить механику, а не названия.
- Старые Q/R/U, hotkeys и consumable keys противоречат текущему contract: **все новые abilities
  automatic only, без активных ability buttons**.
- «Active v4» в старом inventory не означает готовность к новому runtime. Файл сам отмечает,
  что это inventory, а не balance approval или permission to integrate; часть данных deprecated
  или inactive.
- Старые числа, rarity caps, shop/armory prices, permanent ascensions и rewards не переносятся
  как одобренный баланс. Они могут быть только источником идей.
- Старые ID (`dmg`, `as`, `hp` и другие) переиспользуются между draft/shop/armory. Нужны
  собственные namespaced ID, как уже сделано в текущем design (`war_`, `rog_`, `mag_`, `dem_`, `up_`).
- Старые 12 base skills и basic attacks остаются вне текущего расчёта: в текущие **64** входят только
  способности 16 subclass kits. Их не нужно добавлять как дополнительные abilities.

По количеству старый и текущий designs похожи: 16 subclasses × 3 active abilities + 16 passives.
Но старый Q/R/U — ручные слоты, а текущий contract — два short auto-cast + один long auto-cast
ultimate. Совпадение количества не означает совместимость implementations.

## 2. Что можно взять, что адаптировать, что отложить

| Старая идея | Оценка | Как использовать в текущем design |
|---|---|---|
| Низкий HP увеличивает урон; Bloodstorm даёт lifesteal | **Взять концепцию** | Для Берсерк и Кровавого барона. Добавить явный threshold, cap lifesteal и bounded duration; не копировать стун-иммунитет. |
| Guardian: regenerating shield и counter на третьем block | **Адаптировать** | Для Страж. Автоматический shield/counter по explicit trigger и cooldown; не копировать постоянное 75% reduction. |
| Shadowhunter / Silent Blade: dash echo и teleport-chain | **Адаптировать** | Для Ассасин. Echo после blink и chain strikes с target cap; execution только по отдельному ExecuteEvent contract. |
| Venomblade: poison stacks и взрыв на cap | **Взять как системную идею** | Можно усилить `rog_assassin_poison` или сделать отдельный global upgrade. Нужен poison DoT и explicit stack cap. |
| Elementalist: чередование стихий и matched hits | **Взять как основу** | Для Четыре стихии. Сохранить deterministic rotation, но один element/status на cast; не копировать Triune Nova, где всё сразу. |
| Hexweaver: curse stacks, mark transfer на death | **Адаптировать** | Для Тьмы. Curse/vulnerability и deterministic target priority; mark transfer требует отдельного события death. |
| Beastmaster / Bonecaller: pack, aura, army | **Адаптировать** | Для Укротителя, Повелителя духов и Некроманта. Нужны owner/team targeting, minion cap, lifetime и save/load. |
| Architect: totemы и overcharge | **Адаптировать, не в first slice** | Идея для Привратника ада или later deployable upgrade. Нужен stationary deployable contract и TTL; не добавлять totem button. |
| Geomancer: timed spikes, quake rings, Cataclysm | **Вдохновение для zones** | Для Привратника ада. Telegraph, safe spacing и bounded pulses; не копировать huge uncontrolled AoE. |
| Chronomancer: echo и Rewind | **Частично** | Echo — good automatic proc idea. Rewind с restore HP и reset cooldowns требует отдельного design; не переносить автоматически. |
| Phoenix Heart / Undying Resolve / Second Wind | **Одну концепцию оставить** | Возможен один automatic lethal-save passive. Текущие `up_shared_fate`, `up_last_light` и ultimate Света сейчас дублируют роль. |
| Old hidden synergies | **Хороший источник для later authored recipes** | Plague Fire, Superconductor, Spiked Aegis, Pack Tactics и Headhunter worth reviewing separately; не генерировать все пары автоматически. |
| Modular `core + ability + support + passive` schema | **Later architecture inspiration** | В старом файле это inactive proposal. Можно reconsider после class/state contract, но не внедрять вместе с content. |
| Enemy/boss telegraphs: charge, snipe, slam, mine, pull | **Только как readability inspiration** | Можно использовать для automatic-cast telegraphs и target selection. Boss rewards/drops и enemy roster не переносятся. |
| Q/R/U, potion keys, shop, Armory, wave contracts | **Не брать в текущий scope** | Конфликтуют с auto-only или с запрещённой production economy/acquisition. |
| Phase/untargetable, stun immunity, execute bosses, sacrifice all allies | **Отложить/не копировать** | Сложные targeting/state правила и возможные abuse; требуют отдельного согласования. |

## 3. Карта идей по текущим 16 подклассам

Это предложения для следующего design review, а не approved replacement current kits.
Исходные 64 IDs и structure остаются без изменений до отдельного согласования.

### Воин

| Подкласс | Старая идея | Рекомендация |
|---|---|---|
| **Берсерк** | Берсерк / Bloodstorm / Ground Pound | Низкий HP → урон, bleeding и lifesteal хорошо ложатся на текущий kit. Усилить `red_storm` bounded spin + explicit lifesteal window; не делать неуязвимость к stun. |
| **Страж** | Страж / Fortress of Ages | Regen shield и automatic counter — сильная идея. `last_stand` можно сделать shield + safe zone, а не stacking invulnerability/75% reduction. |
| **Палладин** | Holy school foundation / Guardian support | Прямого старого Paladin нет. Использовать holy/blessed как отдельный damage/status pipeline; cleanse и heal оставить automatic по HP/debuff trigger. |
| **Метатель топоров** | Warrior cleave + Assassin knife fan | Returning axe и fan — хорошая собственная hybrid identity. Отличать от Лучника return/pierce и axe-rain knockback; не копировать knife fan без mechanical difference. |

### Вор

| Подкласс | Старая идея | Рекомендация |
|---|---|---|
| **Ассасин** | Assassin / Shadowhunter / Silent Blade / Venomblade | Самый прямой источник идей: blink echo, poison stacks, teleport chain. Добавить cap на chain targets и не разрешать instant execution боссам обычным damage. |
| **Рейнджер** | Hexweaver brand / Stormrunner chain / Geomancer trap | Mark с consume-on-next-hit и snare zone подходят лучше, чем делать ещё один generic storm mage. Chain — только authored variant с falloff. |
| **Укротитель** | Beastmaster / Pack Howl | Pack buff и automatic command подходят. Нужен cap minions и deterministic target priority; не копировать Dark Communion sacrifice all allies. |
| **Лучник** | Throwing Knives / Piercing / Multishot | Pierce и multishot полезны, но нужны разные mechanical signatures: arrows pierce line, axes return, arrow rain creates slowing zone. Не добавлять duplicate projectile blueprints без пересмотра diversity validator. |

### Маг

| Подкласс | Старая идея | Рекомендация |
|---|---|---|
| **Четыре стихии** | Elementalist / Supernova | Best direct fit. Deterministic fire → ice → lightning → void, один authored status на cast, четыре разных shapes в ultimate. Supernova даёт идею telegraph, не все статусы в одной nova. |
| **Света** | Chronomancer Rewind / Phoenix Heart / Guardian shield | Heal/cleanse/shield и one automatic save подходят. Не копировать по умолчанию Rewind с полным reset cooldowns; определить distinct once-per-encounter rule. |
| **Тьмы** | Hexweaver / World of Pain | Curse stacks, mark transfer и drain — сильная связка. Нужны explicit curse cap, target priority и save/load; self-damage penalty требует отдельного balance review. |
| **Повелитель духов** | Summoner spirits / Bonecaller / Heretic | Spirit cap, aura и summon-on-death хорошо fit. Нужна player-owned summon team/targeting и cleanup; не бесконечные summons и не sacrifice allies. |

### Демонолог

| Подкласс | Старая идея | Рекомендация |
|---|---|---|
| **Привратник ада** | Geomancer / Architect / old trap and portal patterns | Fire wall, portal hazard и demon summon — хорошая zone identity. Использовать telegraph/TTL/safe spacing; не брать rift rewards и loot goblin. |
| **Некромант** | Bonecaller / Army of the Fallen | Raise skeleton on death и soul harvest подходят. Нужны corpse/death event, minion cap и explicit soul-stack cap; не endless army. |
| **Кровавый барон** | Berserker / Vampirism / Bloodthirst / Crimson Tide | Bleeding + lifesteal — direct fit. Лучше bounded low-HP drain и explicit lifesteal cap, чем extreme old max-HP penalties. |
| **Архидемон** | Dragon's Roar / Tempest Rush / Juggernaut | Transformation + area attack — хорошая ultimate identity. Использовать temporary damage/shield buff вместо stun immunity или untargetable phase. |

## 4. Аудит текущих 12 persistent upgrade passives

Текущие идеи в целом хорошие, но перед implementation нужно убрать overlap и определить,
какие effects действительно различаются.

| ID | Verdict | Рекомендация |
|---|---|---|
| `up_blood_memory` | **Keep with clarification** | Automatic proc после damage — useful. Старый `trance` не нужно превращать в бесконечный kill buff; оставить explicit window/cooldown. |
| `up_echo_step` | **Keep** | Silent Blade dash echo поддерживает идею. Использовать только существующий dodge; Q8 perfect dodge остаётся postponed. |
| `up_hunter_mark` | **Keep / adapt** | Hexweaver mark и Assassin's Mark — хороший источник. Определить duration, cap и consume-on-next-hit, чтобы mark не висел бессрочно. |
| `up_shared_fate` | **Keep as one global save** | Phoenix/Undying — подходящий источник. Не позволять одновременно срабатывать с `up_last_light` и ultimate Света без explicit priority. |
| `up_summon_bond` | **Keep / narrow** | Pack Tactics/Soulbound — inspiration. Это должен быть global modifier, а не ещё один duplicate minion-damage passive. |
| `up_element_memory` | **Keep / tag-gate** | Elementalist rotation — inspiration. Apply only to elemental-tagged casts and keep sequence deterministic with explicit cap. |
| `up_gravity_seal` | **Narrow or replace** | Old hook/vortex ideas are not approved as a trio. Не делать pull от каждого ultimate; либо tag only gravity/void, либо заменить другой идеей после согласования. |
| `up_thorn_ward` | **Choose one primary effect** | Old thorn + Spiked Aegis предлагает armor-scaled reflection; текущий slow — другой effect. Не stack both implicitly. |
| `up_last_light` | **Merge/avoid duplication** | Почти дублирует `up_shared_fate` и `mag_light_last_light`. Если нужно сохранить ровно 12, заменить на distinct old-inspired candidate после согласования. |
| `up_hunter_eye` | **Keep** | Piercing + mark/execution — хорошая синергия. Require marked target and cap one additional pierce per hit. |
| `up_grave_debt` | **Keep with cap** | Kill-based procs напоминают Soul Siphon/kill milestones, но current ultimate cooldown reduction distinct. Cap reduction per kill/encounter. |
| `up_class_memory` | **Experimental** | Class mastery/ascension — inspiration, но bonus за разные subclasses поощряет switching и может размыть identity kits. Держать только если switching является intended design. |

### Old synergy candidates для отдельного review

| Old synergy | Куда могло бы подойти | Что нужно решить до runtime |
|---|---|---|
| **Plague Fire** — burning or poisoned foes explode on death | Тьмы, Ассасин, Некромант, Кровавый барон | Poison/bleed definitions, death event, authored inputs; не automatic all-pairs crafting. |
| **Superconductor** — lightning arcs also chill | Четыре стихии, Рейнджер | Deterministic chain order, falloff, target cap and explicit status application. |
| **Spiked Aegis** — thorns scale with armor | Страж | Выбрать между reflection и current slow variant; armor formula не переносить без balance approval. |
| **Pack Tactics** — minions deal more damage | Укротитель, Повелитель духов, Некромант | Owner/team targeting, minion cap and overlap with `up_summon_bond`/kit passives. |
| **Headhunter** — crits against weakened foes | Ассасин, Рейнджер | Execution/crit interaction must use explicit event contracts; не превращать обычный damage в execute. |
| **Storm Orbit** — orbiting blades discharge lightning | Метатель топоров, Лучник, Архидемон | Orbiting deployable is a larger runtime milestone; не добавлять в first slice. |

## 5. Runtime compatibility: что не стоит переоценивать

Текущий engine уже имеет deterministic fixed-step combat, explicit damage/status events,
`instant`/`melee`/`projectile`, pull/knockback, owned-skill automatic scheduling и summon registry.
Но несколько старых идей нельзя считать готовыми только потому, что они есть в inventory:

- **Diversity validator:** текущий generator rejects duplicate active `attackType` values.
  Class kits cannot simply receive many new projectile abilities as renamed copies. Нужна отдельная
  class-aware mechanical-diversity policy перед расширением authored roster.
- **Summons:** `engine/sim/summons.ts` currently supports boss-pattern minions/deployables/hazards,
  but its minion targeting is oriented around player-team targets. Player-owned minions require
  explicit owner/team/targeting and persistence adaptation, not direct reuse of boss spawns.
- **Execution:** `AbilityDef.isExecution` requires an explicit `ExecuteEvent` context. Old instant
  execution cannot be copied as ordinary damage or enabled by changing a number.
- **Statuses:** current content has burning/chilled/frozen/cursed/blessed. `poison`, `bleed`,
  `shield`, healing and mark need actual definitions and combat-pipeline support; a TypeScript
  status union alone is not proof of a live mechanic.
- **Inactive proposals:** old modular foundation and current `INACTIVE_PROPOSAL` pure/execution
  values are not live balance. They are design references only.
- **Controls/economy:** old Q/R/U, consumable keys, shop, Armory and reward drafts are outside
  the current auto-cast/no-production-acquisition contract.

## 6. Recommended next design increment

1. Сохранить текущий roster и structure: 4 heroes × 4 subclasses × 4 abilities = **64**.
2. Не переписывать все kits старыми названиями. Выбрать несколько concept-level changes:
   poison stack detonation для Ассасин, mark consume для Рейнджер/upgrade pool,
   deterministic elemental combo для Четыре стихии, shield/counter для Страж и bounded minion lifecycle.
3. Разрешить overlap в upgrade pool до implementation: один global lethal save, один primary
   thorn effect, tag-gated gravity, и явное отношение `up_class_memory` к class switching.
4. Если нужен первый vertical slice, оставить **Маг → Четыре стихии**: старый Elementalist
   даёт direct mechanical inspiration, а текущий design уже требует deterministic rotation
   и explicit statuses. Runtime начинается только после отдельного согласования.

**Итог:** брать стоит не старый roster и не его числа, а strongest mechanical patterns и
synergy ideas, адаптированные к automatic scheduler, deterministic state и текущим four heroes.
