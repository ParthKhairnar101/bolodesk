export type VoiceStartupStage =
  | 'microphone_acquired'
  | 'greeting_synthesis'
  | 'greeting_playback'
  | 'vad_prepared'
  | 'vad_activated'
  | 'first_listening';

function isDevMode(): boolean {
  try {
    const env = (import.meta as { env?: { DEV?: boolean } }).env;
    return env?.DEV === true;
  } catch {
    return false;
  }
}

export function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * Development-only timing instrumentation for the initial voice-listening startup
 * sequence. Logs elapsed milliseconds per stage via console.debug in dev builds only
 * (Vite statically replaces import.meta.env.DEV with false in production builds).
 * Never logs audio, transcripts, or personal information — stage names and timings only.
 */
export function reportVoiceStartupStage(stage: VoiceStartupStage, elapsedMs: number): void {
  if (!isDevMode() || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
    return;
  }
  console.debug(`[voice-startup] ${stage}: ${Math.round(elapsedMs)}ms`);
}
