import crypto from 'node:crypto';
import { validateBusinessConfig } from '../shared/businessValidation.ts';
import { getSarvamApiKey } from './sarvamVoice.ts';
import {
  SARVAM_CHAT_COMPLETIONS_ENDPOINT,
  SARVAM_INTERPRETER_MODEL,
} from './semanticInterpreter.ts';
import type {
  BusinessConfig,
  DemoPendingSuggestions,
  DemoWorkspace,
  FaqItem,
  FieldType,
  OperatingHour,
  RequestFieldConfig,
  RequestTypeConfig,
  ServiceItem,
  SuggestedFaqItem,
  SuggestedFieldItem,
  SupportedLanguage,
  VoiceSetupMessage,
} from './types.ts';

const VOICE_SETUP_TIMEOUT_MS = 30_000;
const VOICE_SETUP_MAX_TOKENS = 4096;

export type VoiceSetupErrorCode =
  | 'UNCONFIGURED'
  | 'TIMEOUT'
  | 'UPSTREAM_ERROR'
  | 'INVALID_OUTPUT';

export class VoiceSetupError extends Error {
  public readonly code: VoiceSetupErrorCode;
  public readonly statusCode: number;

  constructor(message: string, code: VoiceSetupErrorCode, statusCode = 502) {
    super(message);
    this.name = 'VoiceSetupError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

export interface VoiceSetupFieldPatch {
  key?: string;
  label: string;
  type?: FieldType;
  required?: boolean;
  options?: string[];
}

export interface VoiceSetupServicePatch {
  name: string;
  description?: string;
  duration?: string;
  price?: string;
  keywords?: string[];
}

export interface VoiceSetupFaqPatch {
  question: string;
  answer: string;
  answerHi?: string | null;
  answerHinglish?: string | null;
  answerMr?: string | null;
  keywords?: string[];
}

export interface VoiceSetupRequestTypePatch {
  name: string;
  description?: string;
  keywords?: string[];
  fields?: VoiceSetupFieldPatch[];
  remove_field_keys?: string[];
}

export interface VoiceSetupSuggestedFieldPatch {
  workflow_name: string;
  key?: string;
  label: string;
  type?: FieldType;
  required?: boolean;
  options?: string[];
}

export interface VoiceSetupInterpretation {
  intent:
    | 'provide_details'
    | 'correction'
    | 'question_or_advice'
    | 'suggest_items'
    | 'ready_for_review';
  detected_language: SupportedLanguage;
  business_patch: {
    name?: string | null;
    category?: string | null;
    tagline?: string | null;
    description?: string | null;
    address?: string | null;
    phone?: string | null;
    supported_languages?: SupportedLanguage[] | null;
    operating_hours_summary?: Array<{
      day: string;
      open: string;
      close: string;
      closed: boolean;
    }> | null;
    services_upsert?: VoiceSetupServicePatch[];
    services_remove_names?: string[];
    faqs_upsert?: VoiceSetupFaqPatch[];
    faqs_remove_questions?: string[];
    request_types_upsert?: VoiceSetupRequestTypePatch[];
    callback_sla_text?: string | null;
  };
  suggested_faqs?: VoiceSetupFaqPatch[];
  suggested_fields?: VoiceSetupSuggestedFieldPatch[];
  assistant_reply: string;
}

export const VOICE_SETUP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'intent',
    'detected_language',
    'business_patch',
    'suggested_faqs',
    'suggested_fields',
    'assistant_reply',
  ],
  properties: {
    intent: {
      type: 'string',
      enum: [
        'provide_details',
        'correction',
        'question_or_advice',
        'suggest_items',
        'ready_for_review',
      ],
    },
    detected_language: {
      type: 'string',
      enum: ['en', 'hi', 'hinglish', 'mr'],
    },
    business_patch: {
      type: 'object',
      additionalProperties: false,
      required: [
        'name',
        'category',
        'tagline',
        'description',
        'address',
        'phone',
        'supported_languages',
        'operating_hours_summary',
        'services_upsert',
        'services_remove_names',
        'faqs_upsert',
        'faqs_remove_questions',
        'request_types_upsert',
        'callback_sla_text',
      ],
      properties: {
        name: { type: ['string', 'null'] },
        category: { type: ['string', 'null'] },
        tagline: { type: ['string', 'null'] },
        description: { type: ['string', 'null'] },
        address: { type: ['string', 'null'] },
        phone: { type: ['string', 'null'] },
        supported_languages: {
          type: ['array', 'null'],
          items: { type: 'string', enum: ['en', 'hi', 'hinglish', 'mr'] },
        },
        operating_hours_summary: {
          type: ['array', 'null'],
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['day', 'open', 'close', 'closed'],
            properties: {
              day: { type: 'string' },
              open: { type: 'string' },
              close: { type: 'string' },
              closed: { type: 'boolean' },
            },
          },
        },
        services_upsert: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'description', 'duration', 'price', 'keywords'],
            properties: {
              name: { type: 'string' },
              description: { type: 'string' },
              duration: { type: 'string' },
              price: { type: 'string' },
              keywords: { type: 'array', items: { type: 'string' } },
            },
          },
        },
        services_remove_names: {
          type: 'array',
          items: { type: 'string' },
        },
        faqs_upsert: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: [
              'question',
              'answer',
              'answerHi',
              'answerHinglish',
              'answerMr',
              'keywords',
            ],
            properties: {
              question: { type: 'string' },
              answer: { type: 'string' },
              answerHi: { type: ['string', 'null'] },
              answerHinglish: { type: ['string', 'null'] },
              answerMr: { type: ['string', 'null'] },
              keywords: { type: 'array', items: { type: 'string' } },
            },
          },
        },
        faqs_remove_questions: {
          type: 'array',
          items: { type: 'string' },
        },
        request_types_upsert: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'description', 'keywords', 'fields', 'remove_field_keys'],
            properties: {
              name: { type: 'string' },
              description: { type: 'string' },
              keywords: { type: 'array', items: { type: 'string' } },
              fields: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['key', 'label', 'type', 'required', 'options'],
                  properties: {
                    key: { type: 'string' },
                    label: { type: 'string' },
                    type: {
                      type: 'string',
                      enum: ['text', 'phone', 'date', 'time', 'select', 'address'],
                    },
                    required: { type: 'boolean' },
                    options: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
              remove_field_keys: {
                type: 'array',
                items: { type: 'string' },
              },
            },
          },
        },
        callback_sla_text: { type: ['string', 'null'] },
      },
    },
    suggested_faqs: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['question', 'answer', 'answerHi', 'answerHinglish', 'answerMr', 'keywords'],
        properties: {
          question: { type: 'string' },
          answer: { type: 'string' },
          answerHi: { type: ['string', 'null'] },
          answerHinglish: { type: ['string', 'null'] },
          answerMr: { type: ['string', 'null'] },
          keywords: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    suggested_fields: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['workflow_name', 'key', 'label', 'type', 'required', 'options'],
        properties: {
          workflow_name: { type: 'string' },
          key: { type: 'string' },
          label: { type: 'string' },
          type: {
            type: 'string',
            enum: ['text', 'phone', 'date', 'time', 'select', 'address'],
          },
          required: { type: 'boolean' },
          options: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    assistant_reply: { type: 'string' },
  },
} as const;

export function createInitialVoiceSetupGreeting(language: SupportedLanguage): string {
  if (language === 'hi') {
    return 'नमस्ते! मैं आपके बिज़नेस का नया डेमो फ्रंट-डेस्क तैयार करने में आपकी मदद कर सकती हूँ। आप अपने बिज़नेस का नाम, श्रेणी, सेवाएं (और उनकी फीस/समय), पता या कस्टमर से कौन-सी जानकारी लेनी है—यह सब एक साथ या बारी-बारी बोलकर बता सकते हैं।';
  }
  if (language === 'hinglish') {
    return 'Namaste! Main aapke business ka front-desk setup voice ke through ready karne mein madad kar sakti hoon. Apne business ka naam, category, services aur unka price/timing, address, aur customers se kaunsi details leni hain—yeh sab ek saath ya step-by-step bata dijiye.';
  }
  if (language === 'mr') {
    return 'नमस्कार! मी तुमच्या व्यवसायाचे नवीन फ्रंट-डेस्क सेटअप तयार करण्यात मदत करू शकते. तुमच्या व्यवसायाचे नाव, प्रकार, सेवा आणि त्यांचे दर/वेळ, पत्ता आणि ग्राहकांकडून कोणती माहिती घ्यायची आहे ते एकत्र किंवा टप्प्याटप्प्याने सांगा.';
  }
  return 'Hello! I can help you set up your business front desk step by step. Tell me your business name, what you offer, services with prices or timings, location, and what customer details we should collect.';
}

export function createVoiceSetupLanguageSwitchGreeting(language: SupportedLanguage): string {
  if (language === 'hi') {
    return 'ठीक है, अब हम हिन्दी में बिज़नेस सेटअप जारी रखेंगे। कृपया अपने बिज़नेस की अगली जानकारी बताएं।';
  }
  if (language === 'hinglish') {
    return 'Bilkul, ab hum Hinglish mein setup continue karenge. Apne business ki next detail bata dijiye.';
  }
  if (language === 'mr') {
    return 'ठीक आहे, आता आपण मराठीत व्यवसाय सेटअप सुरू ठेवूया. कृपया पुढील माहिती सांगा.';
  }
  return 'Sure, let us continue your business setup in English. What details would you like to add or update next?';
}

function slugifyKey(label: string): string {
  return (
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'detail'
  );
}

export function normalizeDisplayPrice(raw: string | undefined | null): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  // Match patterns like "500", "500 rupees", "500 rs", "₹ 500", "rs.500", "inr 1,200 onwards"
  const match = trimmed.match(
    /^(?:rs\.?|inr|₹)?\s*([\d,]+(?:\.\d+)?)\s*(?:rs\.?|rupees|rupaye|रुपये|inr)?(.*)$/i
  );
  if (match && match[1]) {
    const amount = match[1].replace(/\s+/g, '');
    const suffix = (match[2] || '').trim();
    if (/^(onwards|per\b|\/|-|$)/i.test(suffix) || !suffix) {
      return suffix ? `Rs. ${amount} ${suffix}` : `Rs. ${amount}`;
    }
  }
  if (/^₹\s*/.test(trimmed)) {
    return trimmed.replace(/^₹\s*/, 'Rs. ');
  }
  return trimmed;
}

export function inferFieldType(label: string, explicitType?: string): FieldType {
  if (
    explicitType === 'text' ||
    explicitType === 'phone' ||
    explicitType === 'date' ||
    explicitType === 'time' ||
    explicitType === 'select' ||
    explicitType === 'address'
  ) {
    return explicitType;
  }
  const lower = label.toLowerCase();
  if (/\b(mobile|phone|number|contact|whatsapp)\b/.test(lower)) return 'phone';
  if (/\b(address|location|area|locality|flat|delivery address)\b/.test(lower)) return 'address';
  if (/\b(date|day)\b/.test(lower)) return 'date';
  if (/\b(time|slot|timing)\b/.test(lower)) return 'time';
  return 'text';
}

export function buildFieldConfigFromLabel(
  patch: VoiceSetupFieldPatch,
  services: ServiceItem[] = []
): RequestFieldConfig {
  const cleanLabel = patch.label.trim() || 'Detail';
  const type = inferFieldType(cleanLabel, patch.type);
  const key =
    patch.key && patch.key.trim()
      ? slugifyKey(patch.key)
      : type === 'phone'
        ? 'mobile_number'
        : type === 'address'
          ? 'address'
          : slugifyKey(cleanLabel);

  let options = Array.isArray(patch.options)
    ? patch.options.map((o) => o.trim()).filter(Boolean)
    : [];

  let resolvedType: FieldType = type;
  if (
    /service|treatment|package|item|plan/i.test(cleanLabel) &&
    options.length === 0 &&
    services.length > 0
  ) {
    resolvedType = 'select';
    options = services.map((s) => s.name);
  } else if (resolvedType === 'select' && options.length === 0) {
    resolvedType = 'text';
  }

  if (resolvedType === 'phone') {
    return {
      key,
      label: cleanLabel,
      type: 'phone',
      required: patch.required !== false,
      placeholder: 'Enter mobile number',
      options: [],
      promptEn: 'What mobile number should we use to contact you?',
      promptHi: 'आपसे संपर्क करने के लिए कृपया अपना मोबाइल नंबर बताएं।',
      promptHinglish: 'Aapse contact karne ke liye apna mobile number share kar dijiye.',
      promptMr: 'तुमच्याशी संपर्क साधण्यासाठी कृपया तुमचा मोबाईल नंबर सांगा.',
    };
  }

  if (resolvedType === 'address') {
    return {
      key,
      label: cleanLabel,
      type: 'address',
      required: patch.required !== false,
      placeholder: 'House/flat, building, locality',
      options: [],
      promptEn: `Please share your ${cleanLabel.toLowerCase()} (with flat/house number or landmark).`,
      promptHi: `कृपया अपना ${cleanLabel} (मकान/फ्लैट नंबर और लैंडमार्क सहित) बताएं।`,
      promptHinglish: `Please apna ${cleanLabel.toLowerCase()} (flat/house number aur landmark ke saath) bata dijiye.`,
      promptMr: `कृपया तुमचा ${cleanLabel} (घर/फ्लॅट क्रमांक आणि जवळची खूण यासह) सांगा.`,
    };
  }

  if (resolvedType === 'date') {
    return {
      key,
      label: cleanLabel,
      type: 'date',
      required: patch.required !== false,
      placeholder: 'e.g., Tomorrow or Saturday',
      options: [],
      promptEn: `Which date would you prefer for ${cleanLabel.toLowerCase()}?`,
      promptHi: `कृपया पसंदीदा तारीख बताएं।`,
      promptHinglish: `Kaunsi date convenient rahegi?`,
      promptMr: `कृपया सोयीची तारीख सांगा.`,
    };
  }

  if (resolvedType === 'time') {
    return {
      key,
      label: cleanLabel,
      type: 'time',
      required: patch.required !== false,
      placeholder: 'e.g., 11:00 AM or Evening',
      options: [],
      promptEn: `What time works best for you?`,
      promptHi: `आपको कौन-सा समय सुविधाजनक रहेगा?`,
      promptHinglish: `Aapko kaunsa time convenient rahega?`,
      promptMr: `तुम्हाला कोणती वेळ सोयीची राहील?`,
    };
  }

  if (resolvedType === 'select' && options.length > 0) {
    const joined = options.join(', ');
    return {
      key,
      label: cleanLabel,
      type: 'select',
      required: patch.required !== false,
      placeholder: `Choose ${cleanLabel.toLowerCase()}`,
      options,
      promptEn: `Please choose ${cleanLabel.toLowerCase()}: ${joined}`,
      promptHi: `कृपया ${cleanLabel} चुनें: ${joined}`,
      promptHinglish: `Please ${cleanLabel.toLowerCase()} choose karein: ${joined}`,
      promptMr: `कृपया ${cleanLabel} निवडा: ${joined}`,
    };
  }

  return {
    key,
    label: cleanLabel,
    type: 'text',
    required: patch.required !== false,
    placeholder: cleanLabel,
    options: [],
    promptEn: `Could you please share your ${cleanLabel.toLowerCase()}?`,
    promptHi: `कृपया ${cleanLabel} बताएं।`,
    promptHinglish: `Please ${cleanLabel.toLowerCase()} bata dijiye.`,
    promptMr: `कृपया ${cleanLabel} सांगा.`,
  };
}

export function computeMissingSetupFields(draft: BusinessConfig): string[] {
  const missing: string[] = [];
  if (!draft.name.trim()) {
    missing.push('Business Name');
  }
  if (!draft.description.trim()) {
    missing.push('Business Description');
  }
  if (draft.services.length === 0) {
    missing.push('At least one Service or Offering');
  }
  if (
    draft.requestTypes.length === 0 ||
    draft.requestTypes.some((rt) => rt.fields.length === 0)
  ) {
    missing.push('Customer Request Workflow & Fields');
  }
  return missing;
}

export function applyVoiceSetupPatch(
  current: BusinessConfig,
  patch: VoiceSetupInterpretation['business_patch']
): BusinessConfig {
  const next: BusinessConfig = {
    ...current,
    services: [...current.services],
    faqs: [...current.faqs],
    requestTypes: current.requestTypes.map((rt) => ({ ...rt, fields: [...rt.fields] })),
    operatingHours: [...current.operatingHours],
    supportedLanguages: [...current.supportedLanguages],
    escalationRules: { ...current.escalationRules },
  };

  if (patch.name && patch.name.trim()) {
    next.name = patch.name.trim();
  }
  if (patch.category && patch.category.trim()) {
    next.category = patch.category.trim();
  }
  if (patch.tagline && patch.tagline.trim()) {
    next.tagline = patch.tagline.trim();
  }
  if (patch.description && patch.description.trim()) {
    next.description = patch.description.trim();
  }
  if (patch.address !== undefined && patch.address !== null && patch.address.trim()) {
    next.address = patch.address.trim();
  }
  if (patch.phone !== undefined && patch.phone !== null && patch.phone.trim()) {
    next.phone = patch.phone.trim();
  }
  if (Array.isArray(patch.supported_languages) && patch.supported_languages.length > 0) {
    const valid = patch.supported_languages.filter(
      (l): l is SupportedLanguage => l === 'en' || l === 'hi' || l === 'hinglish' || l === 'mr'
    );
    if (valid.length > 0) {
      next.supportedLanguages = Array.from(new Set(valid));
    }
  }

  if (Array.isArray(patch.operating_hours_summary) && patch.operating_hours_summary.length > 0) {
    const cleanedHours: OperatingHour[] = patch.operating_hours_summary
      .filter((h) => h && typeof h.day === 'string' && h.day.trim())
      .map((h) => ({
        day: h.day.trim(),
        open: typeof h.open === 'string' && /^\d{2}:\d{2}$/.test(h.open) ? h.open : '09:00',
        close: typeof h.close === 'string' && /^\d{2}:\d{2}$/.test(h.close) ? h.close : '18:00',
        closed: Boolean(h.closed),
      }));
    if (cleanedHours.length > 0) {
      next.operatingHours = cleanedHours;
    }
  }

  if (Array.isArray(patch.services_remove_names) && patch.services_remove_names.length > 0) {
    const removeSet = new Set(patch.services_remove_names.map((n) => n.trim().toLowerCase()));
    next.services = next.services.filter((s) => !removeSet.has(s.name.trim().toLowerCase()));
  }

  if (Array.isArray(patch.services_upsert)) {
    for (const sPatch of patch.services_upsert) {
      const sName = (sPatch.name || '').trim();
      if (!sName) continue;
      const normalizedPrice = normalizeDisplayPrice(sPatch.price);
      const idx = next.services.findIndex((s) => s.name.trim().toLowerCase() === sName.toLowerCase());
      if (idx >= 0) {
        const existing = next.services[idx];
        next.services[idx] = {
          ...existing,
          name: sName,
          description: sPatch.description?.trim() || existing.description,
          duration: sPatch.duration?.trim() || existing.duration,
          price: normalizedPrice || existing.price,
          keywords:
            Array.isArray(sPatch.keywords) && sPatch.keywords.length > 0
              ? Array.from(
                  new Set([
                    ...existing.keywords,
                    ...sPatch.keywords.map((k) => k.trim()).filter(Boolean),
                  ])
                )
              : existing.keywords,
        };
      } else {
        const words = sName
          .toLowerCase()
          .split(/\s+/)
          .filter((w) => w.length >= 2);
        next.services.push({
          id: uid('srv'),
          name: sName,
          description: sPatch.description?.trim() || '',
          duration: sPatch.duration?.trim() || '',
          price: normalizedPrice,
          keywords:
            Array.isArray(sPatch.keywords) && sPatch.keywords.length > 0
              ? sPatch.keywords.map((k) => k.trim()).filter(Boolean)
              : words,
        });
      }
    }
  }

  if (Array.isArray(patch.faqs_remove_questions) && patch.faqs_remove_questions.length > 0) {
    const removeSet = new Set(patch.faqs_remove_questions.map((q) => q.trim().toLowerCase()));
    next.faqs = next.faqs.filter((f) => !removeSet.has(f.question.trim().toLowerCase()));
  }

  if (Array.isArray(patch.faqs_upsert)) {
    for (const fPatch of patch.faqs_upsert) {
      const q = (fPatch.question || '').trim();
      const a = (fPatch.answer || '').trim();
      if (!q || !a) continue;
      const idx = next.faqs.findIndex((f) => f.question.trim().toLowerCase() === q.toLowerCase());
      const existing = idx >= 0 ? next.faqs[idx] : null;
      const answerHi = fPatch.answerHi?.trim() || existing?.answerHi;
      const answerHinglish = fPatch.answerHinglish?.trim() || existing?.answerHinglish;
      const answerMr = fPatch.answerMr?.trim() || existing?.answerMr;

      const item: FaqItem = {
        id: existing ? existing.id : uid('faq'),
        question: q,
        answer: a,
        ...(answerHi ? { answerHi } : {}),
        ...(answerHinglish ? { answerHinglish } : {}),
        ...(answerMr ? { answerMr } : {}),
        keywords:
          Array.isArray(fPatch.keywords) && fPatch.keywords.length > 0
            ? Array.from(
                new Set([
                  ...(existing?.keywords || []),
                  ...fPatch.keywords.map((k) => k.trim()).filter(Boolean),
                ])
              )
            : existing?.keywords ||
              q
                .toLowerCase()
                .split(/\s+/)
                .filter((w) => w.length >= 3),
      };
      if (idx >= 0) next.faqs[idx] = item;
      else next.faqs.push(item);
    }
  }

  if (Array.isArray(patch.request_types_upsert)) {
    for (const rtPatch of patch.request_types_upsert) {
      const rtName = (rtPatch.name || '').trim();
      if (!rtName) continue;
      const existingIdx = next.requestTypes.findIndex(
        (rt) => rt.name.trim().toLowerCase() === rtName.toLowerCase()
      );
      const targetIdx =
        existingIdx >= 0
          ? existingIdx
          : next.requestTypes.length === 1 && /request|booking|appointment|order/i.test(next.requestTypes[0].name)
            ? 0
            : -1;

      const builtFields: RequestFieldConfig[] = Array.isArray(rtPatch.fields)
        ? rtPatch.fields
            .filter((f) => f && f.label && f.label.trim())
            .map((f) => buildFieldConfigFromLabel(f, next.services))
        : [];
      const removeKeys = new Set(
        (Array.isArray(rtPatch.remove_field_keys) ? rtPatch.remove_field_keys : [])
          .map((k) => k.trim().toLowerCase())
          .filter(Boolean)
      );

      if (targetIdx >= 0) {
        const existingRt = next.requestTypes[targetIdx];
        const mergedFields = existingRt.fields.filter(
          (ef) => !removeKeys.has(ef.key.trim().toLowerCase())
        );
        for (const nf of builtFields) {
          if (removeKeys.has(nf.key.trim().toLowerCase())) continue;
          const fIdx = mergedFields.findIndex((ef) => ef.key === nf.key);
          if (fIdx >= 0) {
            mergedFields[fIdx] = {
              ...mergedFields[fIdx],
              ...nf,
              options: nf.options.length > 0 ? nf.options : mergedFields[fIdx].options,
            };
          } else {
            mergedFields.push(nf);
          }
        }
        next.requestTypes[targetIdx] = {
          ...existingRt,
          name: rtName,
          description: rtPatch.description?.trim() || existingRt.description,
          confirmationLabel: rtName,
          keywords:
            Array.isArray(rtPatch.keywords) && rtPatch.keywords.length > 0
              ? Array.from(new Set([...existingRt.keywords, ...rtPatch.keywords]))
              : existingRt.keywords,
          fields: mergedFields,
        };
      } else {
        const newRt: RequestTypeConfig = {
          id: uid('req'),
          name: rtName,
          description: rtPatch.description?.trim() || `Submit a ${rtName.toLowerCase()}`,
          keywords:
            Array.isArray(rtPatch.keywords) && rtPatch.keywords.length > 0
              ? rtPatch.keywords.map((k) => k.trim()).filter(Boolean)
              : rtName.toLowerCase().split(/\s+/).filter(Boolean),
          confirmationLabel: rtName,
          fields: builtFields.filter((f) => !removeKeys.has(f.key.trim().toLowerCase())),
        };
        next.requestTypes.push(newRt);
      }
    }
  }

  // Keep any select service field synced with services list
  if (next.services.length > 0) {
    next.requestTypes = next.requestTypes.map((rt) => ({
      ...rt,
      fields: rt.fields.map((f) =>
        (f.key === 'service_name' || f.key === 'service') && f.type === 'select'
          ? {
              ...f,
              options: next.services.map((s) => s.name),
            }
          : f
      ),
    }));
  }

  if (patch.callback_sla_text && patch.callback_sla_text.trim()) {
    next.escalationRules = {
      ...next.escalationRules,
      callbackSlaText: patch.callback_sla_text.trim(),
    };
  }

  next.updatedAt = new Date().toISOString();
  return next;
}

export function mergePendingSuggestions(
  existing: DemoPendingSuggestions | undefined,
  draft: BusinessConfig,
  suggestedFaqs: VoiceSetupFaqPatch[] = [],
  suggestedFields: VoiceSetupSuggestedFieldPatch[] = []
): DemoPendingSuggestions {
  const nextFaqs: SuggestedFaqItem[] = [...(existing?.faqs || [])];
  const nextFields: SuggestedFieldItem[] = [...(existing?.fields || [])];

  const existingFaqQs = new Set([
    ...draft.faqs.map((f) => f.question.trim().toLowerCase()),
    ...nextFaqs.map((f) => f.question.trim().toLowerCase()),
  ]);

  for (const sf of suggestedFaqs) {
    const q = (sf.question || '').trim();
    const a = (sf.answer || '').trim();
    if (!q || !a || existingFaqQs.has(q.toLowerCase())) continue;
    existingFaqQs.add(q.toLowerCase());
    nextFaqs.push({
      id: uid('sfaq'),
      question: q,
      answer: a,
      ...(sf.answerHi?.trim() ? { answerHi: sf.answerHi.trim() } : {}),
      ...(sf.answerHinglish?.trim() ? { answerHinglish: sf.answerHinglish.trim() } : {}),
      ...(sf.answerMr?.trim() ? { answerMr: sf.answerMr.trim() } : {}),
      keywords:
        Array.isArray(sf.keywords) && sf.keywords.length > 0
          ? sf.keywords.map((k) => k.trim()).filter(Boolean)
          : q.toLowerCase().split(/\s+/).filter((w) => w.length >= 3),
    });
  }

  const existingFieldKeys = new Set<string>();
  for (const rt of draft.requestTypes) {
    for (const f of rt.fields) {
      existingFieldKeys.add(`${rt.name.trim().toLowerCase()}::${f.key.trim().toLowerCase()}`);
    }
  }
  for (const pf of nextFields) {
    existingFieldKeys.add(`${pf.workflowName.trim().toLowerCase()}::${pf.key.trim().toLowerCase()}`);
  }

  for (const sField of suggestedFields) {
    const label = (sField.label || '').trim();
    if (!label) continue;
    const workflowName = (sField.workflow_name || '').trim() || draft.requestTypes[0]?.name || 'Service Booking';
    const type = inferFieldType(label, sField.type);
    const key = sField.key?.trim() ? slugifyKey(sField.key) : slugifyKey(label);
    const sig = `${workflowName.toLowerCase()}::${key.toLowerCase()}`;
    if (existingFieldKeys.has(sig)) continue;
    existingFieldKeys.add(sig);
    nextFields.push({
      id: uid('sfld'),
      workflowName,
      key,
      label,
      type,
      required: Boolean(sField.required),
      options: Array.isArray(sField.options)
        ? sField.options.map((o) => o.trim()).filter(Boolean)
        : [],
    });
  }

  return {
    faqs: nextFaqs,
    fields: nextFields,
  };
}

export function acceptSuggestedFaqInWorkspace(
  workspace: DemoWorkspace,
  suggestionId: string,
  overrides?: { question?: string; answer?: string }
): DemoWorkspace {
  const suggestion = workspace.pendingSuggestions.faqs.find((f) => f.id === suggestionId);
  if (!suggestion) return workspace;

  const question = (overrides?.question ?? suggestion.question).trim();
  const answer = (overrides?.answer ?? suggestion.answer).trim();
  if (!question || !answer) return workspace;

  const nextDraft = applyVoiceSetupPatch(workspace.draftBusiness, {
    faqs_upsert: [
      {
        question,
        answer,
        answerHi: suggestion.answerHi,
        answerHinglish: suggestion.answerHinglish,
        answerMr: suggestion.answerMr,
        keywords: suggestion.keywords,
      },
    ],
  });

  return {
    ...workspace,
    status: 'draft',
    confirmedBusiness: null,
    draftBusiness: nextDraft,
    missingFields: computeMissingSetupFields(nextDraft),
    pendingSuggestions: {
      ...workspace.pendingSuggestions,
      faqs: workspace.pendingSuggestions.faqs.filter((f) => f.id !== suggestionId),
    },
    updatedAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString(),
  };
}

export function dismissSuggestedFaqInWorkspace(
  workspace: DemoWorkspace,
  suggestionId: string
): DemoWorkspace {
  return {
    ...workspace,
    pendingSuggestions: {
      ...workspace.pendingSuggestions,
      faqs: workspace.pendingSuggestions.faqs.filter((f) => f.id !== suggestionId),
    },
    updatedAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString(),
  };
}

export function acceptSuggestedFieldInWorkspace(
  workspace: DemoWorkspace,
  suggestionId: string,
  overrides?: { label?: string; required?: boolean }
): DemoWorkspace {
  const suggestion = workspace.pendingSuggestions.fields.find((f) => f.id === suggestionId);
  if (!suggestion) return workspace;

  const label = (overrides?.label ?? suggestion.label).trim();
  if (!label) return workspace;

  const nextDraft = applyVoiceSetupPatch(workspace.draftBusiness, {
    request_types_upsert: [
      {
        name: suggestion.workflowName || workspace.draftBusiness.requestTypes[0]?.name || 'Service Booking',
        fields: [
          {
            key: suggestion.key,
            label,
            type: suggestion.type,
            required: overrides?.required ?? suggestion.required,
            options: suggestion.options,
          },
        ],
      },
    ],
  });

  return {
    ...workspace,
    status: 'draft',
    confirmedBusiness: null,
    draftBusiness: nextDraft,
    missingFields: computeMissingSetupFields(nextDraft),
    pendingSuggestions: {
      ...workspace.pendingSuggestions,
      fields: workspace.pendingSuggestions.fields.filter((f) => f.id !== suggestionId),
    },
    updatedAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString(),
  };
}

export function dismissSuggestedFieldInWorkspace(
  workspace: DemoWorkspace,
  suggestionId: string
): DemoWorkspace {
  return {
    ...workspace,
    pendingSuggestions: {
      ...workspace.pendingSuggestions,
      fields: workspace.pendingSuggestions.fields.filter((f) => f.id !== suggestionId),
    },
    updatedAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString(),
  };
}

function buildVoiceSetupSystemPrompt(): string {
  return [
    'You are BoloDesk’s conversational Voice Business Setup Assistant helping an owner design their temporary customer front-desk configuration.',
    'You understand natural English, Hindi (Devanagari), Hinglish (Roman Hindi/English mix), and Marathi (Devanagari) and reply naturally in the owner’s current language.',
    '',
    'CORE RESPONSIBILITIES:',
    '1. Understand conversational owner turns: extract business identity (name, domain-appropriate category, tagline, concise customer-facing description, address, phone, supported languages), operating hours, services (pricing/duration/description), FAQs (including localized answers in answerHi / answerHinglish / answerMr when multi-lingual support makes sense), and customer request workflows/fields.',
    '2. Synthesize a crisp, helpful customer-facing description from what the owner actually told you (NEVER copy raw conversational utterances verbatim as description, e.g., never save "My business is Glow Studio in Koregaon Park..." verbatim as description — synthesize e.g. "Salon in Koregaon Park offering haircuts and shaving.").',
    '3. Format spoken prices cleanly (e.g., "500 rupees" -> "Rs. 500", "200" -> "Rs. 200"). Infer domain-appropriate category accurately (e.g., Glow Studio with Haircut & Shaving -> "Salon & Wellness").',
    '4. Incremental updates & corrections: preserve all existing draft details unless modified or removed. When the owner corrects a service price or detail (e.g., "Actually haircut is 600, not 500"), upsert that exact service name cleanly so NO duplicate service is created. Use services_remove_names, faqs_remove_questions, or remove_field_keys only when the owner asks to delete an item.',
    '5. Conversational coaching & questions: if the owner asks a general question or asks for advice ("What details do I still need?" or "What FAQs should I add?" or "What should customers provide?"), set intent="question_or_advice", leave unrelated draft fields untouched, answer clearly in assistant_reply, and optionally populate suggested_faqs or suggested_fields for the owner to review.',
    '6. Suggestions require approval: whenever you propose helpful extra FAQs or optional customer fields that the owner did NOT explicitly command adding yet, put them into suggested_faqs / suggested_fields instead of mutating draftBusiness directly.',
    '7. Grounding & anti-hallucination: NEVER invent specific prices, durations, operating hours, phone numbers, addresses, policies, or sample Arogya/dental clinic details.',
    '8. Phone field rule: NEVER mention "10-digit" in phone prompts or assistant replies.',
    '9. Conversational continuity: read the full conversation history and current draft before replying. NEVER re-ask for business name, services, or details that are already filled in currentDraft or extracted in this turn. Acknowledge what was just saved concisely and ask naturally ONLY for the next missing or helpful detail (e.g., customer request fields, hours, phone, or review).',
    '10. Feminine Hindi/Hinglish grammar when replying in hi or hinglish.',
    '',
    'Output strict JSON matching the provided schema.',
  ].join('\n');
}

function validateVoiceSetupInterpretation(raw: unknown): VoiceSetupInterpretation | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const validIntents = new Set([
    'provide_details',
    'correction',
    'question_or_advice',
    'suggest_items',
    'ready_for_review',
  ]);
  const validLangs = new Set(['en', 'hi', 'hinglish', 'mr']);

  if (
    typeof obj.intent !== 'string' ||
    !validIntents.has(obj.intent) ||
    typeof obj.detected_language !== 'string' ||
    !validLangs.has(obj.detected_language) ||
    !obj.business_patch ||
    typeof obj.business_patch !== 'object' ||
    typeof obj.assistant_reply !== 'string' ||
    !obj.assistant_reply.trim()
  ) {
    return null;
  }

  return raw as VoiceSetupInterpretation;
}

export async function interpretVoiceSetupWithSarvam(
  workspace: DemoWorkspace,
  ownerUtterance: string
): Promise<VoiceSetupInterpretation> {
  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    throw new VoiceSetupError(
      'AI setup assistant is unavailable because SARVAM_API_KEY is not configured on the server. You can edit the draft form manually or configure SARVAM_API_KEY.',
      'UNCONFIGURED',
      503
    );
  }

  const systemPrompt = buildVoiceSetupSystemPrompt();

  // Pass full conversation history so Sarvam 105B maintains multi-turn context without repeating questions
  const historyMessages = workspace.setupMessages.map((m) => ({
    role: m.role === 'owner' ? ('user' as const) : ('assistant' as const),
    content: m.content,
  }));

  const currentTurnPayload = JSON.stringify({
    setupLanguage: workspace.setupLanguage,
    currentDraft: workspace.draftBusiness,
    pendingSuggestions: workspace.pendingSuggestions || { faqs: [], fields: [] },
    missingFields: computeMissingSetupFields(workspace.draftBusiness),
    ownerUtterance,
  });

  let response: Response;
  try {
    response = await fetch(SARVAM_CHAT_COMPLETIONS_ENDPOINT, {
      method: 'POST',
      headers: {
        'api-subscription-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: SARVAM_INTERPRETER_MODEL,
        messages: [
          { role: 'system', content: systemPrompt },
          ...historyMessages,
          { role: 'user', content: currentTurnPayload },
        ],
        temperature: 0.2,
        max_tokens: VOICE_SETUP_MAX_TOKENS,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'bolodesk_voice_business_setup',
            strict: true,
            schema: VOICE_SETUP_SCHEMA,
          },
        },
      }),
      signal: AbortSignal.timeout(VOICE_SETUP_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      console.warn('[VoiceSetup] Sarvam 105B request timed out after', VOICE_SETUP_TIMEOUT_MS, 'ms');
      throw new VoiceSetupError(
        'AI setup assistant timed out while contacting Sarvam 105B. Please retry your message or edit the draft directly.',
        'TIMEOUT',
        504
      );
    }
    const safeMsg = err instanceof Error ? err.message : 'Network error';
    console.warn('[VoiceSetup] Sarvam 105B network error:', safeMsg);
    throw new VoiceSetupError(
      'Unable to reach the AI setup assistant right now. Please retry your message or edit the draft directly.',
      'UPSTREAM_ERROR',
      502
    );
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    const snippet = errText.replace(/\s+/g, ' ').trim().slice(0, 200);
    console.warn(`[VoiceSetup] Sarvam 105B HTTP ${response.status}: ${snippet || 'no body'}`);
    throw new VoiceSetupError(
      `AI setup assistant returned an upstream error (HTTP ${response.status}). Please retry or edit the draft form directly.`,
      'UPSTREAM_ERROR',
      502
    );
  }

  const payload = (await response.json().catch(() => null)) as {
    choices?: Array<{ message?: { content?: unknown } }>;
  } | null;

  const rawContent = payload?.choices?.[0]?.message?.content;
  if (typeof rawContent !== 'string' || !rawContent.trim()) {
    console.warn('[VoiceSetup] Sarvam 105B returned empty completion content.');
    throw new VoiceSetupError(
      'AI setup assistant returned an empty response. Please retry your message.',
      'INVALID_OUTPUT',
      502
    );
  }

  const unfenced = rawContent
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(unfenced);
  } catch {
    console.warn('[VoiceSetup] Sarvam 105B returned non-JSON completion.');
    throw new VoiceSetupError(
      'AI setup assistant returned an unreadable response. Please retry your message.',
      'INVALID_OUTPUT',
      502
    );
  }

  const validated = validateVoiceSetupInterpretation(parsedRaw);
  if (!validated) {
    console.warn('[VoiceSetup] Sarvam 105B completion failed schema validation.');
    throw new VoiceSetupError(
      'AI setup assistant returned an incomplete structured response. Please retry your message.',
      'INVALID_OUTPUT',
      502
    );
  }

  return validated;
}

export async function processVoiceSetupTurn(
  workspace: DemoWorkspace,
  ownerUtterance: string,
  interpreterOverride?: (
    ws: DemoWorkspace,
    utterance: string
  ) => Promise<VoiceSetupInterpretation>
): Promise<DemoWorkspace> {
  const trimmed = ownerUtterance.trim();
  const interp = interpreterOverride
    ? await interpreterOverride(workspace, trimmed)
    : await interpretVoiceSetupWithSarvam(workspace, trimmed);

  const nextDraft = applyVoiceSetupPatch(workspace.draftBusiness, interp.business_patch);
  const nextSuggestions = mergePendingSuggestions(
    workspace.pendingSuggestions,
    nextDraft,
    interp.suggested_faqs || [],
    interp.suggested_fields || []
  );
  const missingFields = computeMissingSetupFields(nextDraft);
  const now = new Date().toISOString();

  const ownerLang: SupportedLanguage =
    interp.detected_language === 'en' ||
    interp.detected_language === 'hi' ||
    interp.detected_language === 'hinglish' ||
    interp.detected_language === 'mr'
      ? interp.detected_language
      : workspace.setupLanguage;

  const ownerMsg: VoiceSetupMessage = {
    id: uid('vsm'),
    role: 'owner',
    content: trimmed,
    language: ownerLang,
    timestamp: now,
  };

  const assistantMsg: VoiceSetupMessage = {
    id: uid('vsm'),
    role: 'assistant',
    content: interp.assistant_reply.trim() || createInitialVoiceSetupGreeting(ownerLang),
    language: ownerLang,
    timestamp: now,
  };

  return {
    ...workspace,
    setupLanguage: ownerLang,
    draftBusiness: nextDraft,
    pendingSuggestions: nextSuggestions,
    setupMessages: [...workspace.setupMessages, ownerMsg, assistantMsg],
    missingFields,
    updatedAt: now,
    lastActivityAt: now,
  };
}

export function validateDemoWorkspaceForLaunch(
  draft: BusinessConfig
): { ok: true; data: BusinessConfig } | { ok: false; error: string } {
  return validateBusinessConfig(draft);
}
