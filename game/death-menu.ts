// DOM-only post-death menu. Gameplay attribution lives in RunState; this controller
// renders it and forwards explicit user choices to the browser entry point.

import type { DeathLogEntry } from './death-log.js';

export interface DeathMenuOptions {
  getLog(): DeathLogEntry | undefined;
  onSameHero(): void;
  onDifferentHero(): void;
  onExit(): void;
}

export interface DeathMenuController {
  open(): void;
  close(): void;
  isOpen(): boolean;
  refresh(): void;
}

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`death menu element #${id} is missing`);
  return found as T;
}

function formatTime(timeMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(timeMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function locationLabel(entry: DeathLogEntry): string {
  if (entry.arenaId) return `Arena · ${entry.arenaId}`;
  if (entry.roomPresetId) return `${entry.roomPresetId}${entry.roomId ? ` · ${entry.roomId}` : ''}`;
  return 'Map';
}

export function createDeathMenu(options: DeathMenuOptions): DeathMenuController {
  const root = element('death-menu');
  const mainView = element('death-main-view');
  const logView = element('death-log-view');
  const restartChoices = element('death-restart-choices');
  const logContent = element('death-log-content');
  const sameHero = element<HTMLButtonElement>('death-same-hero');
  let open = false;

  function showMain(): void {
    mainView.hidden = false;
    logView.hidden = true;
    restartChoices.hidden = true;
  }

  function row(label: string, value: string, field: string): HTMLDivElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'death-log-row';
    const key = document.createElement('dt');
    key.textContent = label;
    const val = document.createElement('dd');
    val.textContent = value;
    val.dataset.deathField = field;
    val.dataset.deathValue = value;
    wrapper.append(key, val);
    return wrapper;
  }

  function renderLog(): void {
    const entry = options.getLog();
    if (!entry) {
      const missing = document.createElement('p');
      missing.className = 'death-log-empty';
      missing.textContent = 'Death details are unavailable for this session.';
      logContent.replaceChildren(missing);
      return;
    }
    const hero = [entry.heroClass, entry.subclassId].filter(Boolean).join(' / ') || 'Unknown hero';
    const damage = entry.damageType
      ? `${entry.damageType}${entry.element ? ` / ${entry.element}` : ''}${entry.amount !== undefined ? ` · ${entry.amount}` : ''}`
      : '—';
    const list = document.createElement('dl');
    list.className = 'death-log-list';
    list.append(
      row('Hero', hero, 'hero'),
      row('Level at death', String(entry.level), 'level'),
      row('XP', `${entry.xp} / ${entry.xpThreshold}`, 'xp'),
      row('Location', locationLabel(entry), 'location'),
      row('Time', formatTime(entry.timeMs), 'time'),
      row('Cause', entry.cause, 'cause'),
      row('Source', `${entry.sourceName} (${entry.sourceId})`, 'source'),
      row('Ability', entry.abilityId ?? '—', 'ability'),
      row('Damage', damage, 'damage'),
      row('Position', `${entry.position.x.toFixed(2)}, ${entry.position.y.toFixed(2)}`, 'position'),
    );
    logContent.replaceChildren(list);
  }

  function showLog(): void {
    mainView.hidden = true;
    logView.hidden = false;
    restartChoices.hidden = true;
    renderLog();
  }

  element<HTMLButtonElement>('death-restart').addEventListener('click', () => {
    restartChoices.hidden = !restartChoices.hidden;
    if (!restartChoices.hidden) sameHero.focus();
  });
  sameHero.addEventListener('click', () => options.onSameHero());
  element<HTMLButtonElement>('death-different-hero').addEventListener('click', () => options.onDifferentHero());
  element<HTMLButtonElement>('death-restart-back').addEventListener('click', () => {
    restartChoices.hidden = true;
  });
  element<HTMLButtonElement>('death-view-log').addEventListener('click', showLog);
  element<HTMLButtonElement>('death-log-back').addEventListener('click', showMain);
  element<HTMLButtonElement>('death-exit').addEventListener('click', () => options.onExit());

  return {
    open(): void {
      if (!open) showMain();
      open = true;
      root.hidden = false;
      renderLog();
    },
    close(): void {
      open = false;
      root.hidden = true;
      restartChoices.hidden = true;
    },
    isOpen(): boolean {
      return open;
    },
    refresh(): void {
      if (open && !logView.hidden) renderLog();
    },
  };
}
