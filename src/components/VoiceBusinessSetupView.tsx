import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Loader2,
  Mic,
  Monitor,
  Plus,
  QrCode,
  Send,
  Smartphone,
  Square,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { validateBusinessConfig } from '../../shared/businessValidation';
import {
  base64AudioToBlob,
  convertBlobToMono16kWav,
  formatMicrophoneError,
  inspectBrowserVoiceCapabilities,
  MAX_RECORDING_SECONDS,
  pickSupportedRecordingMimeType,
} from '../services/voiceAdapter';
import type {
  BusinessConfig,
  DemoWorkspace,
  FieldType,
  RequestFieldConfig,
  RequestTypeConfig,
  SupportedLanguage,
  VoiceSetupMessage,
  VoiceStatus,
} from '../types';

interface VoiceBusinessSetupViewProps {
  onLaunchWebDemo: (workspace: DemoWorkspace, customerKey: string) => Promise<void>;
  onOpenLiveMonitor: (workspace: DemoWorkspace, customerKey: string) => void;
  onCancelToDefault: () => void;
}

const LANGUAGE_LABELS: Record<SupportedLanguage, string> = {
  en: 'English',
  hi: 'हिन्दी',
  hinglish: 'Hinglish',
  mr: 'मराठी',
};

const FIELD_TYPES: Array<{ value: FieldType; label: string }> = [
  { value: 'text', label: 'Text' },
  { value: 'phone', label: 'Mobile Number' },
  { value: 'address', label: 'Address' },
  { value: 'date', label: 'Date' },
  { value: 'time', label: 'Time' },
  { value: 'select', label: 'Select' },
];

function uniqueId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function slugifyKey(label: string): string {
  return (
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'field'
  );
}

function defaultPromptsForField(label: string, type: FieldType): Pick<
  RequestFieldConfig,
  'promptEn' | 'promptHi' | 'promptHinglish' | 'promptMr'
> {
  if (type === 'phone') {
    return {
      promptEn: 'Please share your mobile number.',
      promptHi: 'कृपया अपना मोबाइल नंबर बताएं।',
      promptHinglish: 'Apna mobile number share kar dijiye.',
      promptMr: 'कृपया तुमचा मोबाईल नंबर सांगा.',
    };
  }
  const clean = label.trim() || 'this detail';
  return {
    promptEn: `Please share your ${clean.toLowerCase()}.`,
    promptHi: `कृपया ${clean} बताएं।`,
    promptHinglish: `Please ${clean.toLowerCase()} bata dijiye.`,
    promptMr: `कृपया ${clean} सांगा.`,
  };
}

export function VoiceBusinessSetupView({
  onLaunchWebDemo,
  onOpenLiveMonitor,
  onCancelToDefault,
}: VoiceBusinessSetupViewProps) {
  const [workspace, setWorkspace] = useState<DemoWorkspace | null>(null);
  const [customerKey, setCustomerKey] = useState<string>('');
  const [draft, setDraft] = useState<BusinessConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [launchingWeb, setLaunchingWeb] = useState(false);
  const [launchingMonitor, setLaunchingMonitor] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastFailedTurn, setLastFailedTurn] = useState<{
    text: string;
    fromPending: boolean;
  } | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [suggestionBusyId, setSuggestionBusyId] = useState<string | null>(null);
  const [editingSuggestionId, setEditingSuggestionId] = useState<string | null>(null);
  const [suggestionEditValues, setSuggestionEditValues] = useState<{
    question?: string;
    answer?: string;
    label?: string;
    required?: boolean;
  }>({});

  // Voice recording & TTS state
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [pendingTranscript, setPendingTranscript] = useState<string | null>(null);
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [playingMsgId, setPlayingMsgId] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Map<string, string>>(new Map());
  const isMountedRef = useRef(true);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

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
  }, []);

  const stopStreamTracks = useCallback(() => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
  }, []);

  const initSetupWorkspace = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [wsRes, voiceRes] = await Promise.all([
        api.createDemoWorkspace('en'),
        api.getVoiceStatus().catch(() => null),
      ]);
      if (!isMountedRef.current) return;
      setWorkspace(wsRes.workspace);
      setCustomerKey(wsRes.customerKey);
      setDraft(wsRes.workspace.draftBusiness);
      if (voiceRes) setVoiceStatus(voiceRes);
    } catch (err) {
      if (!isMountedRef.current) return;
      setLoadError(err instanceof Error ? err.message : 'Unable to start guided business setup.');
    } finally {
      if (isMountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    void initSetupWorkspace();
    return () => {
      isMountedRef.current = false;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore unmount stop errors
        }
      }
      stopStreamTracks();
      stopAudioPlayback();
      audioCacheRef.current.forEach((url) => URL.revokeObjectURL(url));
      audioCacheRef.current.clear();
    };
  }, [initSetupWorkspace, stopAudioPlayback, stopStreamTracks]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [workspace?.setupMessages.length]);

  const speakSetupMessage = useCallback(
    async (msg: VoiceSetupMessage, forcePlay = false) => {
      if (!voiceStatus?.configured) return;
      if (!forcePlay && !autoSpeak) return;

      if (playingMsgId === msg.id) {
        stopAudioPlayback();
        return;
      }

      try {
        let url = audioCacheRef.current.get(msg.id);
        if (!url) {
          const res = await api.synthesizeSpeech(msg.content, msg.language);
          const blob = base64AudioToBlob(res.audioBase64, res.mimeType);
          url = URL.createObjectURL(blob);
          audioCacheRef.current.set(msg.id, url);
        }
        if (!isMountedRef.current) return;
        stopAudioPlayback();
        const audio = new Audio(url);
        audioElRef.current = audio;
        setPlayingMsgId(msg.id);
        audio.onended = () => {
          if (isMountedRef.current) setPlayingMsgId(null);
        };
        audio.onerror = () => {
          if (isMountedRef.current) setPlayingMsgId(null);
        };
        await audio.play();
      } catch {
        if (isMountedRef.current) setPlayingMsgId(null);
      }
    },
    [autoSpeak, playingMsgId, stopAudioPlayback, voiceStatus?.configured]
  );

  const handleLanguageChange = async (lang: SupportedLanguage) => {
    if (!workspace || sending || workspace.setupLanguage === lang) return;
    setSending(true);
    setErrorMsg(null);
    try {
      const res = await api.switchDemoSetupLanguage(workspace.token, lang);
      setWorkspace(res.workspace);
      setDraft(res.workspace.draftBusiness);
      const last = res.workspace.setupMessages[res.workspace.setupMessages.length - 1];
      if (last && last.role === 'assistant' && voiceStatus?.configured && autoSpeak) {
        void speakSetupMessage(last, false);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to switch setup language.');
    } finally {
      setSending(false);
    }
  };

  const handleSendSetupTurn = async (textToSend: string, clearPending = false) => {
    const trimmed = textToSend.trim();
    if (!workspace || !trimmed || sending || isRecording || isTranscribing) return;
    setSending(true);
    setErrorMsg(null);
    setLastFailedTurn(null);
    setStatusNotice(null);
    try {
      const res = await api.sendDemoSetupTurn(workspace.token, trimmed);
      setWorkspace(res.workspace);
      setDraft(res.workspace.draftBusiness);
      if (clearPending) {
        setPendingTranscript(null);
      } else {
        setInputText('');
      }
      const last = res.workspace.setupMessages[res.workspace.setupMessages.length - 1];
      if (last && last.role === 'assistant' && voiceStatus?.configured && autoSpeak) {
        void speakSetupMessage(last, false);
      }
    } catch (err) {
      setLastFailedTurn({ text: trimmed, fromPending: clearPending });
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to process business setup message.'
      );
    } finally {
      setSending(false);
    }
  };

  const stopRecording = useCallback(() => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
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
    if (!workspace || isRecording || isTranscribing || sending) return;
    if (!voiceStatus?.configured) {
      setErrorMsg('Voice recording requires SARVAM_API_KEY on the server. Use text input below.');
      return;
    }

    const caps = inspectBrowserVoiceCapabilities();
    if (!caps.hasMediaDevices || !caps.hasMediaRecorder) {
      setErrorMsg(caps.notice);
      return;
    }

    setErrorMsg(null);
    stopAudioPlayback();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      mediaStreamRef.current = stream;
      audioChunksRef.current = [];
      const mimeType = pickSupportedRecordingMimeType();
      const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = rec;

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      rec.onstop = async () => {
        stopStreamTracks();
        if (!isMountedRef.current) return;
        setIsRecording(false);
        setRecordingSeconds(0);

        const blob = new Blob(audioChunksRef.current, { type: rec.mimeType || 'audio/webm' });
        audioChunksRef.current = [];
        if (blob.size === 0) {
          setErrorMsg('No audio was captured. Please try speaking again.');
          return;
        }

        setIsTranscribing(true);
        try {
          const wav = await convertBlobToMono16kWav(blob);
          const stt = await api.transcribeAudio(
            wav.wavBlob,
            workspace.setupLanguage,
            undefined,
            workspace.token
          );
          if (!isMountedRef.current) return;
          setPendingTranscript(stt.transcript);
        } catch (err) {
          if (!isMountedRef.current) return;
          setErrorMsg(err instanceof Error ? err.message : 'Unable to transcribe audio.');
        } finally {
          if (isMountedRef.current) setIsTranscribing(false);
        }
      };

      rec.start(250);
      setRecordingSeconds(0);
      setIsRecording(true);
      recordTimerRef.current = window.setInterval(() => {
        setRecordingSeconds((prev) => {
          const next = prev + 1;
          if (next >= (voiceStatus?.maxRecordingSeconds || MAX_RECORDING_SECONDS)) {
            stopRecording();
          }
          return next;
        });
      }, 1000);
    } catch (err) {
      stopStreamTracks();
      setErrorMsg(formatMicrophoneError(err));
    }
  };

  const validation = useMemo(() => {
    if (!draft) return { ok: false as const, error: 'Loading draft…' };
    return validateBusinessConfig(draft);
  }, [draft]);

  const handleSaveDraft = async () => {
    if (!workspace || !draft || savingDraft) return;
    setSavingDraft(true);
    setErrorMsg(null);
    setStatusNotice(null);
    try {
      const res = await api.saveDemoDraft(workspace.token, draft);
      setWorkspace(res.workspace);
      setDraft(res.workspace.draftBusiness);
      setStatusNotice(
        res.validation.ok
          ? 'Draft saved. Ready to confirm & launch your demo.'
          : `Draft saved (still needed before launch: ${res.validation.error})`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save draft.');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleConfirmSetup = async () => {
    if (!workspace || !draft || confirming) return;
    setConfirming(true);
    setErrorMsg(null);
    setStatusNotice(null);
    try {
      const res = await api.confirmDemoSetup(workspace.token, draft);
      setWorkspace(res.workspace);
      setDraft(res.workspace.draftBusiness);
      setStatusNotice('Business setup confirmed! Choose Web Demo or Mobile Demo + Live Monitor below.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Please fix validation errors first.');
    } finally {
      setConfirming(false);
    }
  };

  const ensureLatestConfirmedWorkspace = async (): Promise<DemoWorkspace | null> => {
    if (!workspace || !draft) return null;
    const isDirty =
      workspace.status !== 'confirmed' ||
      !workspace.confirmedBusiness ||
      JSON.stringify(draft) !== JSON.stringify(workspace.confirmedBusiness);

    if (!isDirty) {
      return workspace;
    }
    const res = await api.confirmDemoSetup(workspace.token, draft);
    setWorkspace(res.workspace);
    setDraft(res.workspace.draftBusiness);
    return res.workspace;
  };

  const handleLaunchWeb = async () => {
    if (!workspace || launchingWeb || launchingMonitor) return;
    setLaunchingWeb(true);
    setErrorMsg(null);
    try {
      const confirmedWs = await ensureLatestConfirmedWorkspace();
      if (!confirmedWs) return;
      await onLaunchWebDemo(confirmedWs, customerKey);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start web demo.');
      setLaunchingWeb(false);
    }
  };

  const handleLaunchLiveMonitor = async () => {
    if (!workspace || launchingWeb || launchingMonitor) return;
    setLaunchingMonitor(true);
    setErrorMsg(null);
    try {
      const confirmedWs = await ensureLatestConfirmedWorkspace();
      if (!confirmedWs) return;
      const monRes = await api.openDemoLiveMonitor(confirmedWs.token);
      onOpenLiveMonitor(monRes.workspace, customerKey);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to open live monitor.');
      setLaunchingMonitor(false);
    }
  };

  const handleAcceptSuggestion = async (
    kind: 'faq' | 'field',
    id: string,
    overrides?: { question?: string; answer?: string; label?: string; required?: boolean }
  ) => {
    if (!workspace || suggestionBusyId) return;
    setSuggestionBusyId(id);
    setErrorMsg(null);
    try {
      const res = await api.acceptDemoSuggestion(workspace.token, {
        kind,
        id,
        ...overrides,
      });
      setWorkspace(res.workspace);
      setDraft(res.workspace.draftBusiness);
      setEditingSuggestionId(null);
      setStatusNotice(
        kind === 'faq'
          ? 'Suggested FAQ added to your draft.'
          : 'Suggested customer field added to your workflow.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to apply suggestion.');
    } finally {
      setSuggestionBusyId(null);
    }
  };

  const handleDismissSuggestion = async (kind: 'faq' | 'field', id: string) => {
    if (!workspace || suggestionBusyId) return;
    setSuggestionBusyId(id);
    setErrorMsg(null);
    try {
      const res = await api.dismissDemoSuggestion(workspace.token, kind, id);
      setWorkspace(res.workspace);
      if (editingSuggestionId === id) {
        setEditingSuggestionId(null);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to dismiss suggestion.');
    } finally {
      setSuggestionBusyId(null);
    }
  };

  const toggleLanguage = (lang: SupportedLanguage) => {
    if (!draft) return;
    const exists = draft.supportedLanguages.includes(lang);
    const next = exists
      ? draft.supportedLanguages.filter((l) => l !== lang)
      : [...draft.supportedLanguages, lang];
    setDraft({ ...draft, supportedLanguages: next });
  };

  const addService = () => {
    if (!draft) return;
    setDraft({
      ...draft,
      services: [
        ...draft.services,
        {
          id: uniqueId('srv'),
          name: '',
          description: '',
          duration: '',
          price: '',
          keywords: [],
        },
      ],
    });
  };

  const addDefaultHours = () => {
    if (!draft) return;
    setDraft({
      ...draft,
      operatingHours: [
        'Monday',
        'Tuesday',
        'Wednesday',
        'Thursday',
        'Friday',
        'Saturday',
        'Sunday',
      ].map((day) => ({
        day,
        open: '09:00',
        close: '20:00',
        closed: day === 'Sunday',
      })),
    });
  };

  const addFaq = () => {
    if (!draft) return;
    setDraft({
      ...draft,
      faqs: [
        ...draft.faqs,
        {
          id: uniqueId('faq'),
          question: '',
          answer: '',
          keywords: [],
        },
      ],
    });
  };

  const addCustomerWorkflow = () => {
    if (!draft) return;
    const serviceOpts = draft.services.map((s) => s.name.trim()).filter(Boolean);
    const fields: RequestFieldConfig[] = [
      {
        key: 'customer_name',
        label: 'Full Name',
        type: 'text',
        required: true,
        placeholder: 'Customer full name',
        options: [],
        ...defaultPromptsForField('full name', 'text'),
      },
      {
        key: 'mobile_number',
        label: 'Mobile Number',
        type: 'phone',
        required: true,
        placeholder: 'Enter mobile number',
        options: [],
        ...defaultPromptsForField('mobile number', 'phone'),
      },
    ];
    if (serviceOpts.length > 0) {
      fields.push({
        key: 'service_name',
        label: 'Service Needed',
        type: 'select',
        required: true,
        placeholder: 'Select a service',
        options: serviceOpts,
        promptEn: `Which service would you like? (${serviceOpts.join(', ')})`,
        promptHi: `आप कौन-सी सेवा चाहते हैं? (${serviceOpts.join(', ')})`,
        promptHinglish: `Kaunsi service chahiye? (${serviceOpts.join(', ')})`,
        promptMr: `तुम्हाला कोणती सेवा हवी आहे? (${serviceOpts.join(', ')})`,
      });
    }
    const newRt: RequestTypeConfig = {
      id: uniqueId('req'),
      name: 'Service Booking',
      description: 'Collect customer details for booking or inquiry',
      keywords: ['book', 'booking', 'request', 'appointment'],
      confirmationLabel: 'Service Request',
      fields,
    };
    setDraft({
      ...draft,
      requestTypes: [...draft.requestTypes, newRt],
    });
  };

  if (loading) {
    return (
      <div className="max-w-[1360px] mx-auto px-4 sm:px-8 py-12">
        <div className="bg-white border border-[#E6E1D6] rounded-xl p-8 text-center max-w-md mx-auto">
          <p className="text-sm text-[#4B5553]">Preparing temporary voice setup workspace…</p>
        </div>
      </div>
    );
  }

  if (loadError || !workspace || !draft) {
    return (
      <div className="max-w-[1360px] mx-auto px-4 sm:px-8 py-12">
        <div className="bg-white border border-[#E6E1D6] rounded-xl p-8 max-w-md mx-auto text-center space-y-4">
          <h1 className="text-lg font-semibold text-[#161B1A]">Setup Unavailable</h1>
          <p className="text-sm text-[#4B5553]">{loadError || 'Unable to load voice setup.'}</p>
          <button
            type="button"
            onClick={initSetupWorkspace}
            className="px-4 py-2 text-sm font-medium text-white bg-[#0F766E] rounded-lg cursor-pointer"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const voiceConfigured = Boolean(voiceStatus?.configured);
  const isConfirmed = workspace.status === 'confirmed';

  return (
    <div className="max-w-[1360px] mx-auto px-4 sm:px-8 py-6 sm:py-8 space-y-6">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 border-b border-[#E6E1D6]">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-[#161B1A]">
              Set Up My Business by Voice
            </h1>
            <span className="px-2 py-0.5 text-[11px] font-medium text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] rounded-md">
              Temporary Sandbox
            </span>
          </div>
          <p className="mt-1 text-sm text-[#4B5553]">
            Speak or type your business details in English, Hindi, Hinglish, or Marathi. Your default
            Arogya Care sample stays completely untouched.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div
            role="group"
            aria-label="Setup conversation language"
            className="inline-flex items-center p-1 bg-[#F3EFE7] border border-[#E6E1D6] rounded-lg"
          >
            {(['en', 'hi', 'hinglish', 'mr'] as SupportedLanguage[]).map((lang) => (
              <button
                key={lang}
                type="button"
                disabled={sending || isRecording || isTranscribing}
                onClick={() => handleLanguageChange(lang)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  workspace.setupLanguage === lang
                    ? 'bg-white text-[#0F766E] shadow-xs'
                    : 'text-[#4B5553] hover:text-[#161B1A]'
                }`}
              >
                {LANGUAGE_LABELS[lang]}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onCancelToDefault}
            className="px-3.5 py-2 text-xs font-medium text-[#4B5553] bg-white border border-[#E6E1D6] hover:text-[#161B1A] rounded-lg cursor-pointer"
          >
            Back to Desk
          </button>
        </div>
      </div>

      {/* Confirmed Launch Banner */}
      {isConfirmed && (
        <div className="p-5 bg-[#F0FDFA] border border-[#CCFBF1] rounded-xl space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-[#115E59] flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                {draft.name} is Ready to Test!
              </p>
              <p className="text-xs text-[#4B5553] mt-1">
                Choose how you want to experience your custom front-desk demo. Both modes keep all
                conversations and requests completely isolated in this temporary workspace.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <button
              type="button"
              disabled={launchingWeb || launchingMonitor}
              onClick={handleLaunchLiveMonitor}
              className="text-left p-4 bg-white border border-[#CCFBF1] hover:border-[#0F766E] rounded-xl space-y-2 transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-sm font-semibold text-[#161B1A]">
                  <Smartphone className="w-4 h-4 text-[#0F766E]" aria-hidden="true" />
                  {launchingMonitor
                    ? 'Preparing Live Monitor…'
                    : 'Mobile Customer + Desktop Live Monitor'}
                </span>
                <QrCode className="w-4 h-4 text-[#0F766E]" aria-hidden="true" />
              </div>
              <p className="text-xs text-[#4B5553]">
                Generates a QR code for a smartphone customer session while desktop switches to a
                read-only live transcript &amp; request monitor (Mode A).
              </p>
            </button>

            <button
              type="button"
              disabled={launchingWeb || launchingMonitor}
              onClick={handleLaunchWeb}
              className="text-left p-4 bg-white border border-[#CCFBF1] hover:border-[#0F766E] rounded-xl space-y-2 transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-sm font-semibold text-[#161B1A]">
                  <Monitor className="w-4 h-4 text-[#0F766E]" aria-hidden="true" />
                  {launchingWeb ? 'Launching Web Demo…' : 'Open Web-Only Demo on Desktop'}
                </span>
              </div>
              <p className="text-xs text-[#4B5553]">
                Test the full voice &amp; text customer desk immediately right here on this browser
                without pairing a mobile device (Mode B).
              </p>
            </button>
          </div>
        </div>
      )}

      {/* Main Split: Voice Dictation Left + Editable Business Draft Right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Guided Setup Conversation */}
        <section className="lg:col-span-5 bg-white border border-[#E6E1D6] rounded-xl flex flex-col min-h-[540px] max-h-[780px]">
          <div className="px-5 py-3.5 border-b border-[#E6E1D6] flex items-center justify-between gap-3">
            <span className="text-xs font-semibold text-[#161B1A]">
              Guided Setup Interview ({LANGUAGE_LABELS[workspace.setupLanguage]})
            </span>
            {voiceConfigured && (
              <button
                type="button"
                onClick={() => {
                  if (autoSpeak) stopAudioPlayback();
                  setAutoSpeak((v) => !v);
                }}
                className="inline-flex items-center gap-1.5 text-xs text-[#4B5553] hover:text-[#0F766E] cursor-pointer"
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
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3.5">
            {workspace.setupMessages.map((msg) => {
              const isOwner = msg.role === 'owner';
              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isOwner ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[88%] rounded-xl px-3.5 py-2.5 text-xs sm:text-sm leading-relaxed whitespace-pre-line ${
                      isOwner
                        ? 'bg-[#F0FDFA] border border-[#CCFBF1] text-[#161B1A]'
                        : 'bg-[#FAF8F4] border border-[#E6E1D6] text-[#161B1A]'
                    }`}
                  >
                    {msg.content}
                  </div>
                  <div className="mt-1 px-1 flex items-center gap-2 text-[11px] text-[#727B78]">
                    <span>{isOwner ? 'You' : 'Setup Assistant'}</span>
                    {!isOwner && voiceConfigured && (
                      <>
                        <span aria-hidden="true">·</span>
                        <button
                          type="button"
                          onClick={() => speakSetupMessage(msg, true)}
                          className="text-[#0F766E] hover:underline cursor-pointer"
                        >
                          {playingMsgId === msg.id ? 'Stop' : 'Listen'}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
            <div ref={chatEndRef} />
          </div>

          {pendingTranscript !== null && (
            <div className="px-4 py-3 bg-[#F0FDFA] border-t border-[#CCFBF1] space-y-2">
              <p className="text-xs font-semibold text-[#115E59]">Review &amp; Apply Transcript</p>
              <textarea
                rows={2}
                value={pendingTranscript}
                onChange={(e) => setPendingTranscript(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-[#CCFBF1] rounded-lg"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPendingTranscript(null)}
                  className="px-3 py-1.5 text-xs text-[#4B5553] bg-white border border-[#E6E1D6] rounded-lg cursor-pointer"
                >
                  Discard
                </button>
                <button
                  type="button"
                  disabled={sending || !pendingTranscript.trim()}
                  onClick={() => handleSendSetupTurn(pendingTranscript, true)}
                  className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F766E] rounded-lg cursor-pointer"
                >
                  Apply to Business Draft
                </button>
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="px-4 py-2.5 bg-[#FEF2F2] border-t border-[#FECACA] text-xs text-[#B91C1C] flex flex-wrap items-center gap-2">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="flex-1">{errorMsg}</span>
              {lastFailedTurn && (
                <button
                  type="button"
                  disabled={sending}
                  onClick={() =>
                    void handleSendSetupTurn(lastFailedTurn.text, lastFailedTurn.fromPending)
                  }
                  className="px-2.5 py-1 text-[11px] font-semibold text-[#B91C1C] bg-white border border-[#FECACA] hover:bg-[#FEE2E2] rounded-md cursor-pointer"
                >
                  Retry Last Message
                </button>
              )}
            </div>
          )}

          <div className="p-4 border-t border-[#E6E1D6] space-y-2.5">
            <div className="flex items-center gap-2">
              {isRecording ? (
                <button
                  type="button"
                  onClick={stopRecording}
                  className="w-full py-2.5 px-4 text-xs font-semibold text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Stop Recording ({recordingSeconds}s)</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!voiceConfigured || sending || isTranscribing}
                  onClick={startRecording}
                  className="w-full py-2.5 px-4 text-xs font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-45 rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isTranscribing ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      <span>Transcribing…</span>
                    </>
                  ) : (
                    <>
                      <Mic className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {voiceConfigured
                          ? 'Speak Business Details'
                          : 'Voice Input Unconfigured (Type Below)'}
                      </span>
                    </>
                  )}
                </button>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSendSetupTurn(inputText);
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                disabled={sending || isRecording || isTranscribing}
                placeholder="e.g., My business is Glow Studio in Koregaon Park, Haircut Rs 500..."
                className="flex-1 min-w-0 px-3 py-2 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg focus:outline-none focus:border-[#0F766E]"
              />
              <button
                type="submit"
                disabled={sending || isRecording || isTranscribing || !inputText.trim()}
                className="px-3.5 py-2 text-xs font-medium text-[#161B1A] bg-[#FAF8F4] border border-[#E6E1D6] hover:border-[#0F766E] disabled:opacity-45 rounded-lg inline-flex items-center gap-1 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Send</span>
              </button>
            </form>
          </div>
        </section>

        {/* Right: Structured Review, Edit & Confirmation Panel */}
        <section className="lg:col-span-7 bg-white border border-[#E6E1D6] rounded-xl p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#E6E1D6]">
            <div>
              <h2 className="text-base font-semibold text-[#161B1A]">
                Review &amp; Edit Business Draft
              </h2>
              <p className="text-xs text-[#4B5553]">
                Nothing is invented — edit any extracted detail directly, then confirm to launch.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={savingDraft || confirming}
                onClick={handleSaveDraft}
                className="px-3.5 py-2 text-xs font-medium text-[#161B1A] bg-white border border-[#E6E1D6] hover:border-[#0F766E] rounded-lg cursor-pointer"
              >
                {savingDraft ? 'Saving…' : 'Save Draft'}
              </button>
              <button
                type="button"
                disabled={confirming || !validation.ok}
                onClick={handleConfirmSetup}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-45 rounded-lg cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                {confirming ? 'Confirming…' : 'Confirm & Choose Launch'}
              </button>
            </div>
          </div>

          {!validation.ok && (
            <div className="p-3 bg-[#FFFBEB] border border-[#FDE68A] rounded-lg text-xs text-[#92400E]">
              Required before launch: {validation.error}
            </div>
          )}

          {statusNotice && (
            <div className="p-3 bg-[#F0FDFA] border border-[#CCFBF1] rounded-lg text-xs text-[#115E59]">
              {statusNotice}
            </div>
          )}

          {/* Assistant Suggestions Requiring Explicit Owner Approval */}
          {workspace.pendingSuggestions &&
            (workspace.pendingSuggestions.faqs.length > 0 ||
              workspace.pendingSuggestions.fields.length > 0) && (
              <div className="p-4 bg-[#FAF8F4] border border-[#E6E1D6] rounded-xl space-y-3">
                <div>
                  <h3 className="text-xs font-semibold text-[#161B1A]">
                    Assistant Suggestions (Approve to Add)
                  </h3>
                  <p className="text-[11px] text-[#4B5553]">
                    Nothing is added automatically without your review. Accept, edit, or dismiss
                    suggested FAQs and customer fields below.
                  </p>
                </div>

                {workspace.pendingSuggestions.faqs.map((sf) => {
                  const isEditing = editingSuggestionId === sf.id;
                  return (
                    <div
                      key={sf.id}
                      className="p-3 bg-white border border-[#E6E1D6] rounded-lg space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[#0F766E]">Suggested FAQ</span>
                        <div className="flex items-center gap-1.5">
                          {!isEditing && (
                            <button
                              type="button"
                              disabled={suggestionBusyId === sf.id}
                              onClick={() => {
                                setEditingSuggestionId(sf.id);
                                setSuggestionEditValues({ question: sf.question, answer: sf.answer });
                              }}
                              className="px-2 py-1 text-[11px] font-medium text-[#4B5553] border border-[#E6E1D6] rounded cursor-pointer"
                            >
                              Edit
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={suggestionBusyId === sf.id}
                            onClick={() =>
                              handleAcceptSuggestion(
                                'faq',
                                sf.id,
                                isEditing
                                  ? {
                                      question: suggestionEditValues.question,
                                      answer: suggestionEditValues.answer,
                                    }
                                  : undefined
                              )
                            }
                            className="px-2.5 py-1 text-[11px] font-medium text-white bg-[#0F766E] rounded cursor-pointer"
                          >
                            {isEditing ? 'Save & Add' : 'Accept'}
                          </button>
                          <button
                            type="button"
                            disabled={suggestionBusyId === sf.id}
                            onClick={() => handleDismissSuggestion('faq', sf.id)}
                            className="px-2 py-1 text-[11px] font-medium text-[#727B78] hover:text-[#B91C1C] cursor-pointer"
                          >
                            Dismiss
                          </button>
                        </div>
                      </div>
                      {isEditing ? (
                        <div className="space-y-1.5">
                          <input
                            type="text"
                            value={suggestionEditValues.question ?? sf.question}
                            onChange={(e) =>
                              setSuggestionEditValues((v) => ({ ...v, question: e.target.value }))
                            }
                            className="w-full px-2.5 py-1.5 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded"
                          />
                          <textarea
                            rows={2}
                            value={suggestionEditValues.answer ?? sf.answer}
                            onChange={(e) =>
                              setSuggestionEditValues((v) => ({ ...v, answer: e.target.value }))
                            }
                            className="w-full px-2.5 py-1.5 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded"
                          />
                        </div>
                      ) : (
                        <>
                          <p className="font-medium text-[#161B1A]">{sf.question}</p>
                          <p className="text-[#4B5553]">{sf.answer}</p>
                        </>
                      )}
                    </div>
                  );
                })}

                {workspace.pendingSuggestions.fields.map((sField) => {
                  const isEditing = editingSuggestionId === sField.id;
                  return (
                    <div
                      key={sField.id}
                      className="p-3 bg-white border border-[#E6E1D6] rounded-lg space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[#0F766E]">
                          Suggested Field · {sField.workflowName}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {!isEditing && (
                            <button
                              type="button"
                              disabled={suggestionBusyId === sField.id}
                              onClick={() => {
                                setEditingSuggestionId(sField.id);
                                setSuggestionEditValues({
                                  label: sField.label,
                                  required: sField.required,
                                });
                              }}
                              className="px-2 py-1 text-[11px] font-medium text-[#4B5553] border border-[#E6E1D6] rounded cursor-pointer"
                            >
                              Edit
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={suggestionBusyId === sField.id}
                            onClick={() =>
                              handleAcceptSuggestion(
                                'field',
                                sField.id,
                                isEditing
                                  ? {
                                      label: suggestionEditValues.label,
                                      required: suggestionEditValues.required,
                                    }
                                  : undefined
                              )
                            }
                            className="px-2.5 py-1 text-[11px] font-medium text-white bg-[#0F766E] rounded cursor-pointer"
                          >
                            {isEditing ? 'Save & Add' : 'Accept'}
                          </button>
                          <button
                            type="button"
                            disabled={suggestionBusyId === sField.id}
                            onClick={() => handleDismissSuggestion('field', sField.id)}
                            className="px-2 py-1 text-[11px] font-medium text-[#727B78] hover:text-[#B91C1C] cursor-pointer"
                          >
                            Dismiss
                          </button>
                        </div>
                      </div>
                      {isEditing ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={suggestionEditValues.label ?? sField.label}
                            onChange={(e) =>
                              setSuggestionEditValues((v) => ({ ...v, label: e.target.value }))
                            }
                            className="flex-1 px-2.5 py-1.5 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded"
                          />
                          <label className="flex items-center gap-1.5 text-xs text-[#4B5553]">
                            <input
                              type="checkbox"
                              checked={suggestionEditValues.required ?? sField.required}
                              onChange={(e) =>
                                setSuggestionEditValues((v) => ({
                                  ...v,
                                  required: e.target.checked,
                                }))
                              }
                            />
                            Required
                          </label>
                        </div>
                      ) : (
                        <p className="text-[#161B1A]">
                          <span className="font-medium">{sField.label}</span> ({sField.type},{' '}
                          {sField.required ? 'Required' : 'Optional'})
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

          {/* Core Profile */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#161B1A] mb-1">
                Business Name *
              </label>
              <input
                type="text"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="e.g., Glow Hair Studio"
                className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#161B1A] mb-1">Category</label>
              <input
                type="text"
                value={draft.category}
                onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                placeholder="e.g., Salon & Wellness"
                className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-[#161B1A] mb-1">
                Description *
              </label>
              <textarea
                rows={2}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                placeholder="Briefly describe what your business does..."
                className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#161B1A] mb-1">Address</label>
              <input
                type="text"
                value={draft.address}
                onChange={(e) => setDraft({ ...draft, address: e.target.value })}
                placeholder="Location or street address"
                className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#161B1A] mb-1">Phone</label>
              <input
                type="text"
                value={draft.phone}
                onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                placeholder="Contact phone number"
                className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
              />
            </div>

            <div className="sm:col-span-2">
              <span className="block text-xs font-medium text-[#161B1A] mb-1.5">
                Customer Demo Languages *
              </span>
              <div className="flex flex-wrap gap-2">
                {(['en', 'hi', 'hinglish', 'mr'] as SupportedLanguage[]).map((lang) => {
                  const checked = draft.supportedLanguages.includes(lang);
                  return (
                    <button
                      key={lang}
                      type="button"
                      onClick={() => toggleLanguage(lang)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border cursor-pointer ${
                        checked
                          ? 'bg-[#F0FDFA] border-[#0F766E] text-[#0F766E]'
                          : 'bg-[#FAF8F4] border-[#E6E1D6] text-[#4B5553]'
                      }`}
                    >
                      {LANGUAGE_LABELS[lang]}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Services */}
          <div className="pt-4 border-t border-[#E6E1D6] space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#161B1A]">
                Services &amp; Pricing ({draft.services.length})
              </h3>
              <button
                type="button"
                onClick={addService}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] rounded-md cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                Add Service
              </button>
            </div>
            {draft.services.length === 0 ? (
              <p className="text-xs text-[#727B78]">
                No services added yet. Tell the assistant your services and fees, or click Add
                Service.
              </p>
            ) : (
              <div className="space-y-2.5">
                {draft.services.map((srv, idx) => (
                  <div
                    key={srv.id}
                    className="p-3 bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg grid grid-cols-1 sm:grid-cols-12 gap-2 items-center"
                  >
                    <input
                      type="text"
                      value={srv.name}
                      onChange={(e) => {
                        const next = [...draft.services];
                        next[idx] = { ...srv, name: e.target.value };
                        setDraft({ ...draft, services: next });
                      }}
                      placeholder="Service name"
                      className="sm:col-span-5 px-2.5 py-1.5 text-xs bg-white border border-[#E6E1D6] rounded-md"
                    />
                    <input
                      type="text"
                      value={srv.price}
                      onChange={(e) => {
                        const next = [...draft.services];
                        next[idx] = { ...srv, price: e.target.value };
                        setDraft({ ...draft, services: next });
                      }}
                      placeholder="Price (e.g. Rs. 500)"
                      className="sm:col-span-3 px-2.5 py-1.5 text-xs bg-white border border-[#E6E1D6] rounded-md"
                    />
                    <input
                      type="text"
                      value={srv.duration}
                      onChange={(e) => {
                        const next = [...draft.services];
                        next[idx] = { ...srv, duration: e.target.value };
                        setDraft({ ...draft, services: next });
                      }}
                      placeholder="Duration"
                      className="sm:col-span-3 px-2.5 py-1.5 text-xs bg-white border border-[#E6E1D6] rounded-md"
                    />
                    <button
                      type="button"
                      aria-label="Remove service"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          services: draft.services.filter((s) => s.id !== srv.id),
                        })
                      }
                      className="sm:col-span-1 justify-self-end text-[#727B78] hover:text-[#B91C1C] cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Operating Hours */}
          <div className="pt-4 border-t border-[#E6E1D6] space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#161B1A]">
                Operating Hours ({draft.operatingHours.length})
              </h3>
              {draft.operatingHours.length === 0 && (
                <button
                  type="button"
                  onClick={addDefaultHours}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] rounded-md cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  Add Schedule Template
                </button>
              )}
            </div>
            {draft.operatingHours.length === 0 ? (
              <p className="text-xs text-[#727B78]">
                No hours specified yet. Mention timings in voice/text setup or add a schedule above.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {draft.operatingHours.map((oh, idx) => (
                  <div
                    key={oh.day}
                    className="p-2.5 bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="font-medium text-[#161B1A] w-20 shrink-0">{oh.day}</span>
                    {oh.closed ? (
                      <span className="text-[#727B78]">Closed</span>
                    ) : (
                      <div className="flex items-center gap-1">
                        <input
                          type="text"
                          value={oh.open}
                          onChange={(e) => {
                            const next = [...draft.operatingHours];
                            next[idx] = { ...oh, open: e.target.value };
                            setDraft({ ...draft, operatingHours: next });
                          }}
                          className="w-14 px-1.5 py-1 bg-white border border-[#E6E1D6] rounded font-mono text-[11px]"
                        />
                        <span>–</span>
                        <input
                          type="text"
                          value={oh.close}
                          onChange={(e) => {
                            const next = [...draft.operatingHours];
                            next[idx] = { ...oh, close: e.target.value };
                            setDraft({ ...draft, operatingHours: next });
                          }}
                          className="w-14 px-1.5 py-1 bg-white border border-[#E6E1D6] rounded font-mono text-[11px]"
                        />
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        const next = [...draft.operatingHours];
                        next[idx] = { ...oh, closed: !oh.closed };
                        setDraft({ ...draft, operatingHours: next });
                      }}
                      className="text-[11px] text-[#0F766E] hover:underline cursor-pointer"
                    >
                      {oh.closed ? 'Open' : 'Close'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Customer Request Workflows */}
          <div className="pt-4 border-t border-[#E6E1D6] space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#161B1A]">
                Customer Request Workflows * ({draft.requestTypes.length})
              </h3>
              <button
                type="button"
                onClick={addCustomerWorkflow}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] rounded-md cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                Add Workflow
              </button>
            </div>

            {draft.requestTypes.length === 0 ? (
              <p className="text-xs text-[#727B78]">
                No request workflow yet. Describe what customer details to collect (e.g., name,
                mobile number, service, date), or click Add Workflow.
              </p>
            ) : (
              <div className="space-y-3">
                {draft.requestTypes.map((rt, rtIdx) => (
                  <div
                    key={rt.id}
                    className="p-3.5 bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg space-y-3"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={rt.name}
                        onChange={(e) => {
                          const next = [...draft.requestTypes];
                          next[rtIdx] = {
                            ...rt,
                            name: e.target.value,
                            confirmationLabel: e.target.value,
                          };
                          setDraft({ ...draft, requestTypes: next });
                        }}
                        placeholder="Workflow name (e.g., Appointment Booking)"
                        className="flex-1 px-2.5 py-1.5 text-xs font-medium bg-white border border-[#E6E1D6] rounded-md"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const label = 'Custom Detail';
                          const newField: RequestFieldConfig = {
                            key: slugifyKey(uniqueId('field')),
                            label,
                            type: 'text',
                            required: true,
                            placeholder: label,
                            options: [],
                            ...defaultPromptsForField(label, 'text'),
                          };
                          const next = [...draft.requestTypes];
                          next[rtIdx] = { ...rt, fields: [...rt.fields, newField] };
                          setDraft({ ...draft, requestTypes: next });
                        }}
                        className="px-2.5 py-1.5 text-xs font-medium text-[#0F766E] bg-white border border-[#CCFBF1] rounded-md cursor-pointer"
                      >
                        + Field
                      </button>
                      <button
                        type="button"
                        aria-label="Remove workflow"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            requestTypes: draft.requestTypes.filter((r) => r.id !== rt.id),
                          })
                        }
                        className="text-[#727B78] hover:text-[#B91C1C] cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>

                    <div className="space-y-2">
                      {rt.fields.map((f, fIdx) => (
                        <div
                          key={f.key}
                          className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-white p-2 border border-[#E6E1D6] rounded-md"
                        >
                          <input
                            type="text"
                            value={f.label}
                            onChange={(e) => {
                              const nextRts = [...draft.requestTypes];
                              const nextFields = [...rt.fields];
                              const label = e.target.value;
                              nextFields[fIdx] = {
                                ...f,
                                label,
                                ...defaultPromptsForField(label, f.type),
                              };
                              nextRts[rtIdx] = { ...rt, fields: nextFields };
                              setDraft({ ...draft, requestTypes: nextRts });
                            }}
                            placeholder="Field label"
                            className="sm:col-span-5 px-2 py-1 text-xs border border-[#E6E1D6] rounded"
                          />
                          <select
                            value={f.type}
                            onChange={(e) => {
                              const nextType = e.target.value as FieldType;
                              const nextRts = [...draft.requestTypes];
                              const nextFields = [...rt.fields];
                              nextFields[fIdx] = {
                                ...f,
                                type: nextType,
                                options:
                                  nextType === 'select' && f.options.length === 0
                                    ? ['Option 1', 'Option 2']
                                    : f.options,
                                ...defaultPromptsForField(f.label, nextType),
                              };
                              nextRts[rtIdx] = { ...rt, fields: nextFields };
                              setDraft({ ...draft, requestTypes: nextRts });
                            }}
                            className="sm:col-span-3 px-2 py-1 text-xs border border-[#E6E1D6] rounded"
                          >
                            {FIELD_TYPES.map((ft) => (
                              <option key={ft.value} value={ft.value}>
                                {ft.label}
                              </option>
                            ))}
                          </select>
                          <label className="sm:col-span-3 flex items-center gap-1.5 text-xs text-[#4B5553]">
                            <input
                              type="checkbox"
                              checked={f.required}
                              onChange={(e) => {
                                const nextRts = [...draft.requestTypes];
                                const nextFields = [...rt.fields];
                                nextFields[fIdx] = { ...f, required: e.target.checked };
                                nextRts[rtIdx] = { ...rt, fields: nextFields };
                                setDraft({ ...draft, requestTypes: nextRts });
                              }}
                            />
                            Required
                          </label>
                          <button
                            type="button"
                            aria-label="Remove field"
                            onClick={() => {
                              const nextRts = [...draft.requestTypes];
                              nextRts[rtIdx] = {
                                ...rt,
                                fields: rt.fields.filter((x) => x.key !== f.key),
                              };
                              setDraft({ ...draft, requestTypes: nextRts });
                            }}
                            className="sm:col-span-1 justify-self-end text-[#727B78] hover:text-[#B91C1C] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* FAQs */}
          <div className="pt-4 border-t border-[#E6E1D6] space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#161B1A]">FAQs ({draft.faqs.length})</h3>
              <button
                type="button"
                onClick={addFaq}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] rounded-md cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                Add FAQ
              </button>
            </div>
            {draft.faqs.map((faq, idx) => (
              <div
                key={faq.id}
                className="p-3 bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg space-y-2"
              >
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={faq.question}
                    onChange={(e) => {
                      const next = [...draft.faqs];
                      next[idx] = { ...faq, question: e.target.value };
                      setDraft({ ...draft, faqs: next });
                    }}
                    placeholder="Customer question"
                    className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-[#E6E1D6] rounded-md"
                  />
                  <button
                    type="button"
                    aria-label="Remove FAQ"
                    onClick={() =>
                      setDraft({ ...draft, faqs: draft.faqs.filter((f) => f.id !== faq.id) })
                    }
                    className="text-[#727B78] hover:text-[#B91C1C] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={faq.answer}
                  onChange={(e) => {
                    const next = [...draft.faqs];
                    next[idx] = { ...faq, answer: e.target.value };
                    setDraft({ ...draft, faqs: next });
                  }}
                  placeholder="Answer"
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#E6E1D6] rounded-md"
                />
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
