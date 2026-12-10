import type {
  BusinessConfig,
  ChatMessage,
  ConversationSession,
  ServiceRequestRecord,
  SupportedLanguage,
  VoiceTranscribeResponse,
} from '../types.ts';
import {
  convertFloat32ToMono16kWav,
  TARGET_SAMPLE_RATE,
  VadAudioSegmentError,
} from './voiceAdapter.ts';
import { shouldPlayInitialGreeting } from './voiceTurnFlow.ts';

export type LiveConversationStatus =
  | 'idle'
  | 'starting'
  | 'listening'
  | 'customer_speaking'
  | 'transcribing'
  | 'thinking'
  | 'assistant_speaking'
  | 'paused'
  | 'error';

export const LIVE_STATUS_LABELS: Record<LiveConversationStatus, string> = {
  idle: 'Off',
  starting: 'Starting',
  listening: 'Listening',
  customer_speaking: 'Customer Speaking',
  transcribing: 'Transcribing',
  thinking: 'Thinking',
  assistant_speaking: 'Assistant Speaking',
  paused: 'Paused',
  error: 'Error',
};

export class AutoplayBlockedError extends Error {
  constructor(message = 'Browser blocked automatic audio playback.') {
    super(message);
    this.name = 'AutoplayBlockedError';
  }
}

export interface LiveSpeechMessage {
  id: string;
  content: string;
  language: SupportedLanguage;
}

export interface VadControllerInstance {
  start: () => Promise<void>;
  pause: () => Promise<void>;
  destroy: () => Promise<void>;
}

export interface CreateVadHandlers {
  onSpeechStart: () => void;
  onSpeechRealStart: () => void;
  onSpeechEnd: (audio: Float32Array) => void;
  onVADMisfire: () => void;
  consumeInitialStream: () => MediaStream | null;
}

export interface LiveConversationSnapshot {
  status: LiveConversationStatus;
  active: boolean;
  error: string | null;
  notice: string | null;
  autoplayBlockedMessage: LiveSpeechMessage | null;
}

export interface LiveConversationDeps<TStream = MediaStream> {
  playedMessageIds: Set<string>;
  greetingHandledSessions: Set<string>;
  unlockAudio?: () => void;
  requestMicrophone: () => Promise<TStream>;
  releaseMicrophone?: (stream: TStream) => void;
  createVad: (handlers: CreateVadHandlers) => Promise<VadControllerInstance>;
  transcribeAudio: (
    wavBlob: Blob,
    languageHint: SupportedLanguage | 'auto',
    conversationId: string
  ) => Promise<VoiceTranscribeResponse>;
  sendMessage: (
    conversationId: string,
    transcript: string
  ) => Promise<{ session: ConversationSession; request: ServiceRequestRecord | null }>;
  playMessage: (msg: LiveSpeechMessage) => Promise<void>;
  stopPlayback?: () => void;
  onStateChange: (snapshot: LiveConversationSnapshot) => void;
  onSessionUpdate: (session: ConversationSession) => void;
  onRequestCreated?: (request: ServiceRequestRecord) => void;
}

export function resolveVadLanguageHint(
  sessionLanguage: SupportedLanguage,
  supportedLanguages: SupportedLanguage[]
): SupportedLanguage {
  if (sessionLanguage === 'mr') return 'mr';
  if (sessionLanguage === 'hi') return 'hi';
  if (supportedLanguages.includes('hinglish')) return 'hinglish';
  return sessionLanguage;
}

export function getInitialGreetingFromSession(
  session: ConversationSession
): LiveSpeechMessage | null {
  const first = session.messages[0];
  if (!first || first.role !== 'assistant') {
    return null;
  }
  return {
    id: first.id,
    content: first.content,
    language: first.language,
  };
}

export function getLatestAssistantMessage(
  messages: ChatMessage[]
): LiveSpeechMessage | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.role === 'assistant') {
      return {
        id: msg.id,
        content: msg.content,
        language: msg.language,
      };
    }
  }
  return null;
}

export interface LiveConversationController {
  getSnapshot: () => LiveConversationSnapshot;
  start: (session: ConversationSession, business: BusinessConfig) => Promise<void>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  stop: () => Promise<void>;
  updateSessionContext: (session: ConversationSession, business: BusinessConfig) => Promise<void>;
  destroy: () => Promise<void>;
}

export function createLiveConversationController<TStream = MediaStream>(
  deps: LiveConversationDeps<TStream>
): LiveConversationController {
  let runId = 0;
  let status: LiveConversationStatus = 'idle';
  let error: string | null = null;
  let notice: string | null = null;
  let autoplayBlockedMessage: LiveSpeechMessage | null = null;
  let blockedBeforeVadStart = false;
  let turnInFlight = false;
  let userPaused = false;
  let destroyed = false;

  let vad: VadControllerInstance | null = null;
  let preAcquiredStream: TStream | null = null;
  let currentSession: ConversationSession | null = null;
  let currentBusiness: BusinessConfig | null = null;

  const isActiveStatus = (s: LiveConversationStatus) =>
    s !== 'idle' && s !== 'error';

  const emit = () => {
    deps.onStateChange({
      status,
      active: isActiveStatus(status),
      error,
      notice,
      autoplayBlockedMessage,
    });
  };

  const setSnapshot = (
    nextStatus: LiveConversationStatus,
    patch?: {
      error?: string | null;
      notice?: string | null;
      autoplayBlockedMessage?: LiveSpeechMessage | null;
    }
  ) => {
    status = nextStatus;
    if (patch) {
      if ('error' in patch) error = patch.error ?? null;
      if ('notice' in patch) notice = patch.notice ?? null;
      if ('autoplayBlockedMessage' in patch) {
        autoplayBlockedMessage = patch.autoplayBlockedMessage ?? null;
      }
    }
    emit();
  };

  const releaseUnusedStream = () => {
    if (preAcquiredStream !== null) {
      const streamToRelease = preAcquiredStream;
      preAcquiredStream = null;
      deps.releaseMicrophone?.(streamToRelease);
    }
  };

  const safeTeardownVad = async (targetVad: VadControllerInstance | null) => {
    if (!targetVad) return;
    try {
      await targetVad.pause();
    } catch {
      // Ignore pause failure on uninitialized/stopped VAD
    }
    try {
      await targetVad.destroy();
    } catch {
      // Ignore @ricky0123/vad-web destroy throw when start() did not complete
    }
  };

  const safePauseVad = async () => {
    if (!vad) return;
    try {
      await vad.pause();
    } catch {
      // Ignore pause errors
    }
  };

  const safeResumeVad = async (expectedRunId: number) => {
    if (destroyed || expectedRunId !== runId) return false;
    if (userPaused) {
      setSnapshot('paused');
      return false;
    }
    if (!vad) {
      return false;
    }
    try {
      await vad.start();
      if (destroyed || expectedRunId !== runId) {
        return false;
      }
      if (userPaused) {
        await safePauseVad();
        setSnapshot('paused');
        return false;
      }
      setSnapshot('listening');
      return true;
    } catch (err) {
      if (!destroyed && expectedRunId === runId) {
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Unable to resume microphone listening.';
        setSnapshot('error', { error: message });
      }
      return false;
    }
  };

  const handleSpeechSegment = async (audio: Float32Array, expectedRunId: number) => {
    if (
      destroyed ||
      expectedRunId !== runId ||
      turnInFlight ||
      userPaused ||
      !currentSession ||
      !currentBusiness
    ) {
      return;
    }
    if (
      status !== 'listening' &&
      status !== 'customer_speaking'
    ) {
      return;
    }

    turnInFlight = true;

    // Immediately pause VAD before transcription, interpretation, and TTS playback
    // so the assistant never listens to its own audio or double-submits speech.
    await safePauseVad();
    if (destroyed || expectedRunId !== runId) {
      turnInFlight = false;
      return;
    }

    let wavResult;
    try {
      wavResult = convertFloat32ToMono16kWav(audio, TARGET_SAMPLE_RATE);
    } catch (err) {
      turnInFlight = false;
      if (err instanceof VadAudioSegmentError) {
        if (err.code === 'too_long' || err.code === 'invalid_size') {
          notice = err.message;
        }
        await safeResumeVad(expectedRunId);
        return;
      }
      notice = err instanceof Error ? err.message : 'Unable to process speech audio.';
      await safeResumeVad(expectedRunId);
      return;
    }

    setSnapshot('transcribing', { error: null, notice: null });

    let sttRes: VoiceTranscribeResponse;
    try {
      const hint = resolveVadLanguageHint(
        currentSession.language,
        currentBusiness.supportedLanguages
      );
      sttRes = await deps.transcribeAudio(wavResult.wavBlob, hint, currentSession.id);
    } catch (err) {
      turnInFlight = false;
      if (destroyed || expectedRunId !== runId) return;
      error = err instanceof Error ? err.message : 'Unable to transcribe audio. Please try again.';
      await safeResumeVad(expectedRunId);
      return;
    }

    if (destroyed || expectedRunId !== runId) {
      turnInFlight = false;
      return;
    }

    const transcriptText = (sttRes.transcript || '').trim();
    if (!transcriptText) {
      turnInFlight = false;
      notice = 'No clear words detected. Listening again…';
      await safeResumeVad(expectedRunId);
      return;
    }

    setSnapshot('thinking', { error: null, notice: null });

    let sendRes: { session: ConversationSession; request: ServiceRequestRecord | null };
    try {
      sendRes = await deps.sendMessage(currentSession.id, transcriptText);
    } catch (err) {
      turnInFlight = false;
      if (destroyed || expectedRunId !== runId) return;
      error =
        err instanceof Error
          ? err.message
          : 'Unable to send message. Your draft details are preserved.';
      await safeResumeVad(expectedRunId);
      return;
    }

    if (destroyed || expectedRunId !== runId) {
      turnInFlight = false;
      return;
    }

    currentSession = sendRes.session;
    deps.onSessionUpdate(sendRes.session);
    if (sendRes.request) {
      deps.onRequestCreated?.(sendRes.request);
    }

    const isTerminal =
      sendRes.session.state === 'submitted' || sendRes.session.state === 'escalated';
    const latestAssistant = getLatestAssistantMessage(sendRes.session.messages);

    if (latestAssistant) {
      setSnapshot('assistant_speaking', { error: null, notice: null });
      try {
        await deps.playMessage(latestAssistant);
        if (destroyed || expectedRunId !== runId) {
          turnInFlight = false;
          return;
        }
        deps.playedMessageIds.add(latestAssistant.id);
      } catch (err) {
        if (destroyed || expectedRunId !== runId) {
          turnInFlight = false;
          return;
        }
        if (err instanceof AutoplayBlockedError) {
          autoplayBlockedMessage = latestAssistant;
          blockedBeforeVadStart = false;
          turnInFlight = false;
          if (isTerminal) {
            await safeTeardownVad(vad);
            vad = null;
            releaseUnusedStream();
            setSnapshot('paused', {
              autoplayBlockedMessage: latestAssistant,
              notice: 'Browser paused audio playback. Tap Play Response to hear the confirmation.',
            });
          } else {
            setSnapshot('paused', {
              autoplayBlockedMessage: latestAssistant,
              notice: 'Browser blocked audio playback. Tap Play & Resume to continue live conversation.',
            });
          }
          return;
        }
        notice =
          err instanceof Error && err.message
            ? `${err.message} Continuing conversation.`
            : 'Unable to play assistant audio. Continuing conversation.';
      }
    }

    if (destroyed || expectedRunId !== runId) {
      turnInFlight = false;
      return;
    }

    if (isTerminal) {
      turnInFlight = false;
      await stop();
      return;
    }

    turnInFlight = false;
    await safeResumeVad(expectedRunId);
  };

  const initAndStartVad = async (expectedRunId: number) => {
    if (destroyed || expectedRunId !== runId) return;

    const createdVad = await deps.createVad({
      onSpeechStart: () => {
        if (
          destroyed ||
          expectedRunId !== runId ||
          turnInFlight ||
          userPaused ||
          status !== 'listening'
        ) {
          return;
        }
        setSnapshot('customer_speaking');
      },
      onSpeechRealStart: () => {
        if (
          destroyed ||
          expectedRunId !== runId ||
          turnInFlight ||
          userPaused ||
          status !== 'listening'
        ) {
          return;
        }
        setSnapshot('customer_speaking');
      },
      onVADMisfire: () => {
        if (destroyed || expectedRunId !== runId || turnInFlight || userPaused) {
          return;
        }
        if (status === 'customer_speaking') {
          setSnapshot('listening');
        }
      },
      onSpeechEnd: (audio) => {
        void handleSpeechSegment(audio, expectedRunId);
      },
      consumeInitialStream: () => {
        const s = preAcquiredStream as unknown as MediaStream | null;
        preAcquiredStream = null;
        return s;
      },
    });

    if (destroyed || expectedRunId !== runId) {
      await safeTeardownVad(createdVad);
      releaseUnusedStream();
      return;
    }

    vad = createdVad;
    try {
      await vad.start();
    } catch (err) {
      if (vad === createdVad) {
        await safeTeardownVad(createdVad);
        vad = null;
      }
      throw err;
    }

    if (destroyed || expectedRunId !== runId) {
      await safeTeardownVad(vad);
      vad = null;
      releaseUnusedStream();
      return;
    }

    if (userPaused) {
      await safePauseVad();
      setSnapshot('paused');
      return;
    }

    setSnapshot('listening');
  };

  const start = async (session: ConversationSession, business: BusinessConfig) => {
    if (destroyed) return;
    if (status === 'starting' || isActiveStatus(status)) {
      return;
    }
    if (session.state === 'submitted' || session.state === 'escalated') {
      setSnapshot('idle', {
        error: 'This conversation has ended. Reset chat to start a new live conversation.',
      });
      return;
    }

    const myRun = ++runId;
    currentSession = session;
    currentBusiness = business;
    turnInFlight = false;
    userPaused = false;
    blockedBeforeVadStart = false;

    setSnapshot('starting', {
      error: null,
      notice: null,
      autoplayBlockedMessage: null,
    });

    try {
      deps.unlockAudio?.();
    } catch {
      // Ignore audio unlock errors
    }

    try {
      const stream = await deps.requestMicrophone();
      if (destroyed || myRun !== runId) {
        deps.releaseMicrophone?.(stream);
        return;
      }
      preAcquiredStream = stream;
    } catch (err) {
      if (!destroyed && myRun === runId) {
        const msg = err instanceof Error ? err.message : 'Unable to access microphone.';
        setSnapshot('error', { error: msg });
      }
      return;
    }

    const greeting = getInitialGreetingFromSession(session);
    const playGreetingFirst = shouldPlayInitialGreeting(
      session.id,
      greeting?.id,
      deps.playedMessageIds,
      deps.greetingHandledSessions
    );

    if (greeting) {
      deps.greetingHandledSessions.add(session.id);
    }

    if (playGreetingFirst && greeting) {
      setSnapshot('assistant_speaking');
      try {
        await deps.playMessage(greeting);
        if (destroyed || myRun !== runId) {
          releaseUnusedStream();
          return;
        }
        deps.playedMessageIds.add(greeting.id);
      } catch (err) {
        if (destroyed || myRun !== runId) {
          releaseUnusedStream();
          return;
        }
        if (err instanceof AutoplayBlockedError) {
          blockedBeforeVadStart = true;
          setSnapshot('paused', {
            autoplayBlockedMessage: greeting,
            notice: 'Browser blocked welcome audio. Tap Play & Resume to hear it and start listening.',
          });
          return;
        }
        notice =
          err instanceof Error && err.message
            ? `${err.message} Starting live microphone.`
            : 'Welcome audio could not be played. Starting live microphone.';
      }
    }

    if (destroyed || myRun !== runId) {
      releaseUnusedStream();
      return;
    }

    if (userPaused) {
      setSnapshot('paused');
      return;
    }

    try {
      await initAndStartVad(myRun);
    } catch (err) {
      releaseUnusedStream();
      if (!destroyed && myRun === runId) {
        const msg =
          err instanceof Error && err.message
            ? err.message
            : 'Unable to start voice detection in this browser.';
        setSnapshot('error', { error: msg });
      }
    }
  };

  const pause = async () => {
    if (destroyed || !isActiveStatus(status) || status === 'paused') {
      return;
    }
    userPaused = true;
    deps.stopPlayback?.();
    await safePauseVad();
    if (!destroyed) {
      setSnapshot('paused');
    }
  };

  const resume = async () => {
    if (destroyed) return;
    const myRun = runId;

    if (autoplayBlockedMessage) {
      const pendingMsg = autoplayBlockedMessage;
      const wasTerminal =
        currentSession?.state === 'submitted' || currentSession?.state === 'escalated';
      userPaused = false;
      setSnapshot('assistant_speaking', {
        error: null,
        notice: null,
        autoplayBlockedMessage: null,
      });

      try {
        deps.unlockAudio?.();
        await deps.playMessage(pendingMsg);
        if (destroyed || myRun !== runId) return;
        deps.playedMessageIds.add(pendingMsg.id);
      } catch (err) {
        if (destroyed || myRun !== runId) return;
        if (err instanceof AutoplayBlockedError) {
          setSnapshot('paused', {
            autoplayBlockedMessage: pendingMsg,
            notice: 'Audio playback is still blocked. Tap Play & Resume again.',
          });
          return;
        }
        notice = err instanceof Error ? err.message : 'Unable to play response audio.';
      }

      if (wasTerminal) {
        blockedBeforeVadStart = false;
        await stop();
        return;
      }

      if (blockedBeforeVadStart || !vad) {
        blockedBeforeVadStart = false;
        try {
          await initAndStartVad(myRun);
        } catch (err) {
          releaseUnusedStream();
          if (!destroyed && myRun === runId) {
            setSnapshot('error', {
              error: err instanceof Error ? err.message : 'Unable to start voice detection.',
            });
          }
        }
        return;
      }

      await safeResumeVad(myRun);
      return;
    }

    if (status !== 'paused') return;
    userPaused = false;
    if (!vad) {
      try {
        await initAndStartVad(myRun);
      } catch (err) {
        releaseUnusedStream();
        if (!destroyed && myRun === runId) {
          setSnapshot('error', {
            error: err instanceof Error ? err.message : 'Unable to resume voice detection.',
          });
        }
      }
      return;
    }
    await safeResumeVad(myRun);
  };

  const stop = async () => {
    runId += 1;
    turnInFlight = false;
    userPaused = false;
    blockedBeforeVadStart = false;

    try {
      deps.stopPlayback?.();
    } catch {
      // Ignore playback stop error
    }

    releaseUnusedStream();

    const activeVad = vad;
    vad = null;
    await safeTeardownVad(activeVad);

    if (!destroyed) {
      setSnapshot('idle', {
        error: null,
        notice: null,
        autoplayBlockedMessage: null,
      });
    }
  };

  const updateSessionContext = async (
    session: ConversationSession,
    business: BusinessConfig
  ) => {
    const prevId = currentSession?.id ?? null;
    currentSession = session;
    currentBusiness = business;

    if (prevId !== null && prevId !== session.id) {
      if (status !== 'idle') {
        await stop();
      }
      return;
    }

    if (
      (session.state === 'submitted' || session.state === 'escalated') &&
      status !== 'idle' &&
      !turnInFlight
    ) {
      await stop();
    }
  };

  const destroy = async () => {
    if (destroyed) return;
    destroyed = true;
    runId += 1;
    turnInFlight = false;
    userPaused = false;
    blockedBeforeVadStart = false;

    try {
      deps.stopPlayback?.();
    } catch {
      // Ignore playback stop error
    }

    releaseUnusedStream();

    const activeVad = vad;
    vad = null;
    await safeTeardownVad(activeVad);
  };

  return {
    getSnapshot: () => ({
      status,
      active: isActiveStatus(status),
      error,
      notice,
      autoplayBlockedMessage,
    }),
    start,
    pause,
    resume,
    stop,
    updateSessionContext,
    destroy,
  };
}
