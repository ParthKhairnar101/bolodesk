import type { SupportedLanguage } from '../types';

export interface VoiceGreetingMessage {
  id: string;
  content: string;
  language: SupportedLanguage;
}

export interface RunVoiceInputStartDeps<TStream = MediaStream> {
  sessionId: string;
  greetingMessage: VoiceGreetingMessage | null;
  playedMessageIds: Set<string>;
  greetingHandledSessions: Set<string>;
  requestMicrophone: () => Promise<TStream>;
  releaseMicrophone?: (stream: TStream) => void;
  playGreeting: (msg: VoiceGreetingMessage) => Promise<void>;
  startMediaRecorder: (stream: TStream) => void;
  startRecordingTimer: () => void;
  onPlayingGreetingChange: (playing: boolean) => void;
  onGreetingError: (message: string) => void;
  isStale?: () => boolean;
}

export interface RunVoiceInputStartResult {
  started: boolean;
  playedGreeting: boolean;
  aborted: boolean;
}

export function shouldPlayInitialGreeting(
  sessionId: string,
  greetingId: string | null | undefined,
  playedMessageIds: Set<string>,
  greetingHandledSessions: Set<string>
): boolean {
  if (!sessionId || !greetingId) {
    return false;
  }
  if (greetingHandledSessions.has(sessionId)) {
    return false;
  }
  if (playedMessageIds.has(greetingId)) {
    return false;
  }
  return true;
}

export async function runVoiceInputStartSequence<TStream = MediaStream>(
  deps: RunVoiceInputStartDeps<TStream>
): Promise<RunVoiceInputStartResult> {
  const stream = await deps.requestMicrophone();

  if (deps.isStale?.()) {
    deps.releaseMicrophone?.(stream);
    return { started: false, playedGreeting: false, aborted: true };
  }

  const greeting = deps.greetingMessage;
  const shouldPlay = shouldPlayInitialGreeting(
    deps.sessionId,
    greeting?.id,
    deps.playedMessageIds,
    deps.greetingHandledSessions
  );

  if (greeting) {
    deps.greetingHandledSessions.add(deps.sessionId);
  }

  let playedGreeting = false;
  if (shouldPlay && greeting) {
    deps.onPlayingGreetingChange(true);
    try {
      await deps.playGreeting(greeting);
      deps.playedMessageIds.add(greeting.id);
      playedGreeting = true;
    } catch (err) {
      if (!deps.isStale?.()) {
        const reason =
          err instanceof Error && err.message
            ? err.message
            : 'Welcome message audio could not be played.';
        deps.onGreetingError(`${reason} Proceeding with voice recording.`);
      }
    } finally {
      deps.onPlayingGreetingChange(false);
    }

    if (deps.isStale?.()) {
      deps.releaseMicrophone?.(stream);
      return { started: false, playedGreeting, aborted: true };
    }
  }

  try {
    deps.startMediaRecorder(stream);
    deps.startRecordingTimer();
  } catch (err) {
    deps.releaseMicrophone?.(stream);
    throw err;
  }

  return { started: true, playedGreeting, aborted: false };
}
