// Browser-independent player preferences. Gameplay sessions never depend on these
// values; the DOM entry point applies them to input and presentation adapters.

export const SETTINGS_STORAGE_KEY = 'polydungeon.settings.v1';

export type FlashingMode = 'normal' | 'no-flashing';

export interface GameSettings {
  audio: boolean;
  haptics: boolean;
  /** Invert both axes for keyboard and touch movement, including dodge direction. */
  invertControls: boolean;
  /** `no-flashing` removes rapid visual pulses while retaining zones and text hints. */
  flashing: FlashingMode;
}

export const DEFAULT_GAME_SETTINGS: Readonly<GameSettings> = Object.freeze({
  audio: true,
  haptics: true,
  invertControls: false,
  flashing: 'normal',
});

export interface SettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Validate persisted data without allowing malformed JSON to break startup. */
export function normalizeGameSettings(value: unknown): GameSettings {
  if (typeof value !== 'object' || value === null) return { ...DEFAULT_GAME_SETTINGS };
  const saved = value as Record<string, unknown>;
  return {
    audio: booleanValue(saved.audio, DEFAULT_GAME_SETTINGS.audio),
    haptics: booleanValue(saved.haptics, DEFAULT_GAME_SETTINGS.haptics),
    invertControls: booleanValue(saved.invertControls, DEFAULT_GAME_SETTINGS.invertControls),
    flashing: saved.flashing === 'no-flashing' ? 'no-flashing' : 'normal',
  };
}

export function loadGameSettings(storage?: SettingsStorage): GameSettings {
  try {
    const target = storage ?? (typeof localStorage === 'undefined' ? undefined : localStorage);
    const raw = target?.getItem(SETTINGS_STORAGE_KEY);
    return raw ? normalizeGameSettings(JSON.parse(raw)) : { ...DEFAULT_GAME_SETTINGS };
  } catch {
    return { ...DEFAULT_GAME_SETTINGS };
  }
}

export function saveGameSettings(settings: GameSettings, storage?: SettingsStorage): void {
  const normalized = normalizeGameSettings(settings);
  try {
    const target = storage ?? (typeof localStorage === 'undefined' ? undefined : localStorage);
    target?.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Storage can be unavailable in private browsing; preferences still apply for
    // this page session and must not interrupt gameplay.
  }
}

export function noFlashing(settings: GameSettings): boolean {
  return settings.flashing === 'no-flashing';
}
