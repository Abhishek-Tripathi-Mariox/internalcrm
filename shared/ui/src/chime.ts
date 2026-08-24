/**
 * A short synthesised chime — no audio file to load, 404 or cache.
 *
 * Three things make browser audio fail silently, and all three are handled
 * here rather than in every caller:
 *
 * 1. A fresh AudioContext starts *suspended* until the page has been
 *    interacted with. Scheduling against a suspended clock plays nothing, so
 *    the context is resumed first and unlocked on the first gesture.
 * 2. `currentTime` does not advance while suspended, so notes scheduled from
 *    it land in the past. Times are taken after the resume.
 * 3. Browsers cap concurrent AudioContexts (Chrome at six). One shared context
 *    is reused instead of creating one per sound.
 */

type Ctor = typeof AudioContext;

let ctx: AudioContext | null = null;

function context(): AudioContext | null {
  const Ctor: Ctor | undefined =
    typeof window === 'undefined'
      ? undefined
      : (window.AudioContext ??
        (window as unknown as { webkitAudioContext?: Ctor }).webkitAudioContext);
  if (!Ctor) return null;
  if (!ctx || ctx.state === 'closed') ctx = new Ctor();
  return ctx;
}

/**
 * Browsers only let audio start after a gesture. Resuming on the first one
 * anywhere in the app means the context is already awake when an announcement
 * lands — which is the whole point, since nobody clicks *because* of the alert.
 */
if (typeof document !== 'undefined') {
  const unlock = () => {
    void context()?.resume().catch(() => undefined);
  };
  document.addEventListener('pointerdown', unlock, { once: true });
  document.addEventListener('keydown', unlock, { once: true });
}

/** Plays the notes, in Hz, each 180ms apart. Never throws. */
export async function playChime(notes: number[], volume = 0.25): Promise<void> {
  const audio = context();
  if (!audio) return;
  try {
    if (audio.state === 'suspended') await audio.resume();
    // Still asleep means the browser has not seen a gesture yet — the visual
    // alert carries it alone rather than throwing.
    if (audio.state !== 'running') return;

    const start = audio.currentTime;
    notes.forEach((freq, i) => {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const at = start + i * 0.18;
      // Ramped rather than switched — a square-edged tone clicks.
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(volume, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
      osc.connect(gain).connect(audio.destination);
      osc.start(at);
      osc.stop(at + 0.18);
    });
  } catch {
    // No audio device, or the policy refused. Silence is acceptable here.
  }
}

/** The announcement sound: three urgent notes, or two calmer ones. */
export function announcementChime(urgent: boolean): void {
  void playChime(urgent ? [880, 1174, 880] : [660, 880], urgent ? 0.3 : 0.22);
}
