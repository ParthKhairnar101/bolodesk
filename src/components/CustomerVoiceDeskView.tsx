import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Clock,
  Edit3,
  Loader2,
  MessageSquare,
  Mic,
  PhoneForwarded,
  RotateCcw,
  Send,
  Square,
  UserCheck,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { api } from '../api/client';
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
import type {
  ActiveScreen,
  BusinessConfig,
  ChatMessage,
  ConversationSession,
  ServiceRequestRecord,
  SupportedLanguage,
  VoiceStatus,
} from '../types';

interface CustomerVoiceDeskViewProps {
  business: BusinessConfig;
  session: ConversationSession | null;
  onSessionChange: (session: ConversationSession) => void;
  onRequestCreated: (request: ServiceRequestRecord) => void;
  onNavigate: (screen: ActiveScreen, focusRequestId?: string) => void;
  onStartNewConversation: (language?: SupportedLanguage) => Promise<void>;
}

const LANGUAGE_LABELS: Record<SupportedLanguage, string> = {
  en: 'English',
  hi: 'हिन्दी',
  hinglish: 'Hinglish',
  mr: 'मराठी',
};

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

export function CustomerVoiceDeskView({
  business,
  session,
  onSessionChange,
  onRequestCreated,
  onNavigate,
  onStartNewConversation,
}: CustomerVoiceDeskViewProps) {
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [editingFields, setEditingFields] = useState(false);
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});

  // Sarvam voice status & capture state
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus | null>(null);
  const [voiceStatusLoaded, setVoiceStatusLoaded] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  // Transcript review before sending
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

  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Map<string, string>>(new Map());
  const playedMessageIdsRef = useRef<Set<string>>(new Set());
  const greetingHandledSessionsRef = useRef<Set<string>>(new Set());
  const greetingWaiterAbortRef = useRef<((mode: 'stopped' | 'cancelled') => void) | null>(null);
  const isStartingVoiceRef = useRef(false);
  const convGenerationRef = useRef(0);
  const prevSessionIdRef = useRef<string | null>(null);
  const isMountedRef = useRef(true);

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
      audioElRef.current.pause();
      audioElRef.current.currentTime = 0;
      audioElRef.current = null;
    }
    setPlayingMsgId(null);
    if (greetingWaiterAbortRef.current) {
      const resolveWaiter = greetingWaiterAbortRef.current;
      greetingWaiterAbortRef.current = null;
      resolveWaiter('stopped');
    }
  }, []);

  const clearAudioCache = useCallback(() => {
    if (greetingWaiterAbortRef.current) {
      const resolveWaiter = greetingWaiterAbortRef.current;
      greetingWaiterAbortRef.current = null;
      resolveWaiter('cancelled');
    }
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.currentTime = 0;
      audioElRef.current = null;
    }
    setPlayingMsgId(null);
    audioCacheRef.current.forEach((url) => URL.revokeObjectURL(url));
    audioCacheRef.current.clear();
  }, []);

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

  const getOrSynthesizeAudioUrl = useCallback(
    async (msg: { id: string; content: string; language: SupportedLanguage }): Promise<string> => {
      const cachedUrl = audioCacheRef.current.get(msg.id);
      if (cachedUrl) {
        return cachedUrl;
      }

      setSynthesizingMsgId(msg.id);
      try {
        const res = await api.synthesizeSpeech(msg.content, msg.language);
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
      const audio = new Audio(audioUrl);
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

  const playGreetingAndWait = useCallback(
    async (greeting: VoiceGreetingMessage, activeGeneration: number): Promise<void> => {
      const audioUrl = await getOrSynthesizeAudioUrl(greeting);
      if (!isMountedRef.current || convGenerationRef.current !== activeGeneration) {
        return;
      }

      stopAudioPlayback();
      const audio = new Audio(audioUrl);
      audioElRef.current = audio;
      setPlayingMsgId(greeting.id);
      setAutoplayBlockedMsgId(null);

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
          audio.onended = null;
          audio.onerror = null;
          if (greetingWaiterAbortRef.current === abortWaiter) {
            greetingWaiterAbortRef.current = null;
          }
          if (audioElRef.current === audio) {
            audioElRef.current = null;
          }
          if (isMountedRef.current) {
            setPlayingMsgId((prev) => (prev === greeting.id ? null : prev));
          }
        };

        const abortWaiter = () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        };

        greetingWaiterAbortRef.current = abortWaiter;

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
          reject(new Error('Unable to play welcome message audio in this browser.'));
        };

        audio
          .play()
          .then(() => {
            if (settled) return;
            playedMessageIdsRef.current.add(greeting.id);
          })
          .catch((err) => {
            if (settled) return;
            settled = true;
            cleanup();
            if (err instanceof DOMException && err.name === 'NotAllowedError') {
              setAutoplayBlockedMsgId(greeting.id);
              reject(new Error('Browser blocked automatic welcome message playback.'));
            } else {
              reject(
                err instanceof Error
                  ? err
                  : new Error('Unable to play welcome message audio.')
              );
            }
          });
      });
    },
    [getOrSynthesizeAudioUrl, stopAudioPlayback]
  );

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
      isPlayingGreeting
    ) {
      return;
    }
    setSending(true);
    setErrorMsg(null);
    setVoiceError(null);
    try {
      const res = await api.sendMessage(session.id, textToSend.trim(), {
        requestTypeId: options?.requestTypeId,
        action: options?.action,
      });
      onSessionChange(res.session);
      if (res.request) {
        onRequestCreated(res.request);
      }
      if (options?.fromVoice) {
        setPendingTranscript(null);
      } else if (!options?.action && !options?.requestTypeId) {
        setInputText('');
      }

      // Speak ONLY the latest assistant response in its actual detected language
      const latestAssistant = [...res.session.messages]
        .reverse()
        .find((m) => m.role === 'assistant');

      if (latestAssistant && voiceStatus?.configured && autoSpeak) {
        speakAssistantMessage(latestAssistant, false).catch(() => {});
      }
    } catch (err) {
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
      isStartingVoiceRef.current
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
        playGreeting: (greeting) => playGreetingAndWait(greeting, activeGeneration),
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
              const hint =
                session.language === 'mr'
                  ? 'mr'
                  : session.language === 'hi'
                    ? 'hi'
                    : business.supportedLanguages.includes('hinglish')
                      ? 'hinglish'
                      : session.language;
              const sttRes = await api.transcribeAudio(wavResult.wavBlob, hint, session.id);
              if (!isMountedRef.current || convGenerationRef.current !== activeGeneration) return;

              setPendingTranscript({
                text: sttRes.transcript,
                detectedLanguage: sttRes.detectedLanguage,
                durationSeconds: sttRes.durationSeconds,
                modeUsed: sttRes.modeUsed,
              });
            } catch (err) {
              if (!isMountedRef.current || convGenerationRef.current !== activeGeneration) return;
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
    if (!session || sending || isRecording || session.language === lang) return;
    setSending(true);
    setErrorMsg(null);
    try {
      const res = await api.switchLanguage(session.id, lang);
      onSessionChange(res.session);
      const latestAssistant = [...res.session.messages]
        .reverse()
        .find((m) => m.role === 'assistant');
      if (latestAssistant && voiceStatus?.configured && autoSpeak) {
        speakAssistantMessage(latestAssistant, false).catch(() => {});
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to switch language.');
    } finally {
      setSending(false);
    }
  };

  const handleEscalate = async () => {
    if (!session || sending || isRecording) return;
    setSending(true);
    setErrorMsg(null);
    try {
      const res = await api.escalateConversation(
        session.id,
        'Customer clicked Request Human Assistance'
      );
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
      setErrorMsg(err instanceof Error ? err.message : 'Unable to request human assistance.');
    } finally {
      setSending(false);
    }
  };

  const handleResetChat = async () => {
    convGenerationRef.current += 1;
    isStartingVoiceRef.current = false;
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
    await onStartNewConversation(session?.language);
  };

  const handleOpenEditFields = () => {
    if (!session) return;
    setDraftEdits({ ...session.collectedData });
    setEditingFields(true);
  };

  const handleSaveFieldEdits = async () => {
    if (!session || sending) return;
    setSending(true);
    setErrorMsg(null);
    try {
      const res = await api.updateCollectedFields(session.id, draftEdits);
      onSessionChange(res.session);
      setEditingFields(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update fields.');
    } finally {
      setSending(false);
    }
  };

  if (!session) {
    return (
      <div className="max-w-[1360px] mx-auto px-4 sm:px-8 py-12">
        <div className="bg-white border border-[#E6E1D6] rounded-xl p-8 text-center">
          <p className="text-sm text-[#4B5553]">Initializing Customer Voice Desk…</p>
        </div>
      </div>
    );
  }

  const maxSec = voiceStatus?.maxRecordingSeconds || MAX_RECORDING_SECONDS;
  const voiceConfigured = Boolean(voiceStatus?.configured);

  return (
    <div className="max-w-[1360px] mx-auto px-4 sm:px-8 py-6 sm:py-8">
      {/* Context Bar */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-[#E6E1D6]">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-[#161B1A]">
            {business.name}
          </h1>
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
        </div>

        {/* Language Switcher + Escalate Action */}
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div
            role="group"
            aria-label="Conversation language"
            className="inline-flex items-center p-1 bg-[#F3EFE7] border border-[#E6E1D6] rounded-lg"
          >
            {business.supportedLanguages.map((lang) => {
              const active = session.language === lang;
              return (
                <button
                  key={lang}
                  type="button"
                  disabled={sending || isRecording}
                  onClick={() => handleLanguageSwitch(lang)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white text-[#0F766E] shadow-xs'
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
              disabled={sending || isRecording}
              onClick={handleEscalate}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#161B1A] bg-white border border-[#E6E1D6] hover:border-[#0F766E] hover:text-[#0F766E] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <PhoneForwarded className="w-3.5 h-3.5" aria-hidden="true" />
              Request Human Assistance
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

          {/* Quick-Start Sample Prompts */}
          <div className="px-5 py-3 bg-[#FAF8F4] border-b border-[#E6E1D6] flex flex-wrap items-center gap-2">
            <span className="text-xs text-[#727B78] mr-1">Try:</span>
            {dynamicQuickPrompts.map((p) => (
              <button
                key={p.label}
                type="button"
                disabled={sending || isRecording || isTranscribing}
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
                  disabled={sending || isRecording}
                  onClick={() => handleSend('Cancel', { action: 'cancel' })}
                  className="px-3 py-1.5 text-xs font-medium text-[#4B5553] bg-white border border-[#E6E1D6] hover:text-[#161B1A] rounded-lg cursor-pointer"
                >
                  Cancel Draft
                </button>
                <button
                  type="button"
                  disabled={sending || isRecording}
                  onClick={() => handleSend('Confirm', { action: 'confirm' })}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  Confirm & Submit
                </button>
              </div>
            </div>
          )}

          {/* Transcript Review & Correction Panel */}
          {pendingTranscript && (
            <div className="px-5 py-4 bg-[#F0FDFA] border-t border-[#CCFBF1] space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#115E59]">
                  Review & Edit Transcript Before Sending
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
                  Discard & Re-record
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
          {(voiceError || errorMsg) && (
            <div className="px-5 py-2.5 bg-[#FEF2F2] border-t border-[#FECACA] text-xs text-[#B91C1C] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{voiceError || errorMsg}</span>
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
              {isRecording ? (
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
                <button
                  type="button"
                  disabled={!voiceConfigured || sending || isTranscribing || isPreparingVoice || isPlayingGreeting}
                  onClick={startRecording}
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-45 rounded-lg transition-colors cursor-pointer"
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
                      <span>
                        {voiceConfigured ? 'Start Voice Input' : 'Voice Unconfigured'}
                      </span>
                    </>
                  )}
                </button>
              )}

              <span className="text-xs text-[#727B78] tabular-nums">
                {isPlayingGreeting
                  ? 'Playing welcome message… recording starts automatically once finished'
                  : isPreparingVoice
                    ? 'Requesting microphone permission…'
                    : isRecording
                      ? 'Listening… speak in English, Hindi, Hinglish, or Marathi (25s max)'
                      : isTranscribing
                        ? 'Converting to 16 kHz mono WAV & transcribing…'
                        : voiceConfigured
                          ? `Turn-based push-to-talk · ${maxSec}s max · Transcript reviewed before send`
                          : 'Text input active below'}
              </span>
            </div>

            {/* Text Input Fallback */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSend(inputText);
              }}
              className="flex items-center gap-2.5"
            >
              <input
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                disabled={sending || isRecording || isTranscribing}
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
                disabled={sending || isRecording || isTranscribing || !inputText.trim()}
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
                    disabled={sending || isRecording || isTranscribing}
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
              <h3 className="text-sm font-semibold text-[#161B1A]">Services & Fees</h3>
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
