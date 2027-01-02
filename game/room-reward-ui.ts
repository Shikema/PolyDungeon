// DOM adapter for the room-clear acquisition choice. Gameplay state and acquisition
// stay in run-session/engine; this module only renders the saved offer snapshots.

import type { AbilityOffer } from '../engine/core/ability-pool.js';
import { hasLivingMapEnemies, type MapSession } from './map-session.js';
import { pendingRunRoomReward } from './run-state.js';

export interface RoomRewardController {
  refresh(): void;
}

function effectText(offer: AbilityOffer): string {
  const parts: string[] = [];
  if (offer.effect.passive) {
    parts.push(Object.entries(offer.effect.passive).map(([key, value]) => `${key} ×${value}`).join(', '));
  }
  if (offer.effect.ability?.baseAmount !== undefined) {
    parts.push(`damage ${offer.effect.ability.baseAmount}`);
  }
  if (offer.effect.ability?.cooldownMs !== undefined) {
    parts.push(`cooldown ${offer.effect.ability.cooldownMs} ms`);
  }
  if (offer.effect.trigger) parts.push(`auto · ${offer.effect.trigger.when}`);
  return parts.filter(Boolean).join(' · ') || offer.slots.join(' / ');
}

/** Render one mandatory choice per pending ordinary-room reward. */
export function createRoomRewardController(
  getSession: () => MapSession,
  onChoose: (catalogId: string) => void,
): RoomRewardController {
  const root = document.getElementById('room-reward') as HTMLElement;
  if (!root) throw new Error('room reward element #room-reward is missing');
  let signature = '';

  function hide(): void {
    root.hidden = true;
    root.replaceChildren();
    signature = '';
  }

  function refresh(): void {
    const session = getSession();
    const run = session.run;
    const reward = pendingRunRoomReward(run);
    const statChoicePending = (session.player.components.heroProgression?.pendingStatChoices.length ?? 0) > 0;
    // Manual stat choices are resolved first; the room reward remains saved and
    // appears immediately afterwards. Neither choice advances the simulation.
    if (!run || !reward || statChoicePending || session.activeArenaId || session.stress) {
      hide();
      return;
    }
    const enemiesAlive = hasLivingMapEnemies(session);
    const nextSignature = `${run.currentRoomId}|${enemiesAlive ? 'reinforced' : 'clear'}|${reward.offers.map((offer) =>
      `${offer.catalogId}:${offer.skillId}:${offer.level}`).join('|')}`;
    if (nextSignature === signature) return;
    signature = nextSignature;

    const title = document.createElement('h2');
    title.id = 'room-reward-title';
    title.textContent = enemiesAlive
      ? 'Комната требует повторной зачистки'
      : 'Комната зачищена — выберите навык';
    const description = document.createElement('p');
    description.textContent = enemiesAlive
      ? 'Живой враг заблокировал награду. Выбор сохранён; зачистите комнату повторно.'
      : 'Награда за обычную room: один из доступных seeded offers (до трёх). Это выбор награды, не ability-кнопка.';
    const offers = document.createElement('div');
    offers.className = 'room-reward-offers';
    for (const offer of reward.offers) {
      const choice = document.createElement('button');
      choice.type = 'button';
      choice.className = 'room-reward-offer';
      choice.disabled = enemiesAlive;
      choice.dataset.offerId = offer.catalogId;
      choice.setAttribute('aria-label', `Выбрать ${offer.skillId}, уровень ${offer.level}`);
      const name = document.createElement('strong');
      name.textContent = `${offer.skillId} · L${offer.level}`;
      const meta = document.createElement('small');
      meta.textContent = `${offer.rarity} · tier ${offer.tier} · ${offer.family}`;
      const effect = document.createElement('span');
      effect.textContent = effectText(offer);
      choice.append(name, meta, effect);
      choice.addEventListener('click', () => {
        if (enemiesAlive) return;
        onChoose(offer.catalogId);
        signature = '';
        refresh();
      });
      offers.appendChild(choice);
    }
    const card = document.createElement('section');
    card.className = 'room-reward-card';
    card.append(title, description, offers);
    root.replaceChildren(card);
    root.hidden = false;
  }

  return { refresh };
}
