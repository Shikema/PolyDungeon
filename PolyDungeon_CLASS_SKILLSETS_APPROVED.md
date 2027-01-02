# PolyDungeon — утверждённый roster способностей сабклассов

**Status:** **APPROVED DESIGN / IMPLEMENTATION REQUIRED**, 2026-12-30.

Пользователь явно подтвердил все **64 current subclass ability bindings** ниже. Это
фиксация утверждённого дизайна и обязательство реализовать его, а не заявление о том,
что все механики уже live или финально сбалансированы.

Машиночитаемый источник полных authored fields — `game/content/hero-kits.ts`.
Этот документ — человекочитаемая запись одобрения и контрольный список. Актуальный
статус реализации — `PolyDungeon_STATUS.md`.

## Правило фиксации

- В каждом kit: **1 passive + 2 short automatic abilities + 1 ultimate**; всего
  **16 kits × 4 = 64 abilities**.
- Нельзя переименовывать, удалять, заменять или тихо перерабатывать approved ID,
  названия, слоты, механики, триггеры, targeting, priority и details.
- Не копировать conflicting старые ID/механики из
  `PolyDungeon_CLASS_SKILLSETS_DRAFT.md` или `PolyDungeon_CLASS_ABILITY_DESIGN.md`.
  Draft сохраняется как итеративная запись пользовательских corrections и detailed design;
  его уникальные записи нельзя удалять или заменять без согласования. При конфликте approved
  roster контролирует текущий roster, а расхождение требует явного reconcile с пользователем.
- `combat` может меняться только по мере фактической реализации approved mechanic.
  Это не разрешает менять дизайн. Numeric damage/cooldown/balance остаются provisional
  до отдельного одобрения.
- Если для реализации нужно изменить authored design, агент должен остановиться,
  показать точный old/new diff и получить явное подтверждение пользователя **до** edits.

## Утверждённый roster — 16 kits / 64 abilities

### Воин

| Kit | Passive | Short 1 | Short 2 | Ultimate |
|---|---|---|---|---|
| **Берсерк** `war_berserk` | `war_berserk_fury` — Кровавая ярость | `war_berserk_rend` — Рваный удар | `war_berserk_ground_pound` — Удар о землю | `war_berserk_red_storm` — Красная буря |
| **Страж** `war_guard` | `war_guard_stance` — Неподвижная стена | `war_guard_shield_bash` — Щитовой удар | `war_guard_taunt` — Провокация | `war_guard_last_stand` — Последний рубеж |
| **Палладин** `war_paladin` | `war_paladin_blessing` — Благословенный огонь | `war_paladin_light_strike` — Световой удар | `war_paladin_cleanse` — Очищение | `war_paladin_judgment` — Суд Божий |
| **Метатель топоров** `war_axe` | `war_axe_marksman` — Меткая рука | `war_axe_return` — Возвращающийся топор | `war_axe_spin` — Топорный разворот | `war_axe_rain` — Дождь топоров |

### Вор

| Kit | Passive | Short 1 | Short 2 | Ultimate |
|---|---|---|---|---|
| **Ассасин** `rog_assassin` | `rog_assassin_shadow` — Тень | `rog_assassin_shadow_strike` — Теневой удар | `rog_assassin_smoke_bomb` — Дымовая шашка | `rog_assassin_shadow_burst` — Теневой разрыв |
| **Рейнджер** `rog_ranger` | `rog_ranger_tracker` — Следопыт | `rog_ranger_snare` — Обездвиживающая ловушка | `rog_ranger_web` — Ловчая сеть | `rog_ranger_long_shot` — Дальний выстрел |
| **Укротитель** `rog_tamer` | `rog_tamer_bond` — Узы зверя | `rog_tamer_call` — Призыв зверя | `rog_tamer_command` — Команда | `rog_tamer_pack` — Стая |
| **Лучник** `rog_archer` | `rog_archer_precision` — Точность | `rog_archer_pierce` — Проникающая стрела | `rog_archer_multishot` — Мультишот | `rog_archer_crossfire` — Перекрёстный огонь |

### Маг

| Kit | Passive | Short 1 | Short 2 | Ultimate |
|---|---|---|---|---|
| **Четыре стихии** `mag_elements` | `mag_elements_rotation` — Ротация стихий | `mag_elements_bolt` — Стихийный снаряд | `mag_elements_nova` — Стихийная нова | `mag_elements_convergence` — Схождение стихий |
| **Света** `mag_light` | `mag_light_resonance` — Световой резонанс | `mag_light_ray` — Луч света | `mag_light_heal` — Исцеление | `mag_light_last_light` — Последний свет |
| **Тьмы** `mag_dark` | `mag_dark_pact` — Теневой пакт | `mag_dark_bolt` — Теневой снаряд | `mag_dark_consume` — Поглощение проклятия | `mag_dark_abyss` — Бездна |
| **Повелитель духов** `mag_spirit` | `mag_spirit_aura` — Духовная аура | `mag_spirit_call` — Призыв духа | `mag_spirit_lance` — Духовное копьё | `mag_spirit_funeral` — Похороны душ |

### Демонолог

| Kit | Passive | Short 1 | Short 2 | Ultimate |
|---|---|---|---|---|
| **Привратник ада** `dem_gate` | `dem_gate_soul_reaper` — Душегуб | `dem_gate_cerberus` — Цербер | `dem_gate_succubus` — Суккуб | `dem_gate_chaos_rider` — Всадник Хаоса |
| **Некромант** `dem_necro` | `dem_necro_curse_aura` — Аура порчи | `dem_necro_bone` — Костяной снаряд | `dem_necro_raise` — Поднять труп | `dem_necro_bone_vortex` — Вихрь костей |
| **Кровавый барон** `dem_blood` | `dem_blood_thirst` — Жажда крови | `dem_blood_corpse_burst` — Взрыв трупов | `dem_blood_cursed_blood` — Проклятая кровь | `dem_blood_sacrifice` — Кровавый обряд |
| **Архидемон** `dem_arch` | `dem_arch_hell_step` — Адская поступь | `dem_arch_devil_claws` — Когти дьявола | `dem_arch_fire_breath` — Огненное дыхание | `dem_arch_hellstorm` — Адский вихрь |

Полные authored mechanics, triggers, targeting и details для каждого ID находятся в
`game/content/hero-kits.ts`; они являются частью этой фиксации.

## Базовые классы — отдельная текущая задача

Четыре существующие automatic basic attacks остаются отдельными от этих 64 abilities:

- Воин: `war_basic_cleave` — Широкий мечевой замах.
- Вор: `rog_basic_dual_slash` — Двойной укол.
- Маг: `mag_basic_arcane_bolt` — Арканный снаряд.
- Демонолог: `dem_basic_demon_claw` — Демонический коготь.

Текущий этап — спроектировать полные наборы базовых классов по той же структуре
**passive + 2 short + ultimate**, отдельно от сабклассов. В репозитории на момент
фиксации нет утверждённых полных base-class kit rows; basic attacks сами по себе не
доказывают завершённость базовых классов. Новые base-class abilities требуют
согласования с пользователем и не входят в этот approved subclass freeze.
