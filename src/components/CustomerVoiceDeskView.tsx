import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Clock,
  Edit3,
  MessageSquare,
  Mic,
  PhoneForwarded,
  Send,
  UserCheck,
} from 'lucide-react';
import { api } from '../api/client';
import { inspectBrowserVoiceCapabilities, type VoiceCaptureCapabilities } from '../services/voiceAdapter';
import type {
  ActiveScreen,
  BusinessConfig,
  ConversationSession,
  ServiceRequestRecord,
  SupportedLanguage,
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
};

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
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
  const [showVoiceNotice, setShowVoiceNotice] = useState(false);
  const [voiceCaps, setVoiceCaps] = useState<VoiceCaptureCapabilities | null>(null);
  const [editingFields, setEditingFields] = useState(false);
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session?.messages.length]);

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
    return prompts.slice(0, 4);
  }, [business]);

  const handleSend = async (
    textToSend: string,
    options?: { requestTypeId?: string; action?: 'confirm' | 'cancel' }
  ) => {
    if (!session || !textToSend.trim() || sending) return;
    setSending(true);
    setErrorMsg(null);
    try {
      const res = await api.sendMessage(session.id, textToSend.trim(), options);
      onSessionChange(res.session);
      if (res.request) {
        onRequestCreated(res.request);
      }
      if (!options?.action && !options?.requestTypeId) {
        setInputText('');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to send message.');
    } finally {
      setSending(false);
    }
  };

  const handleLanguageSwitch = async (lang: SupportedLanguage) => {
    if (!session || sending || session.language === lang) return;
    setSending(true);
    setErrorMsg(null);
    try {
      const res = await api.switchLanguage(session.id, lang);
      onSessionChange(res.session);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to switch language.');
    } finally {
      setSending(false);
    }
  };

  const handleEscalate = async () => {
    if (!session || sending) return;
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
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to request human assistance.');
    } finally {
      setSending(false);
    }
  };

  const handleVoiceButtonClick = () => {
    const caps = inspectBrowserVoiceCapabilities();
    setVoiceCaps(caps);
    setShowVoiceNotice((prev) => !prev);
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
                  disabled={sending}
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
              disabled={sending}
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
          aria-label="Customer conversation"
          className="lg:col-span-7 bg-white border border-[#E6E1D6] rounded-xl flex flex-col min-h-[580px] max-h-[760px]"
        >
          {/* Thread Subheader */}
          <div className="px-5 py-3.5 border-b border-[#E6E1D6] flex items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-xs text-[#4B5553]">
              <MessageSquare className="w-4 h-4 text-[#0F766E]" aria-hidden="true" />
              <span className="font-medium text-[#161B1A]">Text Conversation Desk</span>
              <span aria-hidden="true">·</span>
              <span>Active language: {LANGUAGE_LABELS[session.language]}</span>
            </div>
            <button
              type="button"
              onClick={() => onStartNewConversation(session.language)}
              className="text-xs font-medium text-[#0F766E] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Reset Chat
            </button>
          </div>

          {/* Quick-Start Sample Prompts */}
          <div className="px-5 py-3 bg-[#FAF8F4] border-b border-[#E6E1D6] flex flex-wrap items-center gap-2">
            <span className="text-xs text-[#727B78] mr-1">Try:</span>
            {dynamicQuickPrompts.map((p) => (
              <button
                key={p.label}
                type="button"
                disabled={sending}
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
                  <div className="mt-1 px-1 text-[11px] text-[#727B78] flex items-center gap-1.5 tabular-nums">
                    <span>
                      {isCustomer ? 'Customer' : isOwner ? 'Business Owner' : 'Front Desk'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{LANGUAGE_LABELS[msg.language]}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatTime(msg.timestamp)}</span>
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
                  disabled={sending}
                  onClick={() => handleSend('Cancel', { action: 'cancel' })}
                  className="px-3 py-1.5 text-xs font-medium text-[#4B5553] bg-white border border-[#E6E1D6] hover:text-[#161B1A] rounded-lg cursor-pointer"
                >
                  Cancel Draft
                </button>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => handleSend('Confirm', { action: 'confirm' })}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  Confirm & Submit
                </button>
              </div>
            </div>
          )}

          {/* Stage 2 Voice Readiness Notice (Honest, zero fake recording) */}
          {showVoiceNotice && voiceCaps && (
            <div className="px-5 py-3 bg-[#F3EFE7] border-t border-[#E6E1D6] flex items-start justify-between gap-3">
              <div className="text-xs text-[#4B5553] space-y-0.5">
                <p className="font-medium text-[#161B1A]">
                  Voice Capture Readiness (Stage 2 Integration Point)
                </p>
                <p>{voiceCaps.notice}</p>
              </div>
              <button
                type="button"
                onClick={() => setShowVoiceNotice(false)}
                className="text-xs font-medium text-[#0F766E] hover:underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {errorMsg && (
            <div className="px-5 py-2.5 bg-[#FEF2F2] border-t border-[#FECACA] text-xs text-[#B91C1C] flex items-center gap-2">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Composer */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSend(inputText);
            }}
            className="p-4 border-t border-[#E6E1D6] flex items-center gap-2.5"
          >
            <button
              type="button"
              onClick={handleVoiceButtonClick}
              title="Voice input architecture ready for Stage 2 speech recognition"
              aria-label="Inspect voice capture readiness"
              className={`inline-flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium rounded-lg border transition-colors shrink-0 cursor-pointer ${
                showVoiceNotice
                  ? 'bg-[#F3EFE7] border-[#0F766E] text-[#0F766E]'
                  : 'bg-[#FAF8F4] border-[#E6E1D6] text-[#4B5553] hover:text-[#161B1A]'
              }`}
            >
              <Mic className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline">Voice (Stage 2)</span>
            </button>

            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              disabled={sending}
              placeholder={
                session.language === 'hi'
                  ? 'अपना प्रश्न या अनुरोध यहाँ लिखें…'
                  : session.language === 'hinglish'
                    ? 'Apna sawal ya appointment request yahan likhein…'
                    : 'Type a question, request, or reply in English, Hindi, or Hinglish…'
              }
              className="flex-1 min-w-0 px-3.5 py-2.5 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg text-[#161B1A] placeholder:text-[#727B78] focus:outline-none focus:border-[#0F766E]"
            />

            <button
              type="submit"
              disabled={sending || !inputText.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-45 rounded-lg transition-colors shrink-0 cursor-pointer"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
              <span>Send</span>
            </button>
          </form>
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
                        : 'Select a configured request workflow below or ask a question in the chat.'}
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
                    disabled={sending}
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
                              val
                                ? 'text-[#161B1A] tabular-nums'
                                : isPending
                                  ? 'text-[#0F766E]'
                                  : 'text-[#727B78]'
                            }`}
                          >
                            {val || (isPending ? 'Awaiting reply' : 'Not provided')}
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
                    onClick={() => onStartNewConversation(session.language)}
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
