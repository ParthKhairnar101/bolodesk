import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MicVAD } from '@ricky0123/vad-web';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Edit3,
  Loader2,
  MessageSquare,
  Mic,
  MonitorSmartphone,
  Pause,
  PhoneForwarded,
  Play,
  Radio,
  RotateCcw,
  Send,
  Square,
  UserCheck,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import {
  AutoplayBlockedError,
  createLiveConversationController,
  LIVE_STATUS_LABELS,
  resolveVadLanguageHint,
  type LiveConversationController,
  type LiveConversationSnapshot,
  type LiveSpeechMessage,
} from '../services/liveConversationController';
import {
  base64AudioToBlob,
  convertBlobToMono16kWav,
  formatMicrophoneError,
  inspectBrowserVoiceCapabilities,
  MAX_RECORDING_SECONDS,
  pickSupportedRecordingMimeType,
} from '../services/voiceAdapter';
import {
  runVoiceInputStartSequence,
  type VoiceGreetingMessage,
} from '../services/voiceTurnFlow';
import { nowMs, reportVoiceStartupStage } from '../services/voiceStartupTiming';
import {
  createMobileDemoLauncher,
  MobileDemoLaunchError,
  type MobileDemoLauncher,
} from '../services/mobileDemoLauncher';
import type {
  ActiveScreen,
  BusinessConfig,
  ChatMessage,
  ConversationSession,
  DemoWorkspace,
  ServiceRequestRecord,
  SupportedLanguage,
  VoiceStatus,
} from '../types';

interface CustomerVoiceDeskViewProps {
  business: BusinessConfig;
  session: ConversationSession | null;
  isCustomerMode?: boolean;
  demoToken?: string | null;
  demoCustomerKey?: string | null;
  demoOrigin?: 'web' | 'mobile' | null;
  onEndDemo?: () => Promise<void> | void;
  onDemoExpired?: (message: string) => void;
  onSessionChange: (session: ConversationSession) => void;
  onRequestCreated: (request: ServiceRequestRecord) => void;
  onNavigate: (screen: ActiveScreen, focusRequestId?: string) => void;
  onStartNewConversation: (language?: SupportedLanguage) => Promise<void>;
  onLaunchMobileMonitor?: (workspace: DemoWorkspace, customerKey: string) => void;
}

const LANGUAGE_LABELS: Record<SupportedLanguage, string> = {
  en: 'English',
  hi: 'हिन्दी',
  hinglish: 'Hinglish',
  mr: 'मराठी',
};

// Minimal valid 1-sample silent WAV used strictly to unlock mobile audio elements inside user gesture.
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function formatTimer(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function shortenDiagId(val: string | null | undefined): string {
  if (!val) return 'none';
  if (val.length <= 14) return val;
  return `${val.slice(0, 6)}…${val.slice(-4)}`;
}

export function CustomerVoiceDeskView({
  business,
  session,
  isCustomerMode = false,
  demoToken = null,
  demoCustomerKey = null,
  demoOrigin = null,
  onEndDemo,
  onDemoExpired,
  onSessionChange,
  onRequestCreated,
  onNavigate,
  onStartNewConversation,
  onLaunchMobileMonitor,
}: CustomerVoiceDeskViewProps) {
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [demoSyncState, setDemoSyncState] = useState<'synced' | 'syncing' | 'error'>('synced');
  const [demoSyncError, setDemoSyncError] = useState<string | null>(null);
  const [editingFields, setEditingFields] = useState(false);
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [mobileDetailsExpanded, setMobileDetailsExpanded] = useState(false);
  const [mobileServicesOpen, setMobileServicesOpen] = useState(false);

  // Sarvam voice status & push-to-talk capture state
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus | null>(null);
  const [voiceStatusLoaded, setVoiceStatusLoaded] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  // Hands-free Live Conversation state
  const [liveSnapshot, setLiveSnapshot] = useState<LiveConversationSnapshot>({
    status: 'idle',
    active: false,
    error: null,
    notice: null,
    autoplayBlockedMessage: null,
    pendingLanguageSwitch: null,
  });

  // Transcript review before sending (push-to-talk fallback)
  const [pendingTranscript, setPendingTranscript] = useState<{
    text: string;
    detectedLanguage: SupportedLanguage;
    durationSeconds: number;
    modeUsed: 'transcribe' | 'codemix';
  } | null>(null);

  // Speech synthesis & playback state
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [synthesizingMsgId, setSynthesizingMsgId] = useState<string | null>(null);
  const [playingMsgId, setPlayingMsgId] = useState<string | null>(null);
  const [autoplayBlockedMsgId, setAutoplayBlockedMsgId] = useState<string | null>(null);
  const [isPreparingVoice, setIsPreparingVoice] = useState(false);
  const [isPlayingGreeting, setIsPlayingGreeting] = useState(false);

  // Mobile Demo + Live Monitor launcher (default Arogya Care desk only)
  const [mobileDemoLaunching, setMobileDemoLaunching] = useState(false);
  const [mobileDemoError, setMobileDemoError] = useState<string | null>(null);

  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const unlockedAudioRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Map<string, string>>(new Map());
  const playedMessageIdsRef = useRef<Set<string>>(new Set());
  const greetingHandledSessionsRef = useRef<Set<string>>(new Set());
  const playbackAbortRef = useRef<(() => void) | null>(null);
  const isStartingVoiceRef = useRef(false);
  const convGenerationRef = useRef(0);
  const langSwitchSeqRef = useRef(0);
  const prevSessionIdRef = useRef<string | null>(null);
  const isMountedRef = useRef(true);
  const sessionRef = useRef<ConversationSession | null>(session);

  const onSessionChangeRef = useRef(onSessionChange);
  const onRequestCreatedRef = useRef(onRequestCreated);
  const demoTokenRef = useRef<string | null>(demoToken);
  const demoCustomerKeyRef = useRef<string | null>(demoCustomerKey);
  const onDemoExpiredRef = useRef(onDemoExpired);
  const liveControllerRef = useRef<LiveConversationController | null>(null);
  const mobileDemoLauncherRef = useRef<MobileDemoLauncher | null>(null);

  if (!mobileDemoLauncherRef.current) {
    mobileDemoLauncherRef.current = createMobileDemoLauncher({
      createDemoWorkspace: (language) => api.createDemoWorkspace(language),
      confirmDemoSetup: (token, draftBusiness) => api.confirmDemoSetup(token, draftBusiness),
      openDemoLiveMonitor: (token) => api.openDemoLiveMonitor(token),
    });
  }

  useEffect(() => {
    onSessionChangeRef.current = onSessionChange;
  }, [onSessionChange]);

  useEffect(() => {
    onRequestCreatedRef.current = onRequestCreated;
  }, [onRequestCreated]);

  useEffect(() => {
    demoTokenRef.current = demoToken;
  }, [demoToken]);

  useEffect(() => {
    demoCustomerKeyRef.current = demoCustomerKey;
  }, [demoCustomerKey]);

  const handleLaunchMobileDemo = useCallback(async () => {
    if (!onLaunchMobileMonitor || mobileDemoLaunching) {
      return;
    }
    setMobileDemoError(null);
    setMobileDemoLaunching(true);
    try {
      const result = await mobileDemoLauncherRef.current?.launch(business);
      if (result && isMountedRef.current) {
        onLaunchMobileMonitor(result.workspace, result.customerKey);
      }
    } catch (err) {
      if (isMountedRef.current) {
        setMobileDemoError(
          err instanceof MobileDemoLaunchError
            ? err.message
            : 'Unable to launch the mobile demo. Please try again.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setMobileDemoLaunching(false);
      }
    }
  }, [business, mobileDemoLaunching, onLaunchMobileMonitor]);

  useEffect(() => {
    onDemoExpiredRef.current = onDemoExpired;
  }, [onDemoExpired]);

  const stopStreamTracks = useCallback(() => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
  }, []);

  const stopAudioPlayback = useCallback(() => {
    if (audioElRef.current) {
      audioElRef.current.onended = null;
      audioElRef.current.onerror = null;
      audioElRef.current.pause();
      audioElRef.current.currentTime = 0;
      audioElRef.current = null;
    }
    if (isMountedRef.current) {
      setPlayingMsgId(null);
    }
    if (playbackAbortRef.current) {
      const abort = playbackAbortRef.current;
      playbackAbortRef.current = null;
      abort();
    }
  }, []);

  const clearAudioCache = useCallback(() => {
    stopAudioPlayback();
    audioCacheRef.current.forEach((url) => URL.revokeObjectURL(url));
    audioCacheRef.current.clear();
  }, [stopAudioPlayback]);

  const unlockAudioPlayback = useCallback(() => {
    if (typeof window === 'undefined') return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
        window.setTimeout(() => {
          void ctx.close().catch(() => {});
        }, 250);
      }

      if (!unlockedAudioRef.current) {
        unlockedAudioRef.current = new Audio();
      }
      const el = unlockedAudioRef.current;
      el.muted = true;
      el.src = SILENT_WAV_DATA_URI;
      void el.play().then(() => {
        el.pause();
        el.currentTime = 0;
        el.muted = false;
      }).catch(() => {
        el.muted = false;
      });
    } catch {
      // Ignore gesture unlock errors
    }
  }, []);

  const getOrSynthesizeAudioUrl = useCallback(
    async (msg: { id: string; content: string; language: SupportedLanguage }): Promise<string> => {
      const cachedUrl = audioCacheRef.current.get(msg.id);
      if (cachedUrl) {
        return cachedUrl;
      }

      setSynthesizingMsgId(msg.id);
      // Dev-only timing: measure greeting synthesis (the initial assistant message) so
      // startup-delay tuning can distinguish TTS latency from playback latency.
      const isInitialGreeting = sessionRef.current?.messages[0]?.id === msg.id;
      const synthesisStartedAt = isInitialGreeting ? nowMs() : 0;
      try {
        const res = await api.synthesizeSpeech(msg.content, msg.language);
        if (isInitialGreeting) {
          reportVoiceStartupStage('greeting_synthesis', nowMs() - synthesisStartedAt);
        }
        const blob = base64AudioToBlob(res.audioBase64, res.mimeType);
        const url = URL.createObjectURL(blob);
        audioCacheRef.current.set(msg.id, url);
        return url;
      } finally {
        if (isMountedRef.current) {
          setSynthesizingMsgId(null);
        }
      }
    },
    []
  );

  const playAudioUrl = useCallback(
    async (msgId: string, audioUrl: string) => {
      stopAudioPlayback();
      const audio = unlockedAudioRef.current || new Audio();
      unlockedAudioRef.current = audio;
      audio.muted = false;
      audio.src = audioUrl;
      audio.currentTime = 0;
      audioElRef.current = audio;

      audio.onended = () => {
        if (isMountedRef.current) {
          setPlayingMsgId(null);
        }
      };
      audio.onerror = () => {
        if (isMountedRef.current) {
          setPlayingMsgId(null);
          setVoiceError('Unable to play synthesized audio in this browser.');
        }
      };

      try {
        setPlayingMsgId(msgId);
        setAutoplayBlockedMsgId(null);
        await audio.play();
        playedMessageIdsRef.current.add(msgId);
      } catch (err) {
        if (!isMountedRef.current) return;
        setPlayingMsgId(null);
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          setAutoplayBlockedMsgId(msgId);
        } else {
          setVoiceError('Audio playback was blocked or failed. Click Listen to replay.');
        }
      }
    },
    [stopAudioPlayback]
  );

  const playMessageAndWait = useCallback(
    async (
      message: VoiceGreetingMessage | LiveSpeechMessage,
      expectedGeneration?: number
    ): Promise<void> => {
      const audioUrl = await getOrSynthesizeAudioUrl(message);
      if (
        !isMountedRef.current ||
        (expectedGeneration !== undefined && convGenerationRef.current !== expectedGeneration)
      ) {
        return;
      }

      stopAudioPlayback();
      const audio = unlockedAudioRef.current || new Audio();
      unlockedAudioRef.current = audio;
      audio.muted = false;
      audio.src = audioUrl;
      audio.currentTime = 0;
      audioElRef.current = audio;

      setPlayingMsgId(message.id);
      setAutoplayBlockedMsgId(null);

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
          audio.onended = null;
          audio.onerror = null;
          if (playbackAbortRef.current === abortWaiter) {
            playbackAbortRef.current = null;
          }
          if (audioElRef.current === audio) {
            audioElRef.current = null;
          }
          if (isMountedRef.current) {
            setPlayingMsgId((prev) => (prev === message.id ? null : prev));
          }
        };

        const abortWaiter = () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        };

        playbackAbortRef.current = abortWaiter;

        audio.onended = () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        };

        audio.onerror = () => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error('Unable to play response audio in this browser.'));
        };

        audio
          .play()
          .then(() => {
            if (settled) return;
            playedMessageIdsRef.current.add(message.id);
          })
          .catch((err) => {
            if (settled) return;
            settled = true;
            cleanup();
            if (err instanceof DOMException && err.name === 'NotAllowedError') {
              setAutoplayBlockedMsgId(message.id);
              reject(new AutoplayBlockedError('Browser blocked automatic audio playback.'));
            } else {
              reject(
                err instanceof Error
                  ? err
                  : new Error('Unable to play response audio.')
              );
            }
          });
      });
    },
    [getOrSynthesizeAudioUrl, stopAudioPlayback]
  );

  // Initialize live conversation controller once
  if (!liveControllerRef.current) {
    const requestMic = () =>
      navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          autoGainControl: true,
          noiseSuppression: true,
        },
      });

    liveControllerRef.current = createLiveConversationController<MediaStream>({
      playedMessageIds: playedMessageIdsRef.current,
      greetingHandledSessions: greetingHandledSessionsRef.current,
      unlockAudio: unlockAudioPlayback,
      requestMicrophone: async () => {
        if (
          typeof window === 'undefined' ||
          typeof navigator === 'undefined' ||
          !navigator.mediaDevices ||
          typeof navigator.mediaDevices.getUserMedia !== 'function'
        ) {
          throw new Error('Microphone access is unavailable in this browser.');
        }
        try {
          return await requestMic();
        } catch (err) {
          throw new Error(formatMicrophoneError(err));
        }
      },
      releaseMicrophone: (stream) => {
        stream.getTracks().forEach((track) => track.stop());
      },
      createVad: async (handlers) => {
        const vadInstance = await MicVAD.new({
          baseAssetPath: '/vad/',
          onnxWASMBasePath: '/vad/',
          model: 'v5',
          startOnLoad: false,
          submitUserSpeechOnPause: false,
          positiveSpeechThreshold: 0.6,
          negativeSpeechThreshold: 0.4,
          // Wait 1000ms of silence before finalizing a turn so natural inter-clause pauses are not split prematurely.
          redemptionMs: 1000,
          preSpeechPadMs: 250,
          minSpeechMs: 250,
          getStream: async () => {
            const initial = handlers.consumeInitialStream();
            if (initial && initial.getTracks().some((t) => t.readyState === 'live')) {
              return initial;
            }
            return requestMic();
          },
          pauseStream: async (stream) => {
            stream.getTracks().forEach((track) => track.stop());
          },
          resumeStream: async () => requestMic(),
          onSpeechStart: handlers.onSpeechStart,
          onSpeechRealStart: handlers.onSpeechRealStart,
          onSpeechEnd: handlers.onSpeechEnd,
          onVADMisfire: handlers.onVADMisfire,
        });

        return {
          start: () => vadInstance.start(),
          pause: () => vadInstance.pause(),
          destroy: () => vadInstance.destroy(),
        };
      },
      transcribeAudio: (wavBlob, hint, conversationId) =>
        api.transcribeAudio(wavBlob, hint, conversationId, demoTokenRef.current || undefined),
      sendMessage: async (conversationId, transcript) => {
        try {
          if (demoTokenRef.current) {
            if (isMountedRef.current) {
              setDemoSyncState('syncing');
              setDemoSyncError(null);
            }
            const res = await api.sendDemoCustomerMessage(demoTokenRef.current, transcript, {
              conversationId,
              customerKey: demoCustomerKeyRef.current,
            });
            if (isMountedRef.current) setDemoSyncState('synced');
            return res;
          }
          return await api.sendMessage(conversationId, transcript);
        } catch (err) {
          if (demoTokenRef.current && isMountedRef.current) {
            setDemoSyncState('error');
            setDemoSyncError(err instanceof Error ? err.message : 'Sync failed');
          }
          if (err instanceof ApiError && err.status === 410 && onDemoExpiredRef.current) {
            onDemoExpiredRef.current(err.message);
          }
          throw err;
        }
      },
      switchLanguage: async (conversationId, language) => {
        try {
          if (demoTokenRef.current) {
            if (isMountedRef.current) {
              setDemoSyncState('syncing');
              setDemoSyncError(null);
            }
            const res = await api.switchDemoCustomerLanguage(
              demoTokenRef.current,
              language,
              conversationId,
              demoCustomerKeyRef.current
            );
            if (isMountedRef.current) setDemoSyncState('synced');
            return res;
          }
          return await api.switchLanguage(conversationId, language);
        } catch (err) {
          if (demoTokenRef.current && isMountedRef.current) {
            setDemoSyncState('error');
            setDemoSyncError(err instanceof Error ? err.message : 'Sync failed');
          }
          if (err instanceof ApiError && err.status === 410 && onDemoExpiredRef.current) {
            onDemoExpiredRef.current(err.message);
          }
          throw err;
        }
      },
      playMessage: (msg) => playMessageAndWait(msg),
      stopPlayback: stopAudioPlayback,
      onStateChange: (snapshot) => {
        if (isMountedRef.current) {
          setLiveSnapshot(snapshot);
        }
      },
      onSessionUpdate: (updatedSession) => {
        if (isMountedRef.current) {
          onSessionChangeRef.current(updatedSession);
        }
      },
      onRequestCreated: (req) => {
        if (isMountedRef.current) {
          onRequestCreatedRef.current(req);
        }
      },
    });
  }

  useEffect(() => {
    isMountedRef.current = true;
    api
      .getVoiceStatus()
      .then((status) => {
        if (isMountedRef.current) {
          setVoiceStatus(status);
          setVoiceStatusLoaded(true);
        }
      })
      .catch(() => {
        if (isMountedRef.current) {
          setVoiceStatusLoaded(true);
        }
      });

    return () => {
      isMountedRef.current = false;
      convGenerationRef.current += 1;
      void liveControllerRef.current?.destroy();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore stop errors during unmount
        }
      }
      stopStreamTracks();
      clearAudioCache();
    };
  }, [clearAudioCache, stopStreamTracks]);

  // Keep live controller synchronized with session updates & clean up on session change or completion
  useEffect(() => {
    sessionRef.current = session;
    if (!session) return;
    void liveControllerRef.current?.updateSessionContext(session, business);
  }, [business, session]);

  // Reset active voice/transcript/greeting playback state whenever a new conversation starts
  useEffect(() => {
    const nextId = session?.id ?? null;
    if (prevSessionIdRef.current !== null && prevSessionIdRef.current !== nextId) {
      convGenerationRef.current += 1;
      isStartingVoiceRef.current = false;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.ondataavailable = null;
          mediaRecorderRef.current.onstop = null;
          mediaRecorderRef.current.onerror = null;
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore stop errors on session reset
        }
        mediaRecorderRef.current = null;
      }
      stopStreamTracks();
      clearAudioCache();
      setIsRecording(false);
      setRecordingSeconds(0);
      setIsPreparingVoice(false);
      setIsPlayingGreeting(false);
      setPendingTranscript(null);
      setVoiceError(null);
      setErrorMsg(null);
      setEditingFields(false);
      setMobileDetailsExpanded(false);
    }
    prevSessionIdRef.current = nextId;
  }, [session?.id, clearAudioCache, stopStreamTracks]);

  useEffect(() => {
    if (session?.state === 'submitted' || session?.state === 'escalated') {
      setEditingFields(false);
    }
  }, [session?.state]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session?.messages.length, pendingTranscript]);

  const activeRequestType = useMemo(() => {
    if (!session?.activeRequestTypeId) return null;
    return business.requestTypes.find((r) => r.id === session.activeRequestTypeId) || null;
  }, [business.requestTypes, session?.activeRequestTypeId]);

  const dynamicQuickPrompts = useMemo(() => {
    const firstReq = business.requestTypes[0];
    const firstService = business.services[0];
    const reqName = firstReq?.name || 'Appointment';
    const srvName = firstService?.name || 'service';
    const prompts: Array<{ label: string; lang: SupportedLanguage; text: string }> = [];

    if (business.supportedLanguages.includes('en')) {
      prompts.push({
        label: 'Ask hours (EN)',
        lang: 'en',
        text: 'What are your operating hours and consultation fees?',
      });
      prompts.push({
        label: `Book ${reqName} (EN)`,
        lang: 'en',
        text: `I want to book a ${srvName} for tomorrow morning.`,
      });
    }
    if (business.supportedLanguages.includes('hinglish')) {
      prompts.push({
        label: 'Book request (Hinglish)',
        lang: 'hinglish',
        text: `Namaste, mujhe kal shaam ke liye ${reqName} book karni hai.`,
      });
    }
    if (business.supportedLanguages.includes('hi')) {
      prompts.push({
        label: 'सेवा जानकारी (हिन्दी)',
        lang: 'hi',
        text: 'नमस्ते, आपके क्लिनिक के खुलने का समय और शुल्क क्या है?',
      });
    }
    if (business.supportedLanguages.includes('mr')) {
      prompts.push({
        label: 'वेळ व शुल्क (मराठी)',
        lang: 'mr',
        text: 'नमस्कार, तुमच्या क्लिनिकची वेळ आणि तपासणी शुल्क किती आहे?',
      });
    }
    return prompts.slice(0, 5);
  }, [business]);

  const speakAssistantMessage = useCallback(
    async (msg: ChatMessage, forcePlay = false) => {
      if (!voiceStatus?.configured) return;
      if (!forcePlay && !autoSpeak) return;

      if (playingMsgId === msg.id) {
        stopAudioPlayback();
        return;
      }

      setVoiceError(null);
      try {
        const url = await getOrSynthesizeAudioUrl(msg);
        if (!isMountedRef.current) return;
        await playAudioUrl(msg.id, url);
      } catch (err) {
        if (!isMountedRef.current) return;
        setVoiceError(
          err instanceof Error ? err.message : 'Unable to generate spoken response.'
        );
      }
    },
    [autoSpeak, getOrSynthesizeAudioUrl, playAudioUrl, playingMsgId, stopAudioPlayback, voiceStatus?.configured]
  );

  const liveTurnBusy =
    liveSnapshot.status === 'starting' ||
    liveSnapshot.status === 'customer_speaking' ||
    liveSnapshot.status === 'transcribing' ||
    liveSnapshot.status === 'thinking' ||
    liveSnapshot.status === 'assistant_speaking';

  const handleStartLiveConversation = async () => {
    if (
      !session ||
      !voiceStatus?.configured ||
      sending ||
      isRecording ||
      isTranscribing ||
      isPreparingVoice ||
      isPlayingGreeting ||
      liveSnapshot.active
    ) {
      return;
    }

    setVoiceError(null);
    setErrorMsg(null);
    setPendingTranscript(null);
    setMobileServicesOpen(false);
    await liveControllerRef.current?.start(session, business);
  };

  const handleEndLiveConversation = async () => {
    await liveControllerRef.current?.stop();
  };

  const handleTogglePauseLiveConversation = async () => {
    if (liveSnapshot.status === 'paused' || liveSnapshot.autoplayBlockedMessage) {
      await liveControllerRef.current?.resume();
    } else if (liveSnapshot.active) {
      await liveControllerRef.current?.pause();
    }
  };

  const handleSend = async (
    textToSend: string,
    options?: {
      requestTypeId?: string;
      action?: 'confirm' | 'cancel';
      fromVoice?: boolean;
    }
  ) => {
    if (
      !session ||
      !textToSend.trim() ||
      sending ||
      isTranscribing ||
      isRecording ||
      isPreparingVoice ||
      isPlayingGreeting ||
      liveTurnBusy
    ) {
      return;
    }

    // Stop live mode cleanly when confirming/cancelling or starting a manual form workflow
    if (liveSnapshot.active && (options?.action || options?.requestTypeId)) {
      await liveControllerRef.current?.stop();
    }

    setSending(true);
    setErrorMsg(null);
    setVoiceError(null);
    if (demoToken) {
      setDemoSyncState('syncing');
      setDemoSyncError(null);
    }
    try {
      const res = demoToken
        ? await api.sendDemoCustomerMessage(demoToken, textToSend.trim(), {
            conversationId: session.id,
            requestTypeId: options?.requestTypeId,
            action: options?.action,
            customerKey: demoCustomerKey,
          })
        : await api.sendMessage(session.id, textToSend.trim(), {
            requestTypeId: options?.requestTypeId,
            action: options?.action,
          });
      if (demoToken) setDemoSyncState('synced');
      onSessionChange(res.session);
      if (res.request) {
        onRequestCreated(res.request);
      }
      if (options?.fromVoice) {
        setPendingTranscript(null);
      } else if (!options?.action && !options?.requestTypeId) {
        setInputText('');
      }

      if (!liveSnapshot.active) {
        const latestAssistant = [...res.session.messages]
          .reverse()
          .find((m) => m.role === 'assistant');

        if (latestAssistant && voiceStatus?.configured && autoSpeak) {
          speakAssistantMessage(latestAssistant, false).catch(() => {});
        }
      }
    } catch (err) {
      if (demoToken) {
        setDemoSyncState('error');
        setDemoSyncError(err instanceof Error ? err.message : 'Sync error');
      }
      if (err instanceof ApiError && err.status === 410 && onDemoExpired) {
        onDemoExpired(err.message);
      }
      setErrorMsg(err instanceof Error ? err.message : 'Unable to send message.');
    } finally {
      setSending(false);
    }
  };

  const stopRecording = useCallback(() => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        stopStreamTracks();
        setIsRecording(false);
      }
    } else {
      stopStreamTracks();
      setIsRecording(false);
    }
  }, [stopStreamTracks]);

  const startRecording = async () => {
    if (
      !session ||
      sending ||
      isTranscribing ||
      isRecording ||
      isPreparingVoice ||
      isPlayingGreeting ||
      isStartingVoiceRef.current ||
      liveSnapshot.active
    ) {
      return;
    }
    setVoiceError(null);
    setErrorMsg(null);

    if (!voiceStatus?.configured) {
      setVoiceError(
        'Voice input is unconfigured. Set SARVAM_API_KEY on the server or type below.'
      );
      return;
    }

    const caps = inspectBrowserVoiceCapabilities();
    if (!caps.hasMediaDevices || !caps.hasMediaRecorder) {
      setVoiceError(caps.notice);
      return;
    }

    unlockAudioPlayback();
    isStartingVoiceRef.current = true;
    setIsPreparingVoice(true);
    stopAudioPlayback();

    const activeGeneration = convGenerationRef.current;
    const firstMsg = session.messages[0];
    const initialGreeting: VoiceGreetingMessage | null =
      firstMsg && firstMsg.role === 'assistant'
        ? { id: firstMsg.id, content: firstMsg.content, language: firstMsg.language }
        : null;

    const maxSec = voiceStatus?.maxRecordingSeconds || MAX_RECORDING_SECONDS;

    try {
      await runVoiceInputStartSequence<MediaStream>({
        sessionId: session.id,
        greetingMessage: initialGreeting,
        playedMessageIds: playedMessageIdsRef.current,
        greetingHandledSessions: greetingHandledSessionsRef.current,
        requestMicrophone: () =>
          navigator.mediaDevices.getUserMedia({
            audio: {
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
            },
          }),
        releaseMicrophone: (stream) => {
          stream.getTracks().forEach((track) => track.stop());
          if (mediaStreamRef.current === stream) {
            mediaStreamRef.current = null;
          }
          if (recordTimerRef.current !== null) {
            window.clearInterval(recordTimerRef.current);
            recordTimerRef.current = null;
          }
        },
        playGreeting: (greeting) => playMessageAndWait(greeting, activeGeneration),
        onPlayingGreetingChange: (playing) => {
          if (isMountedRef.current && convGenerationRef.current === activeGeneration) {
            setIsPlayingGreeting(playing);
          }
        },
        onGreetingError: (message) => {
          if (isMountedRef.current && convGenerationRef.current === activeGeneration) {
            setVoiceError(message);
          }
        },
        isStale: () => !isMountedRef.current || convGenerationRef.current !== activeGeneration,
        startMediaRecorder: (stream) => {
          mediaStreamRef.current = stream;
          audioChunksRef.current = [];

          const mimeType = pickSupportedRecordingMimeType();
          let recorder: MediaRecorder;
          try {
            recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
          } catch {
            stopStreamTracks();
            throw new Error('Unable to initialize audio recorder in this browser.');
          }

          mediaRecorderRef.current = recorder;

          recorder.ondataavailable = (event) => {
            if (event.data && event.data.size > 0) {
              audioChunksRef.current.push(event.data);
            }
          };

          recorder.onerror = () => {
            stopStreamTracks();
            if (isMountedRef.current) {
              setIsRecording(false);
              setVoiceError('Audio recording encountered an unexpected browser error.');
            }
          };

          recorder.onstop = async () => {
            stopStreamTracks();
            if (!isMountedRef.current || convGenerationRef.current !== activeGeneration) return;

            setIsRecording(false);
            setRecordingSeconds(0);

            const recordedBlob = new Blob(audioChunksRef.current, {
              type: recorder.mimeType || 'audio/webm',
            });
            audioChunksRef.current = [];

            if (recordedBlob.size === 0) {
              setVoiceError('No audio was captured. Please hold the mic and speak clearly.');
              return;
            }

            setIsTranscribing(true);
            try {
              const wavResult = await convertBlobToMono16kWav(recordedBlob);
              const hint = resolveVadLanguageHint(
                session.language,
                business.supportedLanguages
              );
              const sttRes = await api.transcribeAudio(
                wavResult.wavBlob,
                hint,
                session.id,
                demoToken || undefined
              );
              if (!isMountedRef.current || convGenerationRef.current !== activeGeneration) return;

              setPendingTranscript({
                text: sttRes.transcript,
                detectedLanguage: sttRes.detectedLanguage,
                durationSeconds: sttRes.durationSeconds,
                modeUsed: sttRes.modeUsed,
              });
            } catch (err) {
              if (!isMountedRef.current || convGenerationRef.current !== activeGeneration) return;
              if (err instanceof ApiError && err.status === 410 && onDemoExpired) {
                onDemoExpired(err.message);
              }
              setVoiceError(err instanceof Error ? err.message : 'Unable to transcribe recording.');
            } finally {
              if (isMountedRef.current) {
                setIsTranscribing(false);
              }
            }
          };

          try {
            recorder.start(250);
            setRecordingSeconds(0);
            setIsRecording(true);
          } catch {
            mediaRecorderRef.current = null;
            stopStreamTracks();
            setIsRecording(false);
            throw new Error('Unable to initialize audio recorder in this browser.');
          }
        },
        startRecordingTimer: () => {
          recordTimerRef.current = window.setInterval(() => {
            setRecordingSeconds((prev) => {
              const next = prev + 1;
              if (next >= maxSec) {
                stopRecording();
              }
              return next;
            });
          }, 1000);
        },
      });
    } catch (err) {
      if (isMountedRef.current && convGenerationRef.current === activeGeneration) {
        if (err instanceof Error && err.message === 'Unable to initialize audio recorder in this browser.') {
          setVoiceError(err.message);
        } else {
          setVoiceError(formatMicrophoneError(err));
        }
      }
    } finally {
      isStartingVoiceRef.current = false;
      if (isMountedRef.current) {
        setIsPreparingVoice(false);
        setIsPlayingGreeting(false);
      }
    }
  };

  const handleLanguageSwitch = async (lang: SupportedLanguage) => {
    if (!session || isRecording || isPreparingVoice || isPlayingGreeting) return;
    if (liveSnapshot.active && liveControllerRef.current) {
      setErrorMsg(null);
      setVoiceError(null);
      await liveControllerRef.current.requestLanguageSwitch(lang);
      return;
    }
    if (sending || session.language === lang) return;
    const seq = ++langSwitchSeqRef.current;
    const targetSessionId = session.id;
    setSending(true);
    setErrorMsg(null);
    if (demoToken) {
      setDemoSyncState('syncing');
      setDemoSyncError(null);
    }
    try {
      const res = demoToken
        ? await api.switchDemoCustomerLanguage(demoToken, lang, targetSessionId, demoCustomerKey)
        : await api.switchLanguage(targetSessionId, lang);
      if (!isMountedRef.current || langSwitchSeqRef.current !== seq) {
        return;
      }
      if (demoToken) setDemoSyncState('synced');
      onSessionChange(res.session);
      const latestAssistant = [...res.session.messages]
        .reverse()
        .find((m) => m.role === 'assistant');
      if (latestAssistant && voiceStatus?.configured && autoSpeak) {
        speakAssistantMessage(latestAssistant, false).catch(() => {});
      }
    } catch (err) {
      if (demoToken && isMountedRef.current) {
        setDemoSyncState('error');
        setDemoSyncError(err instanceof Error ? err.message : 'Sync error');
      }
      if (err instanceof ApiError && err.status === 410 && onDemoExpired) {
        onDemoExpired(err.message);
      }
      if (isMountedRef.current && langSwitchSeqRef.current === seq) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to switch language.');
      }
    } finally {
      if (isMountedRef.current && langSwitchSeqRef.current === seq) {
        setSending(false);
      }
    }
  };

  const handleEscalate = async () => {
    if (!session || sending || isRecording || liveTurnBusy) return;
    if (liveSnapshot.active) {
      await liveControllerRef.current?.stop();
    }
    setSending(true);
    setErrorMsg(null);
    if (demoToken) {
      setDemoSyncState('syncing');
      setDemoSyncError(null);
    }
    try {
      const res = demoToken
        ? await api.escalateDemoConversation(
            demoToken,
            'Customer clicked Request Human Assistance',
            undefined,
            session.id,
            demoCustomerKey
          )
        : await api.escalateConversation(
            session.id,
            'Customer clicked Request Human Assistance'
          );
      if (demoToken) setDemoSyncState('synced');
      onSessionChange(res.session);
      if (res.request) {
        onRequestCreated(res.request);
      }
      const latestAssistant = [...res.session.messages]
        .reverse()
        .find((m) => m.role === 'assistant');
      if (latestAssistant && voiceStatus?.configured && autoSpeak) {
        speakAssistantMessage(latestAssistant, false).catch(() => {});
      }
    } catch (err) {
      if (demoToken) {
        setDemoSyncState('error');
        setDemoSyncError(err instanceof Error ? err.message : 'Sync error');
      }
      if (err instanceof ApiError && err.status === 410 && onDemoExpired) {
        onDemoExpired(err.message);
      }
      setErrorMsg(err instanceof Error ? err.message : 'Unable to request human assistance.');
    } finally {
      setSending(false);
    }
  };

  const handleResetChat = async () => {
    convGenerationRef.current += 1;
    isStartingVoiceRef.current = false;
    await liveControllerRef.current?.stop();
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.ondataavailable = null;
        mediaRecorderRef.current.onstop = null;
        mediaRecorderRef.current.onerror = null;
        mediaRecorderRef.current.stop();
      } catch {
        // Ignore stop error on reset
      }
      mediaRecorderRef.current = null;
    }
    stopStreamTracks();
    clearAudioCache();
    setIsRecording(false);
    setRecordingSeconds(0);
    setIsPreparingVoice(false);
    setIsPlayingGreeting(false);
    setPendingTranscript(null);
    setVoiceError(null);
    setErrorMsg(null);
    setMobileDetailsExpanded(false);
    setMobileServicesOpen(false);
    await onStartNewConversation(session?.language);
  };

  const handleOpenEditFields = () => {
    if (!session) return;
    setDraftEdits({ ...session.collectedData });
    setEditingFields(true);
    setMobileDetailsExpanded(true);
  };

  const handleSaveFieldEdits = async () => {
    if (!session || sending) return;
    setSending(true);
    setErrorMsg(null);
    if (demoToken) {
      setDemoSyncState('syncing');
      setDemoSyncError(null);
    }
    try {
      const res = demoToken
        ? await api.updateDemoCollectedFields(demoToken, draftEdits, session.id, demoCustomerKey)
        : await api.updateCollectedFields(session.id, draftEdits);
      if (demoToken) setDemoSyncState('synced');
      onSessionChange(res.session);
      setEditingFields(false);
    } catch (err) {
      if (demoToken) {
        setDemoSyncState('error');
        setDemoSyncError(err instanceof Error ? err.message : 'Sync error');
      }
      if (err instanceof ApiError && err.status === 410 && onDemoExpired) {
        onDemoExpired(err.message);
      }
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update fields.');
    } finally {
      setSending(false);
    }
  };

  if (!session) {
    return (
      <div className={isCustomerMode ? 'p-4 flex-1 flex items-center justify-center' : 'max-w-[1360px] mx-auto px-4 sm:px-8 py-12'}>
        <div className="bg-white border border-[#E6E1D6] rounded-xl p-8 text-center w-full max-w-md">
          <p className="text-sm text-[#4B5553]">Initializing Customer Voice Desk…</p>
        </div>
      </div>
    );
  }

  const maxSec = voiceStatus?.maxRecordingSeconds || MAX_RECORDING_SECONDS;
  const voiceConfigured = Boolean(voiceStatus?.configured);
  const combinedError = liveSnapshot.error || voiceError || errorMsg;
  const completedRequiredCount = activeRequestType
    ? activeRequestType.fields.filter((f) => f.required && Boolean(session.collectedData[f.key])).length
    : 0;
  const totalRequiredCount = activeRequestType
    ? activeRequestType.fields.filter((f) => f.required).length
    : 0;
  const isTerminalState = session.state === 'submitted' || session.state === 'escalated';

  const pendingSwitchLabel = liveSnapshot.pendingLanguageSwitch
    ? `Switching to ${LANGUAGE_LABELS[liveSnapshot.pendingLanguageSwitch]} after this turn…`
    : null;

  const statusHelperText = pendingSwitchLabel
    ? pendingSwitchLabel
    : liveSnapshot.autoplayBlockedMessage
      ? liveSnapshot.notice || 'Browser paused audio playback. Tap Play & Resume to continue.'
    : liveSnapshot.active || liveSnapshot.status === 'error'
      ? liveSnapshot.notice ||
        (liveSnapshot.status === 'starting'
          ? 'Preparing microphone and welcome message…'
          : liveSnapshot.status === 'listening'
            ? 'Hands-free mic active — speak naturally'
            : liveSnapshot.status === 'customer_speaking'
              ? 'Hearing your voice… pause briefly when finished'
              : liveSnapshot.status === 'transcribing'
                ? 'Converting audio and transcribing…'
                : liveSnapshot.status === 'thinking'
                  ? 'Understanding request and preparing reply…'
                  : liveSnapshot.status === 'assistant_speaking'
                    ? 'Playing assistant reply… microphone paused'
                    : liveSnapshot.status === 'paused'
                      ? 'Live listening paused'
                      : 'Voice turn interrupted — you can retry or type below')
      : isPlayingGreeting
        ? 'Playing welcome message… recording starts automatically once finished'
        : isPreparingVoice
          ? 'Requesting microphone permission…'
          : isRecording
            ? 'Recording… tap Stop when done (25s max)'
            : isTranscribing
              ? 'Converting to 16 kHz mono WAV & transcribing…'
              : voiceConfigured
                ? 'Tap Start Live Conversation for hands-free voice turns'
                : 'Text input active below';

  const inputPlaceholder =
    session.language === 'hi'
      ? 'यहाँ लिखें (हिन्दी, मराठी, English, Hinglish)…'
      : session.language === 'mr'
        ? 'येथे टाइप करा (मराठी, English, हिन्दी)…'
        : session.language === 'hinglish'
          ? 'Yahan type karein (English, Hindi, Marathi)…'
          : 'Type a message…';

  // ============================================================================
  // PART B — MOBILE CUSTOMER MODE (?mode=customer)
  // ============================================================================
  if (isCustomerMode) {
    const showMobileRequestSummary =
      Boolean(activeRequestType && session.state !== 'idle') || session.state === 'escalated';
    const showDetailsContent =
      editingFields || mobileDetailsExpanded || session.state === 'awaiting_confirmation';

    return (
      <div className="flex-1 min-h-0 flex flex-col w-full max-w-2xl mx-auto bg-[#FAF8F4] overflow-hidden">
        {/* Compact Mobile Customer Header */}
        <header className="shrink-0 bg-white border-b border-[#E6E1D6] px-3.5 py-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="min-w-0 flex-1">
              <h1 className="text-base font-semibold tracking-tight text-[#161B1A] truncate">
                {business.name}
              </h1>
              <p className="text-[11px] text-[#727B78] truncate">
                {business.category}
                {demoToken && (
                  <span className="ml-1.5 font-mono">
                    · {shortenDiagId(demoToken)} ·{' '}
                    <span
                      className={
                        demoSyncState === 'error'
                          ? 'text-[#B91C1C]'
                          : demoSyncState === 'syncing'
                            ? 'text-[#B45309]'
                            : 'text-[#15803D]'
                      }
                    >
                      {demoSyncState === 'error'
                        ? `Sync Error`
                        : demoSyncState === 'syncing'
                          ? 'Syncing…'
                          : 'Synced'}
                    </span>
                  </span>
                )}
              </p>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {voiceConfigured && (
                <button
                  type="button"
                  onClick={() => {
                    if (autoSpeak) stopAudioPlayback();
                    setAutoSpeak((v) => !v);
                  }}
                  aria-label={autoSpeak ? 'Mute auto-speak' : 'Enable auto-speak'}
                  title={autoSpeak ? 'Auto-Speak On' : 'Auto-Speak Off'}
                  className="inline-flex items-center justify-center min-w-[40px] min-h-[40px] rounded-lg border border-[#E6E1D6] bg-[#FAF8F4] text-[#4B5553] hover:text-[#0F766E] cursor-pointer"
                >
                  {autoSpeak ? (
                    <Volume2 className="w-4 h-4 text-[#0F766E]" aria-hidden="true" />
                  ) : (
                    <VolumeX className="w-4 h-4" aria-hidden="true" />
                  )}
                </button>
              )}

              {business.escalationRules.allowCustomerEscalation && session.state !== 'escalated' && (
                <button
                  type="button"
                  disabled={sending || isRecording || liveTurnBusy}
                  onClick={handleEscalate}
                  className="inline-flex items-center gap-1 min-h-[40px] px-2.5 text-xs font-medium text-[#161B1A] bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg disabled:opacity-45 whitespace-nowrap cursor-pointer"
                >
                  <PhoneForwarded className="w-3.5 h-3.5 text-[#0F766E]" aria-hidden="true" />
                  <span>Help</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleResetChat}
                className="inline-flex items-center gap-1 min-h-[40px] px-2.5 text-xs font-medium text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] rounded-lg whitespace-nowrap cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Reset</span>
              </button>
            </div>
          </div>

          {/* Compact Language Switcher + Optional Services Drawer Toggle */}
          <div className="flex items-center gap-2 min-w-0">
            <div
              role="group"
              aria-label="Conversation language"
              className="flex-1 min-w-0 grid grid-flow-col auto-cols-fr gap-1 p-1 bg-[#F3EFE7] border border-[#E6E1D6] rounded-lg"
            >
              {business.supportedLanguages.map((lang) => {
                const active = session.language === lang;
                const pendingTarget = liveSnapshot.pendingLanguageSwitch === lang;
                return (
                  <button
                    key={lang}
                    type="button"
                    disabled={
                      sending ||
                      isRecording ||
                      isPreparingVoice ||
                      isPlayingGreeting ||
                      (!liveSnapshot.active && liveTurnBusy)
                    }
                    onClick={() => handleLanguageSwitch(lang)}
                    className={`min-h-[36px] px-1.5 py-1 text-xs font-medium rounded-md transition-colors truncate cursor-pointer ${
                      active
                        ? 'bg-white text-[#0F766E] shadow-xs'
                        : pendingTarget
                          ? 'bg-[#CCFBF1] text-[#0F766E]'
                          : 'text-[#4B5553] hover:text-[#161B1A]'
                    }`}
                  >
                    {LANGUAGE_LABELS[lang]}
                  </button>
                );
              })}
            </div>

            {session.state === 'idle' && (
              <button
                type="button"
                onClick={() => setMobileServicesOpen((v) => !v)}
                className="min-h-[44px] px-2.5 text-xs font-medium text-[#4B5553] bg-white border border-[#E6E1D6] rounded-lg shrink-0 cursor-pointer"
              >
                {mobileServicesOpen ? 'Hide' : 'Services'}
              </button>
            )}
          </div>

          {mobileServicesOpen && session.state === 'idle' && (
            <div className="pt-2 border-t border-[#E6E1D6] max-h-52 overflow-y-auto space-y-2">
              <p className="text-[11px] font-medium text-[#727B78]">
                Tap a workflow to start, or ask by voice below
              </p>
              <div className="grid grid-cols-1 gap-1.5">
                {business.requestTypes.map((rt) => (
                  <button
                    key={rt.id}
                    type="button"
                    disabled={sending || isRecording || isTranscribing || liveTurnBusy}
                    onClick={() => {
                      setMobileServicesOpen(false);
                      void handleSend(`I would like to start ${rt.name}`, { requestTypeId: rt.id });
                    }}
                    className="w-full text-left px-3 py-2.5 min-h-[44px] bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <span className="text-xs font-medium text-[#161B1A] truncate">{rt.name}</span>
                    <span className="text-xs font-medium text-[#0F766E] shrink-0">Start</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </header>

        {/* Compact Request Progress / Confirmation Summary (Visible when workflow active or terminal) */}
        {showMobileRequestSummary && (
          <div
            className={`shrink-0 border-b px-3.5 py-2.5 ${
              session.state === 'awaiting_confirmation'
                ? 'bg-[#F0FDFA] border-[#CCFBF1]'
                : session.state === 'escalated'
                  ? 'bg-[#FEF2F2] border-[#FECACA]'
                  : 'bg-white border-[#E6E1D6]'
            }`}
          >
            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-[#161B1A] truncate">
                  {session.state === 'escalated'
                    ? 'Human Assistance Requested'
                    : session.state === 'submitted'
                      ? `Submitted · ${session.linkedRequestId}`
                      : session.state === 'awaiting_confirmation'
                        ? `Confirm ${activeRequestType?.name || 'Request'}`
                        : `${activeRequestType?.name || 'Request'} · ${completedRequiredCount}/${totalRequiredCount} required`}
                </p>
                {session.state === 'escalated' && (
                  <p className="text-[11px] text-[#991B1B] truncate">
                    {business.escalationRules.callbackSlaText} · Ref {session.linkedRequestId}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {activeRequestType &&
                  (session.state === 'collecting_fields' || session.state === 'awaiting_confirmation') &&
                  !editingFields && (
                    <button
                      type="button"
                      onClick={handleOpenEditFields}
                      className="inline-flex items-center gap-1 min-h-[36px] px-2 text-xs font-medium text-[#0F766E] cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Edit</span>
                    </button>
                  )}
                {activeRequestType && session.state !== 'escalated' && (
                  <button
                    type="button"
                    onClick={() => setMobileDetailsExpanded((v) => !v)}
                    className="inline-flex items-center gap-1 min-h-[36px] px-2 text-xs font-medium text-[#4B5553] cursor-pointer"
                  >
                    <span>{showDetailsContent ? 'Hide' : 'Details'}</span>
                    {showDetailsContent ? (
                      <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                  </button>
                )}
              </div>
            </div>

            {activeRequestType && showDetailsContent && session.state !== 'escalated' && (
              <div className="mt-2 pt-2 border-t border-[#E6E1D6]/80 max-h-48 overflow-y-auto">
                {editingFields ? (
                  <div className="space-y-2.5">
                    {activeRequestType.fields.map((field) => (
                      <div key={field.key}>
                        <label className="block text-[11px] font-medium text-[#161B1A] mb-1">
                          {field.label} ({field.required ? 'Required' : 'Optional'})
                        </label>
                        {field.type === 'select' && field.options.length > 0 ? (
                          <select
                            value={draftEdits[field.key] || ''}
                            onChange={(e) =>
                              setDraftEdits((prev) => ({ ...prev, [field.key]: e.target.value }))
                            }
                            className="w-full min-h-[40px] px-3 py-1.5 text-sm bg-white border border-[#E6E1D6] rounded-lg text-[#161B1A]"
                          >
                            <option value="">Select…</option>
                            {field.options.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type="text"
                            value={draftEdits[field.key] || ''}
                            onChange={(e) =>
                              setDraftEdits((prev) => ({ ...prev, [field.key]: e.target.value }))
                            }
                            placeholder={field.placeholder}
                            className="w-full min-h-[40px] px-3 py-1.5 text-sm bg-white border border-[#E6E1D6] rounded-lg text-[#161B1A]"
                          />
                        )}
                      </div>
                    ))}
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setEditingFields(false)}
                        className="min-h-[40px] px-3 text-xs font-medium text-[#4B5553] bg-white border border-[#E6E1D6] rounded-lg cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={sending}
                        onClick={handleSaveFieldEdits}
                        className="min-h-[40px] px-3.5 text-xs font-medium text-white bg-[#0F766E] rounded-lg cursor-pointer"
                      >
                        Save Details
                      </button>
                    </div>
                  </div>
                ) : (
                  <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                    {activeRequestType.fields.map((field) => {
                      const val = session.collectedData[field.key];
                      const needsAddressDetail = session.pendingAddressDetailKey === field.key;
                      return (
                        <div key={field.key} className="flex items-baseline justify-between gap-2 py-0.5">
                          <dt className="text-[#4B5553] shrink-0">{field.label}:</dt>
                          <dd
                            className={`font-medium text-right truncate ${
                              needsAddressDetail
                                ? 'text-[#B45309]'
                                : val
                                  ? 'text-[#161B1A]'
                                  : 'text-[#727B78]'
                            }`}
                          >
                            {val
                              ? needsAddressDetail
                                ? `${val} (Needs flat/landmark)`
                                : val
                              : 'Pending'}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                )}
              </div>
            )}

            {session.state === 'awaiting_confirmation' && !editingFields && (
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  disabled={sending || isRecording || liveTurnBusy}
                  onClick={() => handleSend('Cancel', { action: 'cancel' })}
                  className="min-h-[44px] px-3.5 text-xs font-medium text-[#4B5553] bg-white border border-[#E6E1D6] rounded-lg shrink-0 cursor-pointer"
                >
                  Cancel Draft
                </button>
                <button
                  type="button"
                  disabled={sending || isRecording || liveTurnBusy}
                  onClick={() => handleSend('Confirm', { action: 'confirm' })}
                  className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 text-xs font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg cursor-pointer"
                >
                  <Check className="w-4 h-4" aria-hidden="true" />
                  <span>Confirm & Submit</span>
                </button>
              </div>
            )}

            {isTerminalState && (
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#15803D]">
                  <UserCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{session.state === 'submitted' ? 'Saved for front desk' : 'Callback queued'}</span>
                </span>
                <button
                  type="button"
                  onClick={handleResetChat}
                  className="min-h-[40px] px-3 text-xs font-medium text-[#0F766E] bg-white border border-[#CCFBF1] rounded-lg cursor-pointer"
                >
                  New Conversation
                </button>
              </div>
            )}
          </div>
        )}

        {/* Voice Unconfigured Notice */}
        {voiceStatusLoaded && !voiceConfigured && (
          <div className="shrink-0 px-3.5 py-2 bg-[#FFFBEB] border-b border-[#FDE68A] text-[11px] text-[#92400E]">
            Voice audio unavailable (<span className="font-mono">SARVAM_API_KEY</span> unset). Text chat works normally.
          </div>
        )}

        {/* Scrollable Conversation Thread */}
        <div
          aria-label="Customer conversation messages"
          className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3.5 space-y-3"
        >
          {session.messages.map((msg) => {
            const isCustomer = msg.role === 'customer';
            const isOwner = msg.role === 'owner';
            const isAssistant = msg.role === 'assistant';
            const isPlaying = playingMsgId === msg.id;
            const isSynthesizing = synthesizingMsgId === msg.id;
            const isAutoplayBlocked = autoplayBlockedMsgId === msg.id;

            return (
              <div
                key={msg.id}
                className={`flex flex-col ${isCustomer ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-line break-words ${
                    isCustomer
                      ? 'bg-[#F0FDFA] border border-[#CCFBF1] text-[#161B1A]'
                      : isOwner
                        ? 'bg-[#FFFBEB] border border-[#FDE68A] text-[#161B1A]'
                        : 'bg-white border border-[#E6E1D6] text-[#161B1A]'
                  }`}
                >
                  {msg.content}
                </div>
                <div className="mt-1 px-1 text-[11px] text-[#727B78] flex flex-wrap items-center gap-1.5 tabular-nums">
                  <span>{isCustomer ? 'You' : isOwner ? 'Owner' : 'Front Desk'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatTime(msg.timestamp)}</span>
                  {isAssistant && voiceConfigured && (
                    <>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        disabled={isSynthesizing}
                        onClick={() => speakAssistantMessage(msg, true)}
                        className="inline-flex items-center gap-1 py-1 px-1.5 font-medium text-[#0F766E] hover:underline disabled:opacity-50 cursor-pointer"
                      >
                        {isSynthesizing ? (
                          <>
                            <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                            <span>Loading…</span>
                          </>
                        ) : isPlaying ? (
                          <>
                            <Square className="w-3 h-3" aria-hidden="true" />
                            <span>Stop</span>
                          </>
                        ) : (
                          <>
                            <Volume2 className="w-3 h-3" aria-hidden="true" />
                            <span>{isAutoplayBlocked ? 'Tap to Listen' : 'Listen'}</span>
                          </>
                        )}
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
          <div ref={scrollEndRef} />
        </div>

        {/* Autoplay Blocked Recovery Banner */}
        {liveSnapshot.autoplayBlockedMessage && (
          <div className="shrink-0 px-3.5 py-2.5 bg-[#FFFBEB] border-t border-[#FDE68A] flex items-center justify-between gap-2">
            <span className="text-xs text-[#92400E] font-medium">
              Audio paused by browser autoplay setting.
            </span>
            <button
              type="button"
              onClick={handleTogglePauseLiveConversation}
              className="min-h-[40px] px-3 text-xs font-semibold text-white bg-[#0F766E] rounded-lg shrink-0 cursor-pointer"
            >
              Play Response &amp; Resume
            </button>
          </div>
        )}

        {/* Push-to-Talk Transcript Review Panel */}
        {pendingTranscript && !liveSnapshot.active && (
          <div className="shrink-0 px-3.5 py-3 bg-[#F0FDFA] border-t border-[#CCFBF1] space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[#115E59]">Review &amp; Send</span>
              <span className="text-[#4B5553] tabular-nums">
                {LANGUAGE_LABELS[pendingTranscript.detectedLanguage]} · {pendingTranscript.durationSeconds}s
              </span>
            </div>
            <textarea
              rows={2}
              value={pendingTranscript.text}
              onChange={(e) =>
                setPendingTranscript((prev) =>
                  prev ? { ...prev, text: e.target.value } : null
                )
              }
              disabled={sending}
              className="w-full px-3 py-2 text-sm bg-white border border-[#CCFBF1] rounded-lg text-[#161B1A]"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={sending}
                onClick={() => setPendingTranscript(null)}
                className="min-h-[44px] px-3 text-xs font-medium text-[#4B5553] bg-white border border-[#E6E1D6] rounded-lg cursor-pointer"
              >
                Discard
              </button>
              <button
                type="button"
                disabled={sending || !pendingTranscript.text.trim()}
                onClick={() => handleSend(pendingTranscript.text, { fromVoice: true })}
                className="min-h-[44px] inline-flex items-center gap-1.5 px-4 text-xs font-semibold text-white bg-[#0F766E] rounded-lg cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{sending ? 'Sending…' : 'Send'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Error Banner */}
        {combinedError && (
          <div className="shrink-0 px-3.5 py-2 bg-[#FEF2F2] border-t border-[#FECACA] text-xs text-[#B91C1C] flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="break-words">{combinedError}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setVoiceError(null);
                setErrorMsg(null);
              }}
              className="min-h-[36px] px-2 text-[11px] font-medium underline shrink-0 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Bottom Thumb-Zone Controls & Text Fallback */}
        <div className="shrink-0 bg-white border-t border-[#E6E1D6] px-3.5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-2">
          {/* Live Status Indicator */}
          <div className="flex items-center justify-between gap-2 text-xs min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              {liveSnapshot.status === 'transcribing' ||
              liveSnapshot.status === 'thinking' ||
              liveSnapshot.status === 'starting' ||
              isTranscribing ||
              isPreparingVoice ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0F766E] shrink-0" aria-hidden="true" />
              ) : liveSnapshot.status === 'assistant_speaking' || isPlayingGreeting ? (
                <Volume2 className="w-3.5 h-3.5 text-[#0F766E] shrink-0" aria-hidden="true" />
              ) : (
                <Radio
                  className={`w-3.5 h-3.5 shrink-0 ${
                    liveSnapshot.active ? 'text-[#0F766E]' : 'text-[#727B78]'
                  }`}
                  aria-hidden="true"
                />
              )}
              <span className="font-semibold text-[#161B1A] shrink-0">
                {isRecording
                  ? 'Push-to-Talk Recording'
                  : isTranscribing
                    ? 'Transcribing'
                    : isPlayingGreeting
                      ? 'Assistant Speaking'
                      : LIVE_STATUS_LABELS[liveSnapshot.status]}
              </span>
            </div>
            <span className="text-[11px] text-[#727B78] truncate text-right">
              {statusHelperText}
            </span>
          </div>

          {/* Primary Voice Action Row */}
          <div className="flex items-center gap-2">
            {liveSnapshot.active ? (
              <>
                <button
                  type="button"
                  onClick={handleEndLiveConversation}
                  className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 px-4 text-sm font-semibold text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-xl cursor-pointer"
                >
                  <Square className="w-4 h-4" aria-hidden="true" />
                  <span>End Conversation</span>
                </button>
                <button
                  type="button"
                  onClick={handleTogglePauseLiveConversation}
                  className="min-h-[48px] inline-flex items-center justify-center gap-1.5 px-3.5 text-xs font-medium text-[#161B1A] bg-[#FAF8F4] border border-[#E6E1D6] rounded-xl shrink-0 cursor-pointer"
                >
                  {liveSnapshot.status === 'paused' ? (
                    <>
                      <Play className="w-4 h-4 text-[#0F766E]" aria-hidden="true" />
                      <span>Resume</span>
                    </>
                  ) : (
                    <>
                      <Pause className="w-4 h-4" aria-hidden="true" />
                      <span>Pause</span>
                    </>
                  )}
                </button>
              </>
            ) : isRecording ? (
              <button
                type="button"
                onClick={stopRecording}
                className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-4 text-sm font-semibold text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-xl cursor-pointer"
              >
                <Square className="w-4 h-4" aria-hidden="true" />
                <span>Stop Recording</span>
                <span className="font-mono text-xs tabular-nums">
                  {formatTimer(recordingSeconds)} / {formatTimer(maxSec)}
                </span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={
                    !voiceConfigured ||
                    sending ||
                    isTranscribing ||
                    isPreparingVoice ||
                    isPlayingGreeting ||
                    isTerminalState
                  }
                  onClick={handleStartLiveConversation}
                  className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 px-4 text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-45 rounded-xl cursor-pointer"
                >
                  <Mic className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {voiceConfigured ? 'Start Live Conversation' : 'Voice Unconfigured'}
                  </span>
                </button>

                {voiceConfigured && (
                  <button
                    type="button"
                    disabled={
                      sending ||
                      isTranscribing ||
                      isPreparingVoice ||
                      isPlayingGreeting ||
                      isTerminalState
                    }
                    onClick={startRecording}
                    aria-label="Tap to speak (push to talk)"
                    className="min-h-[48px] inline-flex items-center justify-center gap-1.5 px-3 text-xs font-medium text-[#161B1A] bg-[#FAF8F4] border border-[#E6E1D6] hover:border-[#0F766E] disabled:opacity-45 rounded-xl shrink-0 cursor-pointer"
                  >
                    <Mic className="w-3.5 h-3.5 text-[#0F766E]" aria-hidden="true" />
                    <span>Tap to Speak</span>
                  </button>
                )}
              </>
            )}
          </div>

          {/* Unobtrusive Text Fallback */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend(inputText);
            }}
            className="flex items-center gap-2 min-w-0"
          >
            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              disabled={sending || isRecording || isTranscribing || liveTurnBusy}
              placeholder={inputPlaceholder}
              className="flex-1 min-w-0 min-h-[44px] px-3.5 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-xl text-[#161B1A] placeholder:text-[#727B78] focus:outline-none focus:border-[#0F766E]"
            />
            <button
              type="submit"
              disabled={sending || isRecording || isTranscribing || liveTurnBusy || !inputText.trim()}
              aria-label="Send text message"
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 text-sm font-medium text-[#161B1A] bg-[#FAF8F4] border border-[#E6E1D6] hover:border-[#0F766E] hover:text-[#0F766E] disabled:opacity-45 rounded-xl shrink-0 cursor-pointer"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
              <span>Send</span>
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ============================================================================
  // DEFAULT DESKTOP WORKSPACE VIEW
  // ============================================================================
  return (
    <div className="max-w-[1360px] mx-auto px-4 sm:px-8 py-6 sm:py-8">
      {/* Context Bar */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-[#E6E1D6]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-[#161B1A]">
              {business.name}
            </h1>
            {demoToken && (
              <span className="px-2 py-0.5 text-[11px] font-medium text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] rounded-md">
                Temporary Demo
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-[#4B5553] flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>{business.category}</span>
            <span aria-hidden="true">·</span>
            <span>{business.address || 'Front Desk'}</span>
            {business.phone && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-xs tabular-nums">{business.phone}</span>
              </>
            )}
          </p>
          {demoToken && (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-mono text-[#727B78]">
              <span>Demo: {shortenDiagId(demoToken)}</span>
              <span>·</span>
              <span>Conv: {shortenDiagId(session.id)}</span>
              <span>·</span>
              <span>Origin: {demoOrigin || 'web'}</span>
              <span>·</span>
              <span
                className={
                  demoSyncState === 'error'
                    ? 'text-[#B91C1C]'
                    : demoSyncState === 'syncing'
                      ? 'text-[#B45309]'
                      : 'text-[#15803D]'
                }
              >
                {demoSyncState === 'error'
                  ? `Sync error${demoSyncError ? `: ${demoSyncError}` : ''}`
                  : demoSyncState === 'syncing'
                    ? 'Syncing…'
                    : 'Synced'}
              </span>
            </div>
          )}
        </div>

        {/* Language Switcher + Escalate + Optional End Demo */}
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div
            role="group"
            aria-label="Conversation language"
            className="inline-flex items-center p-1 bg-[#F3EFE7] border border-[#E6E1D6] rounded-lg"
          >
            {business.supportedLanguages.map((lang) => {
              const active = session.language === lang;
              const pendingTarget = liveSnapshot.pendingLanguageSwitch === lang;
              return (
                <button
                  key={lang}
                  type="button"
                  disabled={
                    sending ||
                    isRecording ||
                    isPreparingVoice ||
                    isPlayingGreeting ||
                    (!liveSnapshot.active && liveTurnBusy)
                  }
                  onClick={() => handleLanguageSwitch(lang)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white text-[#0F766E] shadow-xs'
                      : pendingTarget
                        ? 'bg-[#CCFBF1] text-[#0F766E]'
                        : 'text-[#4B5553] hover:text-[#161B1A]'
                  }`}
                >
                  {LANGUAGE_LABELS[lang]}
                </button>
              );
            })}
          </div>

          {business.escalationRules.allowCustomerEscalation && session.state !== 'escalated' && (
            <button
              type="button"
              disabled={sending || isRecording || liveTurnBusy}
              onClick={handleEscalate}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#161B1A] bg-white border border-[#E6E1D6] hover:border-[#0F766E] hover:text-[#0F766E] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <PhoneForwarded className="w-3.5 h-3.5" aria-hidden="true" />
              Request Human Assistance
            </button>
          )}

          {demoToken && onEndDemo && (
            <button
              type="button"
              onClick={() => void onEndDemo()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#B91C1C] bg-white border border-[#FECACA] hover:bg-[#FEF2F2] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              End Demo
            </button>
          )}
        </div>
      </div>

      {/* Main Two-Column Workspace */}
      <div className="mt-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Conversational Interface */}
        <section
          aria-label="Customer voice and text conversation"
          className="lg:col-span-7 bg-white border border-[#E6E1D6] rounded-xl flex flex-col min-h-[620px] max-h-[820px]"
        >
          {/* Thread Subheader */}
          <div className="px-5 py-3.5 border-b border-[#E6E1D6] flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-xs text-[#4B5553]">
              <MessageSquare className="w-4 h-4 text-[#0F766E]" aria-hidden="true" />
              <span className="font-medium text-[#161B1A]">Customer Voice Desk</span>
              <span aria-hidden="true">·</span>
              <span>Language: {LANGUAGE_LABELS[session.language]}</span>
              {(liveSnapshot.active || liveSnapshot.status === 'error') && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-[#0F766E]">
                    Live: {LIVE_STATUS_LABELS[liveSnapshot.status]}
                  </span>
                </>
              )}
              {voiceStatusLoaded && !voiceConfigured && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#B45309]">Voice unconfigured (text active)</span>
                </>
              )}
            </div>

            <div className="flex items-center gap-4 shrink-0">
              {voiceConfigured && (
                <button
                  type="button"
                  onClick={() => {
                    if (autoSpeak) stopAudioPlayback();
                    setAutoSpeak((v) => !v);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#4B5553] hover:text-[#0F766E] cursor-pointer"
                >
                  {autoSpeak ? (
                    <>
                      <Volume2 className="w-3.5 h-3.5 text-[#0F766E]" aria-hidden="true" />
                      <span>Auto-Speak On</span>
                    </>
                  ) : (
                    <>
                      <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Auto-Speak Off</span>
                    </>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={handleResetChat}
                className="text-xs font-medium text-[#0F766E] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                Reset Chat
              </button>
            </div>
          </div>

          {/* Unconfigured Notice */}
          {voiceStatusLoaded && !voiceConfigured && (
            <div className="px-5 py-2.5 bg-[#FFFBEB] border-b border-[#FDE68A] text-xs text-[#92400E]">
              Sarvam voice input and spoken replies are unconfigured because{' '}
              <span className="font-mono">SARVAM_API_KEY</span> is not set on the server. All
              text workflows remain active.
            </div>
          )}

          {/* Quick-Start Sample Prompts (Desktop Only) */}
          <div className="px-5 py-3 bg-[#FAF8F4] border-b border-[#E6E1D6] flex flex-wrap items-center gap-2">
            <span className="text-xs text-[#727B78] mr-1">Try:</span>
            {dynamicQuickPrompts.map((p) => (
              <button
                key={p.label}
                type="button"
                disabled={sending || isRecording || isTranscribing || liveTurnBusy}
                onClick={() => handleSend(p.text)}
                className="px-2.5 py-1 text-xs text-[#161B1A] bg-white border border-[#E6E1D6] hover:border-[#0F766E] hover:text-[#0F766E] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Messages List */}
          <div className="flex-1 overflow-y-auto px-5 py-5 space-y-4">
            {session.messages.map((msg) => {
              const isCustomer = msg.role === 'customer';
              const isOwner = msg.role === 'owner';
              const isAssistant = msg.role === 'assistant';
              const isPlaying = playingMsgId === msg.id;
              const isSynthesizing = synthesizingMsgId === msg.id;
              const isAutoplayBlocked = autoplayBlockedMsgId === msg.id;

              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isCustomer ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[85%] rounded-xl px-4 py-3 text-sm leading-relaxed whitespace-pre-line ${
                      isCustomer
                        ? 'bg-[#F0FDFA] border border-[#CCFBF1] text-[#161B1A]'
                        : isOwner
                          ? 'bg-[#FFFBEB] border border-[#FDE68A] text-[#161B1A]'
                          : 'bg-[#FAF8F4] border border-[#E6E1D6] text-[#161B1A]'
                    }`}
                  >
                    {msg.content}
                  </div>
                  <div className="mt-1 px-1 text-[11px] text-[#727B78] flex flex-wrap items-center gap-2 tabular-nums">
                    <span>
                      {isCustomer ? 'Customer' : isOwner ? 'Business Owner' : 'Front Desk'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{LANGUAGE_LABELS[msg.language]}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatTime(msg.timestamp)}</span>

                    {isAssistant && voiceConfigured && (
                      <>
                        <span aria-hidden="true">·</span>
                        <button
                          type="button"
                          disabled={isSynthesizing}
                          onClick={() => speakAssistantMessage(msg, true)}
                          className="inline-flex items-center gap-1 font-medium text-[#0F766E] hover:underline disabled:opacity-50 cursor-pointer"
                        >
                          {isSynthesizing ? (
                            <>
                              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                              <span>Generating audio…</span>
                            </>
                          ) : isPlaying ? (
                            <>
                              <Square className="w-3 h-3" aria-hidden="true" />
                              <span>Stop</span>
                            </>
                          ) : (
                            <>
                              <Volume2 className="w-3 h-3" aria-hidden="true" />
                              <span>{isAutoplayBlocked ? 'Listen (Blocked Autoplay)' : 'Listen'}</span>
                            </>
                          )}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
            <div ref={scrollEndRef} />
          </div>

          {/* Inline Confirmation Bar inside thread when awaiting confirmation */}
          {session.state === 'awaiting_confirmation' && (
            <div className="px-5 py-3 bg-[#F0FDFA] border-t border-[#CCFBF1] flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs font-medium text-[#115E59]">
                Review the request summary on the right, then confirm to send it to the owner inbox.
              </p>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={sending || isRecording || liveTurnBusy}
                  onClick={() => handleSend('Cancel', { action: 'cancel' })}
                  className="px-3 py-1.5 text-xs font-medium text-[#4B5553] bg-white border border-[#E6E1D6] hover:text-[#161B1A] rounded-lg cursor-pointer"
                >
                  Cancel Draft
                </button>
                <button
                  type="button"
                  disabled={sending || isRecording || liveTurnBusy}
                  onClick={() => handleSend('Confirm', { action: 'confirm' })}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  Confirm &amp; Submit
                </button>
              </div>
            </div>
          )}

          {/* Autoplay Blocked Recovery Banner for Live Mode */}
          {liveSnapshot.autoplayBlockedMessage && (
            <div className="px-5 py-3 bg-[#FFFBEB] border-t border-[#FDE68A] flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs font-medium text-[#92400E]">
                Browser blocked audio playback during live mode.
              </p>
              <button
                type="button"
                onClick={handleTogglePauseLiveConversation}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg cursor-pointer"
              >
                Play Response &amp; Resume
              </button>
            </div>
          )}

          {/* Transcript Review & Correction Panel (Push-to-Talk Fallback) */}
          {pendingTranscript && !liveSnapshot.active && (
            <div className="px-5 py-4 bg-[#F0FDFA] border-t border-[#CCFBF1] space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#115E59]">
                  Review &amp; Edit Transcript Before Sending
                </span>
                <span className="text-[#4B5553] tabular-nums">
                  Detected: {LANGUAGE_LABELS[pendingTranscript.detectedLanguage]} ·{' '}
                  {pendingTranscript.durationSeconds}s
                </span>
              </div>
              <textarea
                rows={2}
                value={pendingTranscript.text}
                onChange={(e) =>
                  setPendingTranscript((prev) =>
                    prev ? { ...prev, text: e.target.value } : null
                  )
                }
                disabled={sending}
                className="w-full px-3 py-2 text-sm bg-white border border-[#CCFBF1] rounded-lg text-[#161B1A] focus:outline-none focus:border-[#0F766E]"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => setPendingTranscript(null)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#4B5553] bg-white border border-[#E6E1D6] hover:text-[#161B1A] rounded-lg cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  Discard &amp; Re-record
                </button>
                <button
                  type="button"
                  disabled={sending || !pendingTranscript.text.trim()}
                  onClick={() => handleSend(pendingTranscript.text, { fromVoice: true })}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-45 rounded-lg cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" aria-hidden="true" />
                  {sending ? 'Sending…' : 'Send Transcript'}
                </button>
              </div>
            </div>
          )}

          {/* Voice / API Error Banner */}
          {combinedError && (
            <div className="px-5 py-2.5 bg-[#FEF2F2] border-t border-[#FECACA] text-xs text-[#B91C1C] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{combinedError}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setVoiceError(null);
                  setErrorMsg(null);
                }}
                className="text-[11px] font-medium underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Primary Voice Control + Text Fallback */}
          <div className="p-4 border-t border-[#E6E1D6] space-y-3">
            {/* Primary Voice Capture Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {liveSnapshot.active ? (
                  <>
                    <button
                      type="button"
                      onClick={handleEndLiveConversation}
                      className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-lg transition-colors cursor-pointer"
                    >
                      <Square className="w-4 h-4" aria-hidden="true" />
                      <span>End Conversation</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleTogglePauseLiveConversation}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-sm font-medium text-[#161B1A] bg-[#FAF8F4] border border-[#E6E1D6] hover:border-[#0F766E] rounded-lg transition-colors cursor-pointer"
                    >
                      {liveSnapshot.status === 'paused' ? (
                        <>
                          <Play className="w-4 h-4 text-[#0F766E]" aria-hidden="true" />
                          <span>Resume</span>
                        </>
                      ) : (
                        <>
                          <Pause className="w-4 h-4" aria-hidden="true" />
                          <span>Pause</span>
                        </>
                      )}
                    </button>
                  </>
                ) : isRecording ? (
                  <button
                    type="button"
                    onClick={stopRecording}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-lg transition-colors cursor-pointer"
                  >
                    <Square className="w-4 h-4" aria-hidden="true" />
                    <span>Stop Recording</span>
                    <span className="font-mono text-xs tabular-nums ml-1">
                      {formatTimer(recordingSeconds)} / {formatTimer(maxSec)}
                    </span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={
                        !voiceConfigured ||
                        sending ||
                        isTranscribing ||
                        isPreparingVoice ||
                        isPlayingGreeting ||
                        isTerminalState
                      }
                      onClick={handleStartLiveConversation}
                      className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-45 rounded-lg transition-colors cursor-pointer"
                    >
                      <Radio className="w-4 h-4" aria-hidden="true" />
                      <span>
                        {voiceConfigured ? 'Start Live Conversation' : 'Voice Unconfigured'}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={
                        !voiceConfigured ||
                        sending ||
                        isTranscribing ||
                        isPreparingVoice ||
                        isPlayingGreeting
                      }
                      onClick={startRecording}
                      className="inline-flex items-center gap-2 px-3.5 py-2.5 text-sm font-medium text-[#161B1A] bg-[#FAF8F4] border border-[#E6E1D6] hover:border-[#0F766E] hover:text-[#0F766E] disabled:opacity-45 rounded-lg transition-colors cursor-pointer"
                    >
                      {isPlayingGreeting ? (
                        <>
                          <Volume2 className="w-4 h-4 animate-pulse" aria-hidden="true" />
                          <span>Playing welcome message...</span>
                        </>
                      ) : isPreparingVoice ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                          <span>Starting microphone...</span>
                        </>
                      ) : isTranscribing ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                          <span>Transcribing with Sarvam…</span>
                        </>
                      ) : (
                        <>
                          <Mic className="w-4 h-4" aria-hidden="true" />
                          <span>Start Voice Input</span>
                        </>
                      )}
                    </button>
                  </>
                )}
              </div>

              <span className="text-xs text-[#727B78] tabular-nums">
                {liveSnapshot.active
                  ? `${LIVE_STATUS_LABELS[liveSnapshot.status]} · ${statusHelperText}`
                  : statusHelperText}
              </span>
            </div>

            {/* Text Input Fallback */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend(inputText);
              }}
              className="flex items-center gap-2.5"
            >
              <input
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                disabled={sending || isRecording || isTranscribing || liveTurnBusy}
                placeholder={
                  session.language === 'hi'
                    ? 'या यहाँ टाइप करें (हिन्दी, मराठी, English, या Hinglish)…'
                    : session.language === 'mr'
                      ? 'किंवा येथे टाइप करा (मराठी, English, हिन्दी, Hinglish)…'
                      : session.language === 'hinglish'
                        ? 'Ya yahan type karein (English, Hindi, Marathi, ya Hinglish)…'
                        : 'Or type your message in English, Hindi, Hinglish, or Marathi…'
                }
                className="flex-1 min-w-0 px-3.5 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg text-[#161B1A] placeholder:text-[#727B78] focus:outline-none focus:border-[#0F766E]"
              />

              <button
                type="submit"
                disabled={sending || isRecording || isTranscribing || liveTurnBusy || !inputText.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-[#161B1A] bg-[#FAF8F4] border border-[#E6E1D6] hover:border-[#0F766E] hover:text-[#0F766E] disabled:opacity-45 rounded-lg transition-colors shrink-0 cursor-pointer"
              >
                <Send className="w-4 h-4" aria-hidden="true" />
                <span>Send Text</span>
              </button>
            </form>
          </div>
        </section>

        {/* Right: Structured Request Workflow & Business Reference */}
        <aside className="lg:col-span-5 space-y-6">
          {/* Launch Mobile Demo + Live Monitor (owner-only, default desk) */}
          {!isCustomerMode && !demoToken && onLaunchMobileMonitor && (
            <div
              className="bg-white border border-[#CCFBF1] rounded-xl p-6"
              data-testid="mobile-demo-launcher-card"
            >
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-lg bg-[#F0FDFA] border border-[#CCFBF1] flex items-center justify-center shrink-0">
                  <MonitorSmartphone className="w-5 h-5 text-[#0F766E]" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-[#161B1A]">
                    Mobile Demo + Live Monitor
                  </h2>
                  <p className="mt-1 text-xs text-[#4B5553]">
                    Launch a temporary demo workspace pre-filled with a copy of this business
                    configuration, then open the read-only Live Monitor with a QR link for a
                    mobile customer session. The permanent configuration is never modified.
                  </p>
                </div>
              </div>

              {mobileDemoError && (
                <p
                  className="mt-3 text-xs text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-md px-3 py-2"
                  data-testid="mobile-demo-launcher-error"
                  role="alert"
                >
                  {mobileDemoError}
                </p>
              )}

              <button
                type="button"
                onClick={handleLaunchMobileDemo}
                disabled={mobileDemoLaunching}
                data-testid="mobile-demo-launch-button"
                className="mt-4 w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-60 disabled:cursor-not-allowed rounded-lg cursor-pointer transition-colors"
              >
                {mobileDemoLaunching ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    <span>Launching demo workspace…</span>
                  </>
                ) : (
                  <>
                    <MonitorSmartphone className="w-4 h-4" aria-hidden="true" />
                    <span>Launch Mobile Demo + Live Monitor</span>
                  </>
                )}
              </button>
            </div>
          )}

          {/* Request Progress / Review & Confirm Card */}
          <div className="bg-white border border-[#E6E1D6] rounded-xl p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-[#161B1A]">
                  {session.state === 'escalated'
                    ? 'Human Assistance Requested'
                    : session.state === 'submitted'
                      ? 'Request Submitted'
                      : activeRequestType
                        ? activeRequestType.confirmationLabel || activeRequestType.name
                        : 'Start a Service Request'}
                </h2>
                <p className="mt-1 text-xs text-[#4B5553]">
                  {session.state === 'escalated'
                    ? business.escalationRules.callbackSlaText
                    : session.state === 'submitted'
                      ? `Reference ${session.linkedRequestId} is now saved in the Owner Request Inbox.`
                      : activeRequestType
                        ? activeRequestType.description
                        : 'Speak or select a configured request workflow below.'}
                </p>
              </div>

              {activeRequestType &&
                (session.state === 'collecting_fields' || session.state === 'awaiting_confirmation') &&
                !editingFields && (
                  <button
                    type="button"
                    onClick={handleOpenEditFields}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#0F766E] hover:underline shrink-0 cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                    Edit
                  </button>
                )}
            </div>

            {/* Idle: Show configured Request Type triggers */}
            {session.state === 'idle' && (
              <div className="mt-5 space-y-2.5">
                {business.requestTypes.map((rt) => (
                  <button
                    key={rt.id}
                    type="button"
                    disabled={sending || isRecording || isTranscribing || liveTurnBusy}
                    onClick={() =>
                      handleSend(`I would like to start ${rt.name}`, { requestTypeId: rt.id })
                    }
                    className="w-full text-left p-4 bg-[#FAF8F4] hover:bg-[#F3EFE7] border border-[#E6E1D6] rounded-lg transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-sm font-medium text-[#161B1A]">{rt.name}</span>
                      <span className="text-xs font-medium text-[#0F766E] whitespace-nowrap shrink-0">
                        Start Request
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#4B5553]">{rt.description}</p>
                    <p className="mt-2 text-[11px] text-[#727B78] tabular-nums">
                      {rt.fields.filter((f) => f.required).length} required ·{' '}
                      {rt.fields.filter((f) => !f.required).length} optional fields
                    </p>
                  </button>
                ))}
              </div>
            )}

            {/* Active / Collecting / Awaiting Confirmation / Submitted Field Breakdown */}
            {activeRequestType && session.state !== 'idle' && session.state !== 'escalated' && (
              <div className="mt-5 border-t border-[#E6E1D6] pt-4">
                {editingFields ? (
                  <div className="space-y-3">
                    {activeRequestType.fields.map((field) => (
                      <div key={field.key}>
                        <label className="block text-xs font-medium text-[#161B1A] mb-1">
                          {field.label}{' '}
                          <span className="font-normal text-[#727B78]">
                            ({field.required ? 'Required' : 'Optional'})
                          </span>
                        </label>
                        {field.type === 'select' && field.options.length > 0 ? (
                          <select
                            value={draftEdits[field.key] || ''}
                            onChange={(e) =>
                              setDraftEdits((prev) => ({ ...prev, [field.key]: e.target.value }))
                            }
                            className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg text-[#161B1A]"
                          >
                            <option value="">Select…</option>
                            {field.options.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type="text"
                            value={draftEdits[field.key] || ''}
                            onChange={(e) =>
                              setDraftEdits((prev) => ({ ...prev, [field.key]: e.target.value }))
                            }
                            placeholder={field.placeholder}
                            className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg text-[#161B1A]"
                          />
                        )}
                      </div>
                    ))}
                    <div className="pt-2 flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingFields(false)}
                        className="px-3 py-1.5 text-xs font-medium text-[#4B5553] border border-[#E6E1D6] rounded-lg cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={sending}
                        onClick={handleSaveFieldEdits}
                        className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg cursor-pointer"
                      >
                        Save Details
                      </button>
                    </div>
                  </div>
                ) : (
                  <dl className="divide-y divide-[#E6E1D6]">
                    {activeRequestType.fields.map((field) => {
                      const val = session.collectedData[field.key];
                      const isPending = session.pendingFieldKey === field.key;
                      const needsAddressDetail = session.pendingAddressDetailKey === field.key;
                      return (
                        <div key={field.key} className="py-2.5 flex items-baseline justify-between gap-4">
                          <dt className="text-xs text-[#4B5553]">
                            {field.label}
                            <span className="ml-1.5 text-[11px] text-[#727B78]">
                              {field.required ? '· Required' : '· Optional'}
                            </span>
                          </dt>
                          <dd
                            className={`text-xs font-medium text-right ${
                              needsAddressDetail
                                ? 'text-[#B45309] tabular-nums'
                                : val
                                  ? 'text-[#161B1A] tabular-nums'
                                  : isPending
                                    ? 'text-[#0F766E]'
                                    : 'text-[#727B78]'
                            }`}
                          >
                            {val
                              ? needsAddressDetail
                                ? `${val} (Needs flat/landmark)`
                                : val
                              : isPending
                                ? 'Awaiting reply'
                                : 'Not provided'}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                )}

                {session.state === 'submitted' && session.linkedRequestId && (
                  <div className="mt-4 pt-4 border-t border-[#E6E1D6] flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-xs text-[#15803D] font-medium">
                      <UserCheck className="w-4 h-4" aria-hidden="true" />
                      <span className="font-mono tabular-nums">{session.linkedRequestId}</span>
                      <span>Saved</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigate('inbox', session.linkedRequestId || undefined)}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg cursor-pointer"
                    >
                      Inspect in Owner Inbox
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Escalated Summary */}
            {session.state === 'escalated' && (
              <div className="mt-4 pt-4 border-t border-[#E6E1D6] space-y-3">
                <div className="p-3.5 bg-[#FEF2F2] border border-[#FECACA] rounded-lg text-xs text-[#991B1B]">
                  Flagged for human callback · Reference{' '}
                  <span className="font-mono font-medium tabular-nums">
                    {session.linkedRequestId}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={handleResetChat}
                    className="text-xs font-medium text-[#4B5553] hover:text-[#161B1A] cursor-pointer"
                  >
                    Start Another Conversation
                  </button>
                  {session.linkedRequestId && (
                    <button
                      type="button"
                      onClick={() => onNavigate('inbox', session.linkedRequestId || undefined)}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg cursor-pointer"
                    >
                      View Escalation in Inbox
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Configured Business Info Reference (Services & Hours) */}
          <div className="bg-white border border-[#E6E1D6] rounded-xl p-6 space-y-5">
            <div>
              <h3 className="text-sm font-semibold text-[#161B1A]">Services &amp; Fees</h3>
              <ul className="mt-3 divide-y divide-[#E6E1D6]">
                {business.services.map((srv) => (
                  <li key={srv.id} className="py-2.5 flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-[#161B1A]">{srv.name}</p>
                      <p className="text-[11px] text-[#727B78] mt-0.5">{srv.description}</p>
                    </div>
                    <div className="text-right shrink-0 tabular-nums">
                      <p className="text-xs font-medium text-[#161B1A]">{srv.price}</p>
                      <p className="text-[11px] text-[#727B78]">{srv.duration}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            <div className="pt-4 border-t border-[#E6E1D6]">
              <h3 className="text-sm font-semibold text-[#161B1A] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[#0F766E]" aria-hidden="true" />
                Operating Hours
              </h3>
              <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                {business.operatingHours.map((oh) => (
                  <div key={oh.day} className="flex items-center justify-between gap-2">
                    <span className="text-[#4B5553]">{oh.day.slice(0, 3)}</span>
                    <span className="font-mono text-[11px] text-[#161B1A] tabular-nums">
                      {oh.closed ? 'Closed' : `${oh.open}–${oh.close}`}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
