// Original DOM menu/HUD shell. Gameplay state stays in MapSession; this module only
// renders controls and forwards explicit user actions.

import type { HeroClassId } from '../engine/core/hero_abilities.js';
import type { HeroStatId } from '../engine/core/hero_progression.js';
import type { RendererQualityProfile } from './render/renderer3d.js';
import type { MapSession } from './map-session.js';
import {
  HERO_CLASSES,
  heroAscensionName,
  heroKitsForClass,
  isHeroKitUnlocked,
  loadHeroMetaProfile,
  type HeroMetaProfile,
} from './content/hero-classes.js';
import { subclassUnlockForKit } from './content/subclass-unlocks.js';
import { heroProgressionView } from './hero-session.js';
import {
  DEFAULT_GAME_SETTINGS,
  type GameSettings,
} from './settings.js';

export interface HeroSelection {
  classId: HeroClassId;
  /** Omitted means the base class; a subclass requires an achievement unlock. */
  subclassId?: string;
}

export interface MainMenuOptions {
  onStart(selection: HeroSelection): void;
  onContinue(): void;
  onResume(): void;
  canResume(): boolean;
  onSave(): void;
  onLoad(): void;
  onDeleteSave(): void;
  hasSave(): boolean;
  getQuality(): RendererQualityProfile;
  setQuality(profile: RendererQualityProfile): void;
  getCameraDistance(): number;
  setCameraDistance(distance: number): void;
  /** Optional for lightweight embedders; the browser entry point supplies these. */
  getSettings?(): GameSettings;
  setSettings?(patch: Partial<GameSettings>): void;
}

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`menu element #${id} is missing`);
  return found as T;
}

function button(label: string, className = 'menu-button'): HTMLButtonElement {
  const result = document.createElement('button');
  result.type = 'button';
  result.className = className;
  result.textContent = label;
  return result;
}

export interface MainMenuController {
  open(): void;
  close(): void;
  isOpen(): boolean;
  refresh(): void;
  getSelection(): HeroSelection | undefined;
  select(selection: HeroSelection): void;
  showMessage(text: string): void;
}

export function createMainMenu(options: MainMenuOptions): MainMenuController {
  const root = element('main-menu');
  const mainView = element('menu-main-view');
  const settingsView = element('menu-settings-view');
  const referenceView = element('menu-reference-view');
  const classList = element('class-list');
  const subclassList = element('subclass-list');
  const start = element<HTMLButtonElement>('menu-start');
  const continueButton = element<HTMLButtonElement>('menu-continue');
  const resumeButton = element<HTMLButtonElement>('menu-resume');
  const deleteButton = element<HTMLButtonElement>('menu-delete');
  const message = element('menu-message');
  const quality = element<HTMLSelectElement>('menu-quality');
  const camera = element<HTMLInputElement>('menu-camera');
  const audio = element<HTMLInputElement>('menu-audio');
  const haptics = element<HTMLInputElement>('menu-haptics');
  const invertControls = element<HTMLSelectElement>('menu-invert-controls');
  const flashing = element<HTMLSelectElement>('menu-flashing');
  const reference = element('reference-content');
  let settings: GameSettings = options.getSettings?.() ?? { ...DEFAULT_GAME_SETTINGS };
  let profile: HeroMetaProfile = loadHeroMetaProfile();
  let selection: HeroSelection | undefined;
  let deleteArmed = false;
  let deleteTimer: ReturnType<typeof setTimeout> | undefined;
  let open = false;

  function disarmDelete(): void {
    deleteArmed = false;
    deleteButton.classList.remove('armed');
    deleteButton.textContent = 'Удалить сохранение';
    if (deleteTimer !== undefined) clearTimeout(deleteTimer);
    deleteTimer = undefined;
  }

  function showMessage(text: string): void {
    message.textContent = text;
  }

  function updateSettings(patch: Partial<GameSettings>): void {
    settings = { ...settings, ...patch };
    options.setSettings?.(patch);
  }

  function refreshSettingsControls(): void {
    audio.checked = settings.audio;
    haptics.checked = settings.haptics;
    invertControls.value = settings.invertControls ? 'inverted' : 'default';
    flashing.value = settings.flashing;
  }

  function showMain(): void {
    mainView.hidden = false;
    settingsView.hidden = true;
    referenceView.hidden = true;
    disarmDelete();
  }

  function select(next: HeroSelection): void {
    if (!HERO_CLASSES.some((info) => info.id === next.classId)) return;
    if (next.subclassId === undefined) {
      selection = { classId: next.classId };
      showMessage('');
      render();
      return;
    }
    const kit = heroKitsForClass(next.classId).find((candidate) => candidate.id === next.subclassId);
    if (!kit || !isHeroKitUnlocked(profile, kit.id)) return;
    selection = { classId: next.classId, subclassId: kit.id };
    showMessage('');
    render();
  }

  function renderClasses(): void {
    classList.replaceChildren();
    for (const info of HERO_CLASSES) {
      const card = button(info.name, 'class-card');
      card.setAttribute('aria-pressed', String(selection?.classId === info.id));
      const title = document.createElement('strong');
      title.textContent = info.name;
      const description = document.createElement('span');
      description.textContent = info.description;
      card.append(title, description);
      card.addEventListener('click', () => {
        // Choosing a broad class starts base-only; never silently grant its first
        // subclass kit. An unlocked subclass can be chosen explicitly below.
        selection = { classId: info.id };
        showMessage('');
        render();
      });
      classList.appendChild(card);
    }
  }

  function renderSubclasses(): void {
    subclassList.replaceChildren();
    if (!selection) {
      const hint = document.createElement('p');
      hint.className = 'menu-disclaimer';
      hint.textContent = 'Сначала выберите один из четырёх базовых классов.';
      subclassList.appendChild(hint);
      return;
    }
    for (const kit of heroKitsForClass(selection.classId)) {
      const unlocked = isHeroKitUnlocked(profile, kit.id);
      const card = button(kit.name, `subclass-card${unlocked ? '' : ' locked'}`);
      card.disabled = !unlocked;
      card.setAttribute('aria-pressed', String(selection.subclassId === kit.id));
      const small = document.createElement('small');
      const requirement = subclassUnlockForKit(kit.id);
      const kills = profile.subclassKills?.[kit.id] ?? 0;
      small.textContent = unlocked
        ? `Открыт за достижения${requirement ? ` · ${kills}/${requirement.requiredKills}` : ''}`
        : requirement
          ? `Убийства: ${kills}/${requirement.requiredKills} · ${requirement.mobs.map((mob) => mob.name).join(' / ')} / ${requirement.bossName}`
          : 'Будущий сабкласс · критерий не задан';
      card.appendChild(small);
      card.addEventListener('click', () => {
        if (!unlocked) return;
        selection = { classId: selection!.classId, subclassId: kit.id };
        showMessage('');
        render();
      });
      subclassList.appendChild(card);
    }
  }

  function renderReference(): void {
    const heading = (text: string): HTMLHeadingElement => {
      const node = document.createElement('h2');
      node.textContent = text;
      return node;
    };
    const paragraph = (text: string): HTMLParagraphElement => {
      const node = document.createElement('p');
      node.textContent = text;
      return node;
    };
    const list = (items: readonly string[]): HTMLUListElement => {
      const node = document.createElement('ul');
      for (const item of items) {
        const entry = document.createElement('li');
        entry.textContent = item;
        node.appendChild(entry);
      }
      return node;
    };
    reference.replaceChildren(
      heading('Управление'),
      paragraph('WASD / стрелки — движение, Space — уклонение. Атаки и способности автоматические; новых ability-кнопок нет.'),
      heading('XP и уровни'),
      paragraph('Обычный враг или минион — 1 XP, элита — 5 XP, босс — 20 XP. Стоимость перехода L → L+1: L × (L+1) / 2.'),
      list(['Предварительные баланс-параметры: пассив — уровни 1, 4, 8, 12; первый навык — 2, 6, 9, 13; второй навык — 3, 7, 11, 14; ultimate — 5, 10, 15, 20.', 'Предварительный ограничитель максимального уровня героя: 30.']),
      heading('Награда за комнату'),
      paragraph('После зачистки обычной release-комнаты (tutorial или mob) показываются три seeded offers. Выберите один навык; выход откроется после выбора. Boss, elite, combined и test-mode награды не добавляют.'),
      heading('Ручной выбор характеристик'),
      paragraph('Предварительный график: на уровнях 16–19 и 21–29 игрок выбирает ровно одну характеристику: атаку, защиту или скорость. Выбор показывается в текущем HUD.'),
      heading('Трансцендент (прототип)'),
      paragraph('Предварительный прототип: на уровне 30 открытые способности текущего набора получают +1 уровень усиления, а герой получает тематический mesh сабкласса. Финальные правила передачи между сабклассами и визуальное оформление остаются дизайном.'),
      heading('Сабклассы'),
      paragraph('Базовый класс доступен сразу без сабкласса. Для каждого сабкласса есть три уникальных моба и именной босс; их убийства увеличивают общий счётчик этого сабкласса. При достижении порога сабкласс открывается и сохраняется в профиле. Порог, статы встреч и базовые атаки — предварительный прототип, а не финальный баланс.'),
    );
  }

  function render(): void {
    if (selection?.subclassId !== undefined) {
      const kit = heroKitsForClass(selection.classId).find((candidate) => candidate.id === selection!.subclassId);
      // A stale or newly locked subclass selection falls back to base-only, never
      // to a free kit that happens to be first in the roster.
      if (!kit || !isHeroKitUnlocked(profile, kit.id)) selection = { classId: selection.classId };
    }
    renderClasses();
    renderSubclasses();
    start.disabled = !selection;
    continueButton.hidden = !options.hasSave();
    resumeButton.hidden = !options.canResume();
    deleteButton.textContent = deleteArmed ? 'Подтвердите удаление' : 'Удалить сохранение';
    deleteButton.classList.toggle('armed', deleteArmed);
  }

  start.addEventListener('click', () => {
    if (!selection) {
      showMessage('Выберите базовый класс перед началом забега.');
      return;
    }
    options.onStart({ ...selection });
  });
  continueButton.addEventListener('click', () => options.onContinue());
  resumeButton.addEventListener('click', () => options.onResume());
  element('menu-settings').addEventListener('click', () => {
    mainView.hidden = true;
    settingsView.hidden = false;
    referenceView.hidden = true;
    quality.value = options.getQuality();
    camera.value = String(options.getCameraDistance());
    settings = options.getSettings?.() ?? settings;
    refreshSettingsControls();
  });
  element('menu-reference').addEventListener('click', () => {
    mainView.hidden = true;
    settingsView.hidden = true;
    referenceView.hidden = false;
    renderReference();
  });
  for (const back of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-menu-back]'))) {
    back.addEventListener('click', showMain);
  }
  quality.addEventListener('change', () => options.setQuality(quality.value as RendererQualityProfile));
  camera.addEventListener('input', () => options.setCameraDistance(Number(camera.value)));
  audio.addEventListener('change', () => updateSettings({ audio: audio.checked }));
  haptics.addEventListener('change', () => updateSettings({ haptics: haptics.checked }));
  invertControls.addEventListener('change', () => {
    updateSettings({ invertControls: invertControls.value === 'inverted' });
  });
  flashing.addEventListener('change', () => {
    updateSettings({ flashing: flashing.value === 'no-flashing' ? 'no-flashing' : 'normal' });
  });
  element('menu-save').addEventListener('click', () => {
    options.onSave();
    render();
  });
  element('menu-load').addEventListener('click', () => options.onLoad());
  deleteButton.addEventListener('click', () => {
    if (!deleteArmed) {
      deleteArmed = true;
      render();
      showMessage('Дисклеймер: будет удалён сохранённый забег. Достижения, счётчики и открытые сабклассы останутся. Нажмите ещё раз для подтверждения.');
      deleteTimer = setTimeout(() => {
        disarmDelete();
        showMessage('Подтверждение удаления истекло.');
      }, 7000);
      return;
    }
    disarmDelete();
    options.onDeleteSave();
    showMessage('Сохранённый забег удалён. Достижения, счётчики и открытые сабклассы сохранены.');
    render();
  });

  return {
    open(): void {
      open = true;
      root.hidden = false;
      profile = loadHeroMetaProfile();
      settings = options.getSettings?.() ?? settings;
      refreshSettingsControls();
      showMain();
      render();
    },
    close(): void {
      open = false;
      root.hidden = true;
      disarmDelete();
    },
    isOpen(): boolean {
      return open;
    },
    refresh(): void {
      profile = loadHeroMetaProfile();
      render();
    },
    getSelection(): HeroSelection | undefined {
      return selection ? { ...selection } : undefined;
    },
    select,
    showMessage,
  };
}

export interface StatChoiceController {
  refresh(): void;
}

/** Render one manual choice per pending hero level in the current play HUD. */
export function createStatChoiceController(
  getSession: () => MapSession,
  onChoose: (stat: HeroStatId) => void,
): StatChoiceController {
  const root = element('stat-choice');
  let signature = '';
  function refresh(): void {
    const session = getSession();
    const component = session.player.components.heroProgression;
    const pending = component?.pendingStatChoices ?? [];
    if (pending.length === 0) {
      root.hidden = true;
      root.replaceChildren();
      signature = '';
      return;
    }
    const next = pending[0];
    const nextSignature = `${session.player.id}|${next}|${pending.join(',')}|${component?.heroClass}`;
    if (nextSignature === signature) return;
    signature = nextSignature;
    const view = heroProgressionView(session, heroAscensionName(component?.subclassId));
    if (!view) {
      root.hidden = true;
      return;
    }
    const title = document.createElement('h2');
    title.textContent = `Уровень ${next}: выберите характеристику`;
    const description = document.createElement('p');
    description.textContent = `Останется выборов: ${pending.length}. Одна характеристика за уровень; способность-кнопок нет.`;
    const buttons = document.createElement('div');
    buttons.className = 'stat-choice-buttons';
    const labels: Record<HeroStatId, string> = { attack: 'Атака', defense: 'Защита', speed: 'Скорость' };
    for (const stat of ['attack', 'defense', 'speed'] as const) {
      const choice = button(labels[stat], '');
      choice.type = 'button';
      const increment = document.createElement('small');
      increment.textContent = `+${view.statIncrements[stat]}`;
      choice.appendChild(increment);
      choice.addEventListener('click', () => {
        onChoose(stat);
        signature = '';
        refresh();
      });
      buttons.appendChild(choice);
    }
    root.replaceChildren(title, description, buttons);
    root.hidden = false;
  }
  return { refresh };
}
