// Small browser-only audio/haptic feedback adapter. It deliberately has no
// simulation imports: sound and vibration are presentation, never game state.

import type { GameSettings } from './settings.js';

export type FeedbackKind = 'ui' | 'dodge' | 'hit';

interface AudioContextConstructor {
  new(): AudioContext;
}

export interface BrowserFeedback {
  /** Call from a user gesture so browsers permit subsequent WebAudio playback. */
  unlock(): void;
  play(kind: FeedbackKind): void;
}

function haptic(settings: GameSettings, pattern: number | number[]): void {
  if (!settings.haptics || typeof navigator === 'undefined') return;
  const vibrate = (navigator as Navigator & { vibrate?: (value: number | number[]) => boolean }).vibrate;
  if (typeof vibrate !== 'function') return;
  try {
    vibrate.call(navigator, pattern);
  } catch {
    // Some embedded browsers expose vibrate but reject it outside a gesture.
  }
}

/** Create an audio/haptic adapter with safe no-op behavior outside a browser. */
export function createBrowserFeedback(getSettings: () => GameSettings): BrowserFeedback {
  let context: AudioContext | undefined;

  function unlock(): void {
    if (!getSettings().audio || typeof window === 'undefined') return;
    try {
      const audioWindow = window as typeof window & { webkitAudioContext?: AudioContextConstructor };
      const Constructor = window.AudioContext ?? audioWindow.webkitAudioContext;
      if (!Constructor) return;
      context ??= new Constructor();
      if (context.state === 'suspended') void context.resume().catch(() => undefined);
    } catch {
      // Audio is optional; a blocked AudioContext must not block input.
    }
  }

  function tone(frequency: number, durationMs: number, volume: number): void {
    if (!getSettings().audio || typeof window === 'undefined') return;
    try {
      unlock();
      if (!context || context.state === 'closed') return;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const now = context.currentTime;
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(frequency, now);
      gain.gain.setValueAtTime(volume, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + durationMs / 1000);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(now);
      oscillator.stop(now + durationMs / 1000);
    } catch {
      // Keep the game usable when audio is unavailable or autoplay is blocked.
    }
  }

  return {
    unlock,
    play(kind: FeedbackKind): void {
      const settings = getSettings();
      if (kind === 'dodge') {
        tone(420, 70, 0.025);
        haptic(settings, 18);
      } else if (kind === 'hit') {
        tone(120, 110, 0.035);
        haptic(settings, [20, 35, 20]);
      } else {
        tone(620, 45, 0.018);
      }
    },
  };
}
