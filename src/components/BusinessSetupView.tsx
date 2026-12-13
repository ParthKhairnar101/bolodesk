import { useEffect, useState } from 'react';
import {
  Check,
  Mic,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react';
import { api } from '../api/client';
import { validateBusinessConfig } from '../../shared/businessValidation';
import type {
  BusinessConfig,
  FieldType,
  RequestFieldConfig,
  RequestTypeConfig,
  SupportedLanguage,
} from '../types';

interface BusinessSetupViewProps {
  business: BusinessConfig;
  onBusinessSaved: (updated: BusinessConfig) => void;
  onOpenVoiceSetup?: () => void;
}

type SetupSection =
  | 'profile'
  | 'services_hours'
  | 'faqs'
  | 'workflows'
  | 'escalation';

const LANGUAGE_OPTIONS: Array<{ id: SupportedLanguage; label: string; note: string }> = [
  { id: 'en', label: 'English', note: 'Standard English responses & prompts' },
  { id: 'hi', label: 'हिन्दी (Hindi)', note: 'Devanagari Hindi responses & prompts' },
  { id: 'hinglish', label: 'Hinglish', note: 'Natural Roman Hindi-English conversational mix' },
  { id: 'mr', label: 'मराठी (Marathi)', note: 'Devanagari Marathi responses & prompts' },
];

const FIELD_TYPES: Array<{ value: FieldType; label: string }> = [
  { value: 'text', label: 'Text' },
  { value: 'phone', label: 'Mobile Number' },
  { value: 'address', label: 'Address (Locality + Flat/Landmark)' },
  { value: 'date', label: 'Date' },
  { value: 'time', label: 'Time' },
  { value: 'select', label: 'Select Options' },
];

function slugifyKey(label: string): string {
  return (
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'custom_field'
  );
}

function uniqueId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function makeUniqueFieldKey(baseSlug: string, fields: RequestFieldConfig[], currentIdx: number): string {
  const taken = new Set(
    fields
      .filter((_, i) => i !== currentIdx)
      .map((f) => f.key.trim())
      .filter(Boolean)
  );
  if (!taken.has(baseSlug)) return baseSlug;
  let suffix = 2;
  while (taken.has(`${baseSlug}_${suffix}`)) {
    suffix += 1;
  }
  return `${baseSlug}_${suffix}`;
}

export function BusinessSetupView({
  business,
  onBusinessSaved,
  onOpenVoiceSetup,
}: BusinessSetupViewProps) {
  const [draft, setDraft] = useState<BusinessConfig>(business);
  const [section, setSection] = useState<SetupSection>('profile');
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setDraft(business);
  }, [business]);

  const handleSave = async () => {
    setSaveMessage(null);
    setErrorMessage(null);

    const validation = validateBusinessConfig(draft);
    if (!validation.ok) {
      setErrorMessage(validation.error);
      return;
    }

    setSaving(true);
    try {
      const res = await api.saveBusiness({ ...validation.data, id: draft.id });
      onBusinessSaved(res.business);
      setSaveMessage('Configuration saved to SQLite. Customer Voice Desk updated.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save configuration.');
    } finally {
      setSaving(false);
    }
  };

  const handleResetSample = async () => {
    setSaving(true);
    setSaveMessage(null);
    setErrorMessage(null);
    try {
      const res = await api.resetSampleBusiness();
      onBusinessSaved(res.business);
      setSaveMessage('Restored default sample business configuration.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to reset sample.');
    } finally {
      setSaving(false);
    }
  };

  const toggleLanguage = (lang: SupportedLanguage) => {
    setDraft((prev) => {
      const exists = prev.supportedLanguages.includes(lang);
      const next = exists
        ? prev.supportedLanguages.filter((l) => l !== lang)
        : [...prev.supportedLanguages, lang];
      return { ...prev, supportedLanguages: next };
    });
  };

  const addService = () => {
    setDraft((prev) => ({
      ...prev,
      services: [
        ...prev.services,
        {
          id: uniqueId('srv'),
          name: 'New Service',
          description: 'Describe what is included in this service.',
          duration: '30 mins',
          price: 'Rs. 500',
          keywords: ['service'],
        },
      ],
    }));
  };

  const addFaq = () => {
    setDraft((prev) => ({
      ...prev,
      faqs: [
        ...prev.faqs,
        {
          id: uniqueId('faq'),
          question: 'New frequently asked question?',
          answer: 'Clear, helpful answer for customers.',
          answerHi: '',
          answerHinglish: '',
          answerMr: '',
          keywords: ['info'],
        },
      ],
    }));
  };

  const addRequestType = () => {
    const newReq: RequestTypeConfig = {
      id: uniqueId('req'),
      name: 'New Request Type',
      description: 'Describe when customers should use this workflow.',
      keywords: ['request', 'inquiry'],
      confirmationLabel: 'Service Request Summary',
      fields: [
        {
          key: 'customer_name',
          label: 'Full Name',
          type: 'text',
          required: true,
          placeholder: 'Customer full name',
          options: [],
          promptEn: 'May I have your full name?',
          promptHi: 'कृपया अपना पूरा नाम बताएं।',
          promptHinglish: 'Apna poora naam bata dijiye please.',
          promptMr: 'कृपया तुमचे पूर्ण नाव सांगा.',
        },
        {
          key: 'mobile_number',
          label: 'Mobile Number',
          type: 'phone',
          required: true,
          placeholder: 'Enter mobile number',
          options: [],
          promptEn: 'Please share your mobile number.',
          promptHi: 'कृपया अपना मोबाइल नंबर बताएं।',
          promptHinglish: 'Apna mobile number share kar dijiye.',
          promptMr: 'कृपया तुमचा मोबाईल नंबर सांगा.',
        },
      ],
    };
    setDraft((prev) => ({ ...prev, requestTypes: [...prev.requestTypes, newReq] }));
  };

  const addFieldToRequestType = (reqId: string, required: boolean) => {
    setDraft((prev) => ({
      ...prev,
      requestTypes: prev.requestTypes.map((rt) => {
        if (rt.id !== reqId) return rt;
        const key = makeUniqueFieldKey(uniqueId('field'), rt.fields, -1);
        const newField: RequestFieldConfig = {
          key,
          label: required ? 'Required Detail' : 'Optional Note',
          type: 'text',
          required,
          placeholder: '',
          options: [],
          promptEn: 'Please provide this detail.',
          promptHi: 'कृपया यह जानकारी दें।',
          promptHinglish: 'Please yeh detail bata dijiye.',
          promptMr: 'कृपया ही माहिती सांगा.',
        };
        return { ...rt, fields: [...rt.fields, newField] };
      }),
    }));
  };

  const sections: Array<{ id: SetupSection; label: string }> = [
    { id: 'profile', label: 'Profile & Languages' },
    { id: 'services_hours', label: 'Services & Hours' },
    { id: 'faqs', label: 'FAQs' },
    { id: 'workflows', label: 'Request Types & Fields' },
    { id: 'escalation', label: 'Escalation Rules' },
  ];

  return (
    <div className="max-w-[1360px] mx-auto px-4 sm:px-8 py-6 sm:py-8">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-[#E6E1D6]">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#161B1A]">
            Business Setup
          </h1>
          <p className="mt-1 text-sm text-[#4B5553]">
            Configure your front desk profile, languages, services, FAQs, request workflows, and escalation rules.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {onOpenVoiceSetup && (
            <button
              type="button"
              onClick={onOpenVoiceSetup}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] hover:border-[#0F766E] rounded-lg transition-colors cursor-pointer"
            >
              <Mic className="w-3.5 h-3.5" aria-hidden="true" />
              Set Up My Business by Voice
            </button>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={handleResetSample}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#4B5553] bg-white border border-[#E6E1D6] hover:text-[#161B1A] rounded-lg transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            Reset Sample Data
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
          >
            <Save className="w-4 h-4" aria-hidden="true" />
            {saving ? 'Saving…' : 'Save Configuration'}
          </button>
        </div>
      </div>

      {saveMessage && (
        <div className="mt-4 px-4 py-3 bg-[#F0FDFA] border border-[#CCFBF1] rounded-lg text-xs font-medium text-[#115E59] flex items-center gap-2">
          <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{saveMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div className="mt-4 px-4 py-3 bg-[#FEF2F2] border border-[#FECACA] rounded-lg text-xs font-medium text-[#B91C1C]">
          {errorMessage}
        </div>
      )}

      {/* Layout: Section Nav + Editor Canvas */}
      <div className="mt-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <aside className="lg:col-span-3 bg-white border border-[#E6E1D6] rounded-xl p-2">
          <nav aria-label="Business setup sections" className="space-y-1">
            {sections.map((item) => {
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`w-full text-left px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#F0FDFA] text-[#0F766E]'
                      : 'text-[#4B5553] hover:bg-[#FAF8F4] hover:text-[#161B1A]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>
        </aside>

        <div className="lg:col-span-9 bg-white border border-[#E6E1D6] rounded-xl p-6 sm:p-8">
          {/* 1. Profile & Languages */}
          {section === 'profile' && (
            <div className="space-y-8">
              <div>
                <h2 className="text-lg font-semibold text-[#161B1A]">Business Profile</h2>
                <p className="mt-1 text-xs text-[#4B5553]">
                  Core identity details used by the Customer Voice Desk when greeting and answering visitors.
                </p>

                <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-5">
                  <div>
                    <label className="block text-xs font-medium text-[#161B1A] mb-1.5">
                      Business Name
                    </label>
                    <input
                      type="text"
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      className="w-full px-3.5 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#161B1A] mb-1.5">
                      Category
                    </label>
                    <input
                      type="text"
                      value={draft.category}
                      onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                      className="w-full px-3.5 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-[#161B1A] mb-1.5">
                      Description
                    </label>
                    <textarea
                      rows={3}
                      value={draft.description}
                      onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                      className="w-full px-3.5 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#161B1A] mb-1.5">
                      Address / Locality
                    </label>
                    <input
                      type="text"
                      value={draft.address}
                      onChange={(e) => setDraft({ ...draft, address: e.target.value })}
                      className="w-full px-3.5 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#161B1A] mb-1.5">
                      Front Desk Phone
                    </label>
                    <input
                      type="text"
                      value={draft.phone}
                      onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                      className="w-full px-3.5 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg font-mono"
                    />
                  </div>
                </div>
              </div>

              <div className="pt-6 border-t border-[#E6E1D6]">
                <h2 className="text-lg font-semibold text-[#161B1A]">Supported Languages</h2>
                <p className="mt-1 text-xs text-[#4B5553]">
                  Select which languages customers can converse in and switch between mid-session.
                </p>

                <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
                  {LANGUAGE_OPTIONS.map((opt) => {
                    const enabled = draft.supportedLanguages.includes(opt.id);
                    return (
                      <label
                        key={opt.id}
                        className={`flex items-start gap-3 p-4 rounded-lg border cursor-pointer transition-colors ${
                          enabled
                            ? 'bg-[#F0FDFA] border-[#0F766E]'
                            : 'bg-[#FAF8F4] border-[#E6E1D6]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={enabled}
                          onChange={() => toggleLanguage(opt.id)}
                          className="mt-0.5 accent-[#0F766E]"
                        />
                        <div>
                          <span className="block text-sm font-medium text-[#161B1A]">
                            {opt.label}
                          </span>
                          <span className="block mt-0.5 text-xs text-[#4B5553]">
                            {opt.note}
                          </span>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* 2. Services & Operating Hours */}
          {section === 'services_hours' && (
            <div className="space-y-8">
              <div>
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <h2 className="text-lg font-semibold text-[#161B1A]">Services</h2>
                    <p className="mt-1 text-xs text-[#4B5553]">
                      Services referenced when customers inquire about offerings, duration, or pricing.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={addService}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] rounded-lg cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    Add Service
                  </button>
                </div>

                <div className="mt-5 divide-y divide-[#E6E1D6]">
                  {draft.services.map((srv, idx) => (
                    <div key={srv.id} className="py-4 first:pt-0 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-start">
                        <div className="sm:col-span-5">
                          <label className="block text-[11px] text-[#727B78] mb-1">Service Name</label>
                          <input
                            type="text"
                            value={srv.name}
                            onChange={(e) => {
                              const next = [...draft.services];
                              next[idx] = { ...srv, name: e.target.value };
                              setDraft({ ...draft, services: next });
                            }}
                            className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                          />
                        </div>
                        <div className="sm:col-span-3">
                          <label className="block text-[11px] text-[#727B78] mb-1">Price / Fee</label>
                          <input
                            type="text"
                            value={srv.price}
                            onChange={(e) => {
                              const next = [...draft.services];
                              next[idx] = { ...srv, price: e.target.value };
                              setDraft({ ...draft, services: next });
                            }}
                            className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                          />
                        </div>
                        <div className="sm:col-span-3">
                          <label className="block text-[11px] text-[#727B78] mb-1">Duration</label>
                          <input
                            type="text"
                            value={srv.duration}
                            onChange={(e) => {
                              const next = [...draft.services];
                              next[idx] = { ...srv, duration: e.target.value };
                              setDraft({ ...draft, services: next });
                            }}
                            className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                          />
                        </div>
                        <div className="sm:col-span-1 pt-5 flex justify-end">
                          <button
                            type="button"
                            aria-label={`Remove ${srv.name}`}
                            onClick={() =>
                              setDraft({
                                ...draft,
                                services: draft.services.filter((s) => s.id !== srv.id),
                              })
                            }
                            className="p-2 text-[#727B78] hover:text-[#B91C1C] cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <input
                          type="text"
                          value={srv.description}
                          placeholder="Service description"
                          onChange={(e) => {
                            const next = [...draft.services];
                            next[idx] = { ...srv, description: e.target.value };
                            setDraft({ ...draft, services: next });
                          }}
                          className="w-full px-3 py-2 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                        />
                        <input
                          type="text"
                          value={srv.keywords.join(', ')}
                          placeholder="Keywords (comma-separated)"
                          onChange={(e) => {
                            const next = [...draft.services];
                            next[idx] = {
                              ...srv,
                              keywords: e.target.value
                                .split(',')
                                .map((k) => k.trim())
                                .filter(Boolean),
                            };
                            setDraft({ ...draft, services: next });
                          }}
                          className="w-full px-3 py-2 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-6 border-t border-[#E6E1D6]">
                <h2 className="text-lg font-semibold text-[#161B1A]">Operating Hours</h2>
                <p className="mt-1 text-xs text-[#4B5553]">
                  Weekly schedule shared automatically when customers ask about timings.
                </p>

                <div className="mt-4 divide-y divide-[#E6E1D6]">
                  {draft.operatingHours.map((oh, idx) => (
                    <div
                      key={oh.day}
                      className="py-3 flex flex-wrap items-center justify-between gap-4"
                    >
                      <span className="w-28 text-sm font-medium text-[#161B1A]">{oh.day}</span>
                      <div className="flex items-center gap-3">
                        <input
                          type="time"
                          disabled={oh.closed}
                          value={oh.open}
                          onChange={(e) => {
                            const next = [...draft.operatingHours];
                            next[idx] = { ...oh, open: e.target.value };
                            setDraft({ ...draft, operatingHours: next });
                          }}
                          className="px-2.5 py-1.5 text-xs font-mono bg-[#FAF8F4] border border-[#E6E1D6] rounded-md disabled:opacity-40"
                        />
                        <span className="text-xs text-[#727B78]">to</span>
                        <input
                          type="time"
                          disabled={oh.closed}
                          value={oh.close}
                          onChange={(e) => {
                            const next = [...draft.operatingHours];
                            next[idx] = { ...oh, close: e.target.value };
                            setDraft({ ...draft, operatingHours: next });
                          }}
                          className="px-2.5 py-1.5 text-xs font-mono bg-[#FAF8F4] border border-[#E6E1D6] rounded-md disabled:opacity-40"
                        />
                      </div>
                      <label className="inline-flex items-center gap-2 text-xs text-[#4B5553] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={oh.closed}
                          onChange={(e) => {
                            const next = [...draft.operatingHours];
                            next[idx] = { ...oh, closed: e.target.checked };
                            setDraft({ ...draft, operatingHours: next });
                          }}
                          className="accent-[#0F766E]"
                        />
                        Closed
                      </label>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* 3. FAQs */}
          {section === 'faqs' && (
            <div>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold text-[#161B1A]">
                    Frequently Asked Questions
                  </h2>
                  <p className="mt-1 text-xs text-[#4B5553]">
                    Instant answers matched against customer questions in English, Hindi, Hinglish, or Marathi.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={addFaq}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] rounded-lg cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  Add FAQ
                </button>
              </div>

              <div className="mt-6 divide-y divide-[#E6E1D6]">
                {draft.faqs.map((faq, idx) => (
                  <div key={faq.id} className="py-5 first:pt-0 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex-1">
                        <label className="block text-[11px] text-[#727B78] mb-1">Question</label>
                        <input
                          type="text"
                          value={faq.question}
                          onChange={(e) => {
                            const next = [...draft.faqs];
                            next[idx] = { ...faq, question: e.target.value };
                            setDraft({ ...draft, faqs: next });
                          }}
                          className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                        />
                      </div>
                      <button
                        type="button"
                        aria-label="Delete FAQ"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            faqs: draft.faqs.filter((f) => f.id !== faq.id),
                          })
                        }
                        className="mt-6 p-2 text-[#727B78] hover:text-[#B91C1C] cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#727B78] mb-1">
                        Answer (English / Default)
                      </label>
                      <textarea
                        rows={2}
                        value={faq.answer}
                        onChange={(e) => {
                          const next = [...draft.faqs];
                          next[idx] = { ...faq, answer: e.target.value };
                          setDraft({ ...draft, faqs: next });
                        }}
                        className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                      />
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[11px] text-[#727B78] mb-1">
                          Answer (Hindi — Optional)
                        </label>
                        <textarea
                          rows={2}
                          value={faq.answerHi || ''}
                          placeholder="Optional Devanagari Hindi answer"
                          onChange={(e) => {
                            const next = [...draft.faqs];
                            next[idx] = { ...faq, answerHi: e.target.value };
                            setDraft({ ...draft, faqs: next });
                          }}
                          className="w-full px-3 py-2 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#727B78] mb-1">
                          Answer (Hinglish — Optional)
                        </label>
                        <textarea
                          rows={2}
                          value={faq.answerHinglish || ''}
                          placeholder="Optional Roman Hinglish answer"
                          onChange={(e) => {
                            const next = [...draft.faqs];
                            next[idx] = { ...faq, answerHinglish: e.target.value };
                            setDraft({ ...draft, faqs: next });
                          }}
                          className="w-full px-3 py-2 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#727B78] mb-1">
                          Answer (Marathi — Optional)
                        </label>
                        <textarea
                          rows={2}
                          value={faq.answerMr || ''}
                          placeholder="Optional Devanagari Marathi answer"
                          onChange={(e) => {
                            const next = [...draft.faqs];
                            next[idx] = { ...faq, answerMr: e.target.value };
                            setDraft({ ...draft, faqs: next });
                          }}
                          className="w-full px-3 py-2 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#727B78] mb-1">
                        Trigger Keywords (comma-separated, include Hindi/Hinglish/Marathi terms)
                      </label>
                      <input
                        type="text"
                        value={faq.keywords.join(', ')}
                        onChange={(e) => {
                          const next = [...draft.faqs];
                          next[idx] = {
                            ...faq,
                            keywords: e.target.value
                              .split(',')
                              .map((k) => k.trim())
                              .filter(Boolean),
                          };
                          setDraft({ ...draft, faqs: next });
                        }}
                        className="w-full px-3 py-2 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 4. Customer Request Types & Required/Optional Fields */}
          {section === 'workflows' && (
            <div className="space-y-6">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold text-[#161B1A]">
                    Customer Request Types & Information Fields
                  </h2>
                  <p className="mt-1 text-xs text-[#4B5553]">
                    Define structured workflows and mark fields as required or optional. The conversation engine adapts automatically.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={addRequestType}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] rounded-lg cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  Add Request Type
                </button>
              </div>

              <div className="space-y-8">
                {draft.requestTypes.map((rt, rtIdx) => (
                  <div
                    key={rt.id}
                    className="pt-6 border-t border-[#E6E1D6] first:border-t-0 first:pt-0 space-y-5"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label className="block text-[11px] text-[#727B78] mb-1">
                            Request Type Name
                          </label>
                          <input
                            type="text"
                            value={rt.name}
                            onChange={(e) => {
                              const next = [...draft.requestTypes];
                              next[rtIdx] = { ...rt, name: e.target.value };
                              setDraft({ ...draft, requestTypes: next });
                            }}
                            className="w-full px-3 py-2 text-sm font-medium bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-[#727B78] mb-1">
                            Trigger Keywords (comma-separated)
                          </label>
                          <input
                            type="text"
                            value={rt.keywords.join(', ')}
                            onChange={(e) => {
                              const next = [...draft.requestTypes];
                              next[rtIdx] = {
                                ...rt,
                                keywords: e.target.value
                                  .split(',')
                                  .map((k) => k.trim())
                                  .filter(Boolean),
                              };
                              setDraft({ ...draft, requestTypes: next });
                            }}
                            className="w-full px-3 py-2 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] text-[#727B78] mb-1">
                            Description
                          </label>
                          <input
                            type="text"
                            value={rt.description}
                            onChange={(e) => {
                              const next = [...draft.requestTypes];
                              next[rtIdx] = { ...rt, description: e.target.value };
                              setDraft({ ...draft, requestTypes: next });
                            }}
                            className="w-full px-3 py-2 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                          />
                        </div>
                      </div>
                      {draft.requestTypes.length > 1 && (
                        <button
                          type="button"
                          aria-label={`Remove ${rt.name}`}
                          onClick={() =>
                            setDraft({
                              ...draft,
                              requestTypes: draft.requestTypes.filter((item) => item.id !== rt.id),
                            })
                          }
                          className="mt-6 p-2 text-[#727B78] hover:text-[#B91C1C] cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>

                    {/* Fields list */}
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold text-[#161B1A]">
                          Information Fields ({rt.fields.length})
                        </h3>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => addFieldToRequestType(rt.id, true)}
                            className="px-2.5 py-1 text-xs font-medium text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] rounded-md cursor-pointer"
                          >
                            + Required Field
                          </button>
                          <button
                            type="button"
                            onClick={() => addFieldToRequestType(rt.id, false)}
                            className="px-2.5 py-1 text-xs font-medium text-[#4B5553] bg-[#FAF8F4] border border-[#E6E1D6] rounded-md cursor-pointer"
                          >
                            + Optional Field
                          </button>
                        </div>
                      </div>

                      <div className="divide-y divide-[#E6E1D6] border border-[#E6E1D6] rounded-lg">
                        {rt.fields.map((field, fIdx) => (
                          <div key={`${rt.id}-${fIdx}`} className="p-4 space-y-3">
                            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
                              <div className="sm:col-span-3">
                                <label className="block text-[11px] text-[#727B78] mb-1">
                                  Field Label
                                </label>
                                <input
                                  type="text"
                                  value={field.label}
                                  onChange={(e) => {
                                    const nextTypes = [...draft.requestTypes];
                                    const nextFields = [...rt.fields];
                                    nextFields[fIdx] = {
                                      ...field,
                                      label: e.target.value,
                                    };
                                    nextTypes[rtIdx] = { ...rt, fields: nextFields };
                                    setDraft({ ...draft, requestTypes: nextTypes });
                                  }}
                                  onBlur={(e) => {
                                    if (field.key.startsWith('field_')) {
                                      const nextTypes = [...draft.requestTypes];
                                      const nextFields = [...rt.fields];
                                      nextFields[fIdx] = {
                                        ...field,
                                        key: makeUniqueFieldKey(slugifyKey(e.target.value), rt.fields, fIdx),
                                      };
                                      nextTypes[rtIdx] = { ...rt, fields: nextFields };
                                      setDraft({ ...draft, requestTypes: nextTypes });
                                    }
                                  }}
                                  className="w-full px-3 py-1.5 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-md"
                                />
                              </div>

                              <div className="sm:col-span-3">
                                <label className="block text-[11px] text-[#727B78] mb-1">
                                  Field Key
                                </label>
                                <input
                                  type="text"
                                  value={field.key}
                                  onChange={(e) => {
                                    const nextTypes = [...draft.requestTypes];
                                    const nextFields = [...rt.fields];
                                    nextFields[fIdx] = {
                                      ...field,
                                      key: e.target.value.replace(/\s+/g, '_'),
                                    };
                                    nextTypes[rtIdx] = { ...rt, fields: nextFields };
                                    setDraft({ ...draft, requestTypes: nextTypes });
                                  }}
                                  className="w-full px-3 py-1.5 text-xs font-mono bg-[#FAF8F4] border border-[#E6E1D6] rounded-md"
                                />
                              </div>

                              <div className="sm:col-span-2">
                                <label className="block text-[11px] text-[#727B78] mb-1">
                                  Input Type
                                </label>
                                <select
                                  value={field.type}
                                  onChange={(e) => {
                                    const nextTypes = [...draft.requestTypes];
                                    const nextFields = [...rt.fields];
                                    nextFields[fIdx] = {
                                      ...field,
                                      type: e.target.value as FieldType,
                                    };
                                    nextTypes[rtIdx] = { ...rt, fields: nextFields };
                                    setDraft({ ...draft, requestTypes: nextTypes });
                                  }}
                                  className="w-full px-2.5 py-1.5 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-md"
                                >
                                  {FIELD_TYPES.map((ft) => (
                                    <option key={ft.value} value={ft.value}>
                                      {ft.label}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div className="sm:col-span-3 pt-4">
                                <label className="inline-flex items-center gap-2 text-xs font-medium text-[#161B1A] cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={field.required}
                                    onChange={(e) => {
                                      const nextTypes = [...draft.requestTypes];
                                      const nextFields = [...rt.fields];
                                      nextFields[fIdx] = { ...field, required: e.target.checked };
                                      nextTypes[rtIdx] = { ...rt, fields: nextFields };
                                      setDraft({ ...draft, requestTypes: nextTypes });
                                    }}
                                    className="accent-[#0F766E]"
                                  />
                                  {field.required ? 'Required Field' : 'Optional Field'}
                                </label>
                              </div>

                              <div className="sm:col-span-2 pt-4 flex justify-end">
                                <button
                                  type="button"
                                  aria-label={`Remove ${field.label}`}
                                  onClick={() => {
                                    const nextTypes = [...draft.requestTypes];
                                    nextTypes[rtIdx] = {
                                      ...rt,
                                      fields: rt.fields.filter((_, i) => i !== fIdx),
                                    };
                                    setDraft({ ...draft, requestTypes: nextTypes });
                                  }}
                                  className="p-1.5 text-[#727B78] hover:text-[#B91C1C] cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </div>

                            {field.type === 'select' && (
                              <div>
                                <label className="block text-[11px] text-[#727B78] mb-1">
                                  Selectable Options (comma-separated)
                                </label>
                                <input
                                  type="text"
                                  value={field.options.join(', ')}
                                  onChange={(e) => {
                                    const nextTypes = [...draft.requestTypes];
                                    const nextFields = [...rt.fields];
                                    nextFields[fIdx] = {
                                      ...field,
                                      options: e.target.value
                                        .split(',')
                                        .map((o) => o.trim())
                                        .filter(Boolean),
                                    };
                                    nextTypes[rtIdx] = { ...rt, fields: nextFields };
                                    setDraft({ ...draft, requestTypes: nextTypes });
                                  }}
                                  className="w-full px-3 py-1.5 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-md"
                                />
                              </div>
                            )}

                            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-2.5">
                              <div>
                                <label className="block text-[11px] text-[#727B78] mb-1">
                                  Prompt (English)
                                </label>
                                <input
                                  type="text"
                                  value={field.promptEn}
                                  onChange={(e) => {
                                    const nextTypes = [...draft.requestTypes];
                                    const nextFields = [...rt.fields];
                                    nextFields[fIdx] = { ...field, promptEn: e.target.value };
                                    nextTypes[rtIdx] = { ...rt, fields: nextFields };
                                    setDraft({ ...draft, requestTypes: nextTypes });
                                  }}
                                  className="w-full px-2.5 py-1.5 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-md"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] text-[#727B78] mb-1">
                                  Prompt (Hindi)
                                </label>
                                <input
                                  type="text"
                                  value={field.promptHi}
                                  onChange={(e) => {
                                    const nextTypes = [...draft.requestTypes];
                                    const nextFields = [...rt.fields];
                                    nextFields[fIdx] = { ...field, promptHi: e.target.value };
                                    nextTypes[rtIdx] = { ...rt, fields: nextFields };
                                    setDraft({ ...draft, requestTypes: nextTypes });
                                  }}
                                  className="w-full px-2.5 py-1.5 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-md"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] text-[#727B78] mb-1">
                                  Prompt (Hinglish)
                                </label>
                                <input
                                  type="text"
                                  value={field.promptHinglish}
                                  onChange={(e) => {
                                    const nextTypes = [...draft.requestTypes];
                                    const nextFields = [...rt.fields];
                                    nextFields[fIdx] = { ...field, promptHinglish: e.target.value };
                                    nextTypes[rtIdx] = { ...rt, fields: nextFields };
                                    setDraft({ ...draft, requestTypes: nextTypes });
                                  }}
                                  className="w-full px-2.5 py-1.5 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-md"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] text-[#727B78] mb-1">
                                  Prompt (Marathi)
                                </label>
                                <input
                                  type="text"
                                  value={field.promptMr || ''}
                                  placeholder="Optional Devanagari Marathi prompt"
                                  onChange={(e) => {
                                    const nextTypes = [...draft.requestTypes];
                                    const nextFields = [...rt.fields];
                                    nextFields[fIdx] = { ...field, promptMr: e.target.value };
                                    nextTypes[rtIdx] = { ...rt, fields: nextFields };
                                    setDraft({ ...draft, requestTypes: nextTypes });
                                  }}
                                  className="w-full px-2.5 py-1.5 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-md"
                                />
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 5. Human Intervention & Escalation Rules */}
          {section === 'escalation' && (
            <div className="space-y-6">
              <div>
                <h2 className="text-lg font-semibold text-[#161B1A]">
                  Human Intervention & Escalation Rules
                </h2>
                <p className="mt-1 text-xs text-[#4B5553]">
                  Control when conversations escalate automatically to the Owner Request Inbox for human callback.
                </p>
              </div>

              <div className="space-y-3 pt-2">
                <label className="flex items-center gap-3 text-sm text-[#161B1A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.escalationRules.allowCustomerEscalation}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        escalationRules: {
                          ...draft.escalationRules,
                          allowCustomerEscalation: e.target.checked,
                        },
                      })
                    }
                    className="accent-[#0F766E]"
                  />
                  Allow customers to request human assistance directly in the Voice Desk
                </label>

                <label className="flex items-center gap-3 text-sm text-[#161B1A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.escalationRules.escalateAfterHours}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        escalationRules: {
                          ...draft.escalationRules,
                          escalateAfterHours: e.target.checked,
                        },
                      })
                    }
                    className="accent-[#0F766E]"
                  />
                  Flag requests submitted outside operating hours for morning follow-up
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 pt-2">
                <div>
                  <label className="block text-xs font-medium text-[#161B1A] mb-1.5">
                    Human Request Keywords (comma-separated)
                  </label>
                  <textarea
                    rows={3}
                    value={draft.escalationRules.triggerKeywords.join(', ')}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        escalationRules: {
                          ...draft.escalationRules,
                          triggerKeywords: e.target.value
                            .split(',')
                            .map((k) => k.trim())
                            .filter(Boolean),
                        },
                      })
                    }
                    className="w-full px-3 py-2 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#161B1A] mb-1.5">
                    Urgent Auto-Escalation Keywords (comma-separated)
                  </label>
                  <textarea
                    rows={3}
                    value={draft.escalationRules.autoEscalateUrgentKeywords.join(', ')}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        escalationRules: {
                          ...draft.escalationRules,
                          autoEscalateUrgentKeywords: e.target.value
                            .split(',')
                            .map((k) => k.trim())
                            .filter(Boolean),
                        },
                      })
                    }
                    className="w-full px-3 py-2 text-xs bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#161B1A] mb-1.5">
                    Callback SLA Expectation
                  </label>
                  <input
                    type="text"
                    value={draft.escalationRules.callbackSlaText}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        escalationRules: {
                          ...draft.escalationRules,
                          callbackSlaText: e.target.value,
                        },
                      })
                    }
                    className="w-full px-3.5 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                  />
                </div>

                <div className="sm:col-span-2 space-y-3 pt-2 border-t border-[#E6E1D6]">
                  <div>
                    <label className="block text-xs font-medium text-[#161B1A] mb-1">
                      Escalation Response (English)
                    </label>
                    <input
                      type="text"
                      value={draft.escalationRules.escalationMessageEn}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          escalationRules: {
                            ...draft.escalationRules,
                            escalationMessageEn: e.target.value,
                          },
                        })
                      }
                      className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#161B1A] mb-1">
                      Escalation Response (Hindi)
                    </label>
                    <input
                      type="text"
                      value={draft.escalationRules.escalationMessageHi}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          escalationRules: {
                            ...draft.escalationRules,
                            escalationMessageHi: e.target.value,
                          },
                        })
                      }
                      className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#161B1A] mb-1">
                      Escalation Response (Hinglish)
                    </label>
                    <input
                      type="text"
                      value={draft.escalationRules.escalationMessageHinglish}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          escalationRules: {
                            ...draft.escalationRules,
                            escalationMessageHinglish: e.target.value,
                          },
                        })
                      }
                      className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#161B1A] mb-1">
                      Escalation Response (Marathi)
                    </label>
                    <input
                      type="text"
                      value={draft.escalationRules.escalationMessageMr || ''}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          escalationRules: {
                            ...draft.escalationRules,
                            escalationMessageMr: e.target.value,
                          },
                        })
                      }
                      className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
