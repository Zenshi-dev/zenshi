/**
 * Subtle, zero-asset WebAudio harmonic cues for long-turn completion and
 * human-in-the-loop approval prompts.
 */

let sharedAudioCtx: AudioContext | null = null;
let lastCueTimestamp = 0;
const CUE_COOLDOWN_MS = 900;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (typeof Ctor !== "function") return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (sharedAudioCtx.state === "suspended") {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

function scheduleSoftTone(
  ctx: AudioContext,
  freqHz: number,
  startOffsetSec: number,
  durationSec: number,
  peakGain: number,
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freqHz, ctx.currentTime + startOffsetSec);

  const t0 = ctx.currentTime + startOffsetSec;
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(peakGain, t0 + 0.014);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + durationSec + 0.01);
}

/**
 * Soft ascending fifth chime played when an active turn settles cleanly.
 */
export function playCompletionCue(): void {
  const now = Date.now();
  if (now - lastCueTimestamp < CUE_COOLDOWN_MS) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  lastCueTimestamp = now;
  try {
    scheduleSoftTone(ctx, 523.25, 0, 0.11, 0.038);
    scheduleSoftTone(ctx, 783.99, 0.065, 0.16, 0.042);
  } catch {
    // Ignore audio device errors in headless environments
  }
}

/**
 * Gentle two-tap marimba cue played when a session pauses for user approval or input.
 */
export function playApprovalNeededCue(): void {
  const now = Date.now();
  if (now - lastCueTimestamp < CUE_COOLDOWN_MS) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  lastCueTimestamp = now;
  try {
    scheduleSoftTone(ctx, 659.25, 0, 0.09, 0.045);
    scheduleSoftTone(ctx, 587.33, 0.08, 0.13, 0.045);
  } catch {
    // Ignore audio device errors in headless environments
  }
}
