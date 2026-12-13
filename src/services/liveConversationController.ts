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
import { nowMs, reportVoiceStartupStage } from './voiceStartupTiming.ts';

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
  pendingLanguageSwitch: SupportedLanguage | null;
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
  switchLanguage?: (
    conversationId: string,
    language: SupportedLanguage
  ) => Promise<{ session: ConversationSession }>;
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
  if (supportedLanguages.length === 0) {
    return sessionLanguage;
  }
  if (supportedLanguages.includes(sessionLanguage)) {
    return sessionLanguage;
  }
  return supportedLanguages[0];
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
  requestLanguageSwitch: (language: SupportedLanguage) => Promise<void>;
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
  let pendingLanguageSwitch: SupportedLanguage | null = null;
  let blockedBeforeVadStart = false;
  let turnInFlight = false;
  let userPaused = false;
  let destroyed = false;

  let vad: VadControllerInstance | null = null;
  let preAcquiredStream: TStream | null = null;
  let currentSession: ConversationSession | null = null;
  let currentBusiness: BusinessConfig | null = null;
  let startupStartedAt: number | null = null;

  const reportFirstListening = () => {
    if (startupStartedAt !== null) {
      reportVoiceStartupStage('first_listening', nowMs() - startupStartedAt);
      startupStartedAt = null;
    }
  };

  const isActiveStatus = (s: LiveConversationStatus) =>
    s !== 'idle' && s !== 'error';

  const emit = () => {
    deps.onStateChange({
      status,
      active: isActiveStatus(status),
      error,
      notice,
      autoplayBlockedMessage,
      pendingLanguageSwitch,
    });
  };

  const setSnapshot = (
    nextStatus: LiveConversationStatus,
    patch?: {
      error?: string | null;
      notice?: string | null;
      autoplayBlockedMessage?: LiveSpeechMessage | null;
      pendingLanguageSwitch?: SupportedLanguage | null;
    }
  ) => {
    status = nextStatus;
    if (patch) {
      if ('error' in patch) error = patch.error ?? null;
      if ('notice' in patch) notice = patch.notice ?? null;
      if ('autoplayBlockedMessage' in patch) {
        autoplayBlockedMessage = patch.autoplayBlockedMessage ?? null;
      }
      if ('pendingLanguageSwitch' in patch) {
        pendingLanguageSwitch = patch.pendingLanguageSwitch ?? null;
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

  const performLiveLanguageSwitch = async (
    targetLang: SupportedLanguage,
    expectedRunId: number
  ) => {
    if (
      destroyed ||
      expectedRunId !== runId ||
      !currentSession ||
      !currentBusiness ||
      !deps.switchLanguage
    ) {
      pendingLanguageSwitch = null;
      return;
    }
    if (!currentBusiness.supportedLanguages.includes(targetLang)) {
      pendingLanguageSwitch = null;
      emit();
      return;
    }
    if (currentSession.language === targetLang) {
      pendingLanguageSwitch = null;
      emit();
      return;
    }

    turnInFlight = true;
    pendingLanguageSwitch = null;
    const wasPaused = userPaused;

    await safePauseVad();
    if (destroyed || expectedRunId !== runId) {
      turnInFlight = false;
      return;
    }

    try {
      deps.stopPlayback?.();
    } catch {
      // Ignore stop playback errors
    }

    setSnapshot('thinking', { error: null, notice: null, pendingLanguageSwitch: null });

    let nextSession: ConversationSession;
    try {
      const res = await deps.switchLanguage(currentSession.id, targetLang);
      nextSession = res.session;
    } catch (err) {
      turnInFlight = false;
      if (destroyed || expectedRunId !== runId) return;
      error = err instanceof Error ? err.message : 'Unable to switch conversation language.';
      if (wasPaused) {
        setSnapshot('paused', { error });
      } else {
        await safeResumeVad(expectedRunId);
      }
      return;
    }

    if (destroyed || expectedRunId !== runId) {
      turnInFlight = false;
      return;
    }

    // If the user tapped a newer language while switchLanguage was in flight, chain immediately without speaking stale ack.
    if (pendingLanguageSwitch && pendingLanguageSwitch !== nextSession.language) {
      const chainedLang = pendingLanguageSwitch;
      currentSession = nextSession;
      deps.onSessionUpdate(nextSession);
      turnInFlight = false;
      await performLiveLanguageSwitch(chainedLang, expectedRunId);
      return;
    }

    currentSession = nextSession;
    deps.onSessionUpdate(nextSession);

    const switchMsg = getLatestAssistantMessage(nextSession.messages);
    if (switchMsg) {
      setSnapshot('assistant_speaking', { error: null, notice: null });
      try {
        await deps.playMessage(switchMsg);
        if (destroyed || expectedRunId !== runId) {
          turnInFlight = false;
          return;
        }
        deps.playedMessageIds.add(switchMsg.id);
      } catch (err) {
        if (destroyed || expectedRunId !== runId) {
          turnInFlight = false;
          return;
        }
        if (err instanceof AutoplayBlockedError) {
          autoplayBlockedMessage = switchMsg;
          blockedBeforeVadStart = !vad;
          turnInFlight = false;
          setSnapshot('paused', {
            autoplayBlockedMessage: switchMsg,
            notice: 'Browser blocked audio playback. Tap Play & Resume to hear the language confirmation.',
          });
          return;
        }
        notice =
          err instanceof Error && err.message
            ? `${err.message} Continuing in ${targetLang}.`
            : 'Unable to play language confirmation audio.';
      }
    }

    if (destroyed || expectedRunId !== runId) {
      turnInFlight = false;
      return;
    }

    if (pendingLanguageSwitch && pendingLanguageSwitch !== currentSession.language) {
      const nextQueued = pendingLanguageSwitch;
      turnInFlight = false;
      await performLiveLanguageSwitch(nextQueued, expectedRunId);
      return;
    }

    turnInFlight = false;
    if (wasPaused || userPaused) {
      setSnapshot('paused');
      return;
    }
    if (!vad) {
      await initAndStartVad(expectedRunId);
      return;
    }
    await safeResumeVad(expectedRunId);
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

    const hadPendingLangSwitch =
      pendingLanguageSwitch !== null && pendingLanguageSwitch !== sendRes.session.language;
    const queuedLang = hadPendingLangSwitch ? pendingLanguageSwitch : null;

    // Never let an older in-flight turn's language overwrite a newly queued target language.
    currentSession = sendRes.session;
    deps.onSessionUpdate(sendRes.session);
    if (sendRes.request) {
      deps.onRequestCreated?.(sendRes.request);
    }

    const isTerminal =
      sendRes.session.state === 'submitted' || sendRes.session.state === 'escalated';
    const latestAssistant = getLatestAssistantMessage(sendRes.session.messages);

    if (latestAssistant && !queuedLang) {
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

    const pendingAfterTurn =
      pendingLanguageSwitch && pendingLanguageSwitch !== currentSession.language
        ? pendingLanguageSwitch
        : queuedLang;
    if (!isTerminal && pendingAfterTurn && deps.switchLanguage) {
      turnInFlight = false;
      await performLiveLanguageSwitch(pendingAfterTurn, expectedRunId);
      return;
    }

    if (isTerminal) {
      pendingLanguageSwitch = null;
      turnInFlight = false;
      await stop();
      return;
    }

    turnInFlight = false;
    await safeResumeVad(expectedRunId);
  };

  const buildVadHandlers = (expectedRunId: number): CreateVadHandlers => ({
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

  // Creates the MicVAD instance (model download + ONNX session) without activating
  // speech detection: MicVAD.new() with startOnLoad:false acquires no stream, creates
  // no AudioContext/worklet, and processes no frames until start() is called.
  const createVadInstance = async (
    expectedRunId: number
  ): Promise<VadControllerInstance | null> => {
    if (destroyed || expectedRunId !== runId) {
      return null;
    }
    const createdVad = await deps.createVad(buildVadHandlers(expectedRunId));
    if (destroyed || expectedRunId !== runId) {
      await safeTeardownVad(createdVad);
      releaseUnusedStream();
      return null;
    }
    return createdVad;
  };

  // Activates an already-prepared VAD instance and transitions to listening.
  const startPreparedVad = async (expectedRunId: number) => {
    if (destroyed || expectedRunId !== runId || !vad) {
      return;
    }
    const targetVad = vad;
    const activationStartedAt = nowMs();
    try {
      await targetVad.start();
    } catch (err) {
      if (vad === targetVad) {
        await safeTeardownVad(targetVad);
        vad = null;
      }
      throw err;
    }
    reportVoiceStartupStage('vad_activated', nowMs() - activationStartedAt);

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

    reportFirstListening();
    setSnapshot('listening');
  };

  const initAndStartVad = async (expectedRunId: number) => {
    if (destroyed || expectedRunId !== runId) return;
    if (!vad) {
      const preparedAt = nowMs();
      const createdVad = await createVadInstance(expectedRunId);
      if (!createdVad) return;
      vad = createdVad;
      reportVoiceStartupStage('vad_prepared', nowMs() - preparedAt);
    }
    await startPreparedVad(expectedRunId);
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
    pendingLanguageSwitch = null;
    startupStartedAt = nowMs();

    setSnapshot('starting', {
      error: null,
      notice: null,
      autoplayBlockedMessage: null,
      pendingLanguageSwitch: null,
    });

    try {
      deps.unlockAudio?.();
    } catch {
      // Ignore audio unlock errors
    }

    const micStartedAt = nowMs();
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
    reportVoiceStartupStage('microphone_acquired', nowMs() - micStartedAt);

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

    // Prepare the VAD instance (model download + ONNX session) concurrently with the
    // initial greeting synthesis/playback. Preparation never activates speech
    // detection: MicVAD.new() with startOnLoad:false acquires no stream, creates no
    // AudioContext/worklet, and processes no frames until start() is called below —
    // strictly after the greeting finishes.
    let preparedVad: VadControllerInstance | null = null;
    let preparationError: unknown = null;
    const preparationStartedAt = nowMs();
    const preparePromise = (async () => {
      try {
        const createdVad = await createVadInstance(myRun);
        if (createdVad && !destroyed && myRun === runId) {
          reportVoiceStartupStage('vad_prepared', nowMs() - preparationStartedAt);
          preparedVad = createdVad;
        }
      } catch (err) {
        preparationError = err;
      }
    })();

    const shouldPlayGreeting = Boolean(
      playGreetingFirst && greeting && !pendingLanguageSwitch
    );
    let greetingAutoplayBlocked = false;
    let greetingFailed = false;
    let greetingFailureMessage: string | null = null;
    const greetingStartedAt = nowMs();
    const greetingPromise = shouldPlayGreeting
      ? (async () => {
          setSnapshot('assistant_speaking');
          try {
            await deps.playMessage(greeting!);
            if (destroyed || myRun !== runId) {
              return;
            }
            deps.playedMessageIds.add(greeting!.id);
          } catch (err) {
            if (destroyed || myRun !== runId) {
              return;
            }
            if (err instanceof AutoplayBlockedError) {
              greetingAutoplayBlocked = true;
              return;
            }
            greetingFailureMessage =
              err instanceof Error && err.message ? err.message : null;
            greetingFailed = true;
          }
        })()
      : Promise.resolve();

    await Promise.all([preparePromise, greetingPromise]);
    if (shouldPlayGreeting) {
      reportVoiceStartupStage('greeting_playback', nowMs() - greetingStartedAt);
    }

    // Attach the prepared instance so pause/stop/destroy/resume manage it consistently.
    if (preparedVad && !destroyed && myRun === runId) {
      vad = preparedVad;
    }

    if (destroyed || myRun !== runId) {
      releaseUnusedStream();
      return;
    }

    if (greetingAutoplayBlocked && greeting) {
      if (!vad) {
        blockedBeforeVadStart = true;
      }
      autoplayBlockedMessage = greeting;
      setSnapshot('paused', {
        autoplayBlockedMessage: greeting,
        notice:
          'Browser blocked welcome audio. Tap Play & Resume to hear it and start listening.',
      });
      return;
    }

    if (greetingFailed) {
      notice = greetingFailureMessage
        ? `${greetingFailureMessage} Starting live microphone.`
        : 'Welcome audio could not be played. Starting live microphone.';
    }

    if (preparationError) {
      releaseUnusedStream();
      if (!destroyed && myRun === runId) {
        const msg =
          preparationError instanceof Error && preparationError.message
            ? preparationError.message
            : 'Unable to start voice detection in this browser.';
        setSnapshot('error', { error: msg });
      }
      return;
    }

    if (pendingLanguageSwitch && pendingLanguageSwitch !== currentSession.language && deps.switchLanguage) {
      const target = pendingLanguageSwitch;
      await performLiveLanguageSwitch(target, myRun);
      return;
    }

    if (userPaused) {
      setSnapshot('paused');
      return;
    }

    try {
      await startPreparedVad(myRun);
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
    pendingLanguageSwitch = null;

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
        pendingLanguageSwitch: null,
      });
    }
  };

  const requestLanguageSwitch = async (language: SupportedLanguage) => {
    if (destroyed || !currentSession || !currentBusiness || !deps.switchLanguage) {
      return;
    }
    if (!currentBusiness.supportedLanguages.includes(language)) {
      return;
    }
    if (!isActiveStatus(status)) {
      return;
    }

    // If a turn, startup, speech segment, or playback is in flight, queue safely at the turn boundary.
    if (
      turnInFlight ||
      status === 'starting' ||
      status === 'customer_speaking' ||
      status === 'transcribing' ||
      status === 'thinking' ||
      status === 'assistant_speaking'
    ) {
      if (language === currentSession.language) {
        pendingLanguageSwitch = null;
      } else {
        pendingLanguageSwitch = language;
      }
      emit();
      return;
    }

    await performLiveLanguageSwitch(language, runId);
  };

  const updateSessionContext = async (
    session: ConversationSession,
    business: BusinessConfig
  ) => {
    const prevId = currentSession?.id ?? null;
    currentBusiness = business;

    if (prevId !== null && prevId !== session.id) {
      currentSession = session;
      pendingLanguageSwitch = null;
      if (status !== 'idle') {
        await stop();
      }
      return;
    }

    // Ignore stale session snapshots carrying fewer messages than what the controller already applied.
    if (
      currentSession &&
      currentSession.id === session.id &&
      session.messages.length < currentSession.messages.length
    ) {
      return;
    }

    currentSession = session;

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
    pendingLanguageSwitch = null;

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
      pendingLanguageSwitch,
    }),
    start,
    pause,
    resume,
    stop,
    requestLanguageSwitch,
    updateSessionContext,
    destroy,
  };
}
