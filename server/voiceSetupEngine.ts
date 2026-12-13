import crypto from 'node:crypto';
import { validateBusinessConfig } from '../shared/businessValidation.ts';
import { getSarvamApiKey } from './sarvamVoice.ts';
import {
  SARVAM_CHAT_COMPLETIONS_ENDPOINT,
  SARVAM_INTERPRETER_MODEL,
} from './semanticInterpreter.ts';
import type {
  BusinessConfig,
  DemoWorkspace,
  FaqItem,
  FieldType,
  OperatingHour,
  RequestFieldConfig,
  RequestTypeConfig,
  ServiceItem,
  SupportedLanguage,
  VoiceSetupMessage,
} from './types.ts';
import { detectLanguageFromText, extractPhone } from './workflowEngine.ts';

const VOICE_SETUP_TIMEOUT_MS = 25_000;
const DAYS_OF_WEEK = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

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
  keywords?: string[];
}

export interface VoiceSetupRequestTypePatch {
  name: string;
  description?: string;
  keywords?: string[];
  fields?: VoiceSetupFieldPatch[];
}

export interface VoiceSetupInterpretation {
  intent: 'provide_details' | 'correction' | 'question' | 'ready_for_review';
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
    request_types_upsert?: VoiceSetupRequestTypePatch[];
    callback_sla_text?: string | null;
  };
  assistant_reply: string;
}

const VOICE_SETUP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['intent', 'detected_language', 'business_patch', 'assistant_reply'],
  properties: {
    intent: {
      type: 'string',
      enum: ['provide_details', 'correction', 'question', 'ready_for_review'],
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
            required: ['question', 'answer', 'keywords'],
            properties: {
              question: { type: 'string' },
              answer: { type: 'string' },
              keywords: { type: 'array', items: { type: 'string' } },
            },
          },
        },
        request_types_upsert: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'description', 'keywords', 'fields'],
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
            },
          },
        },
        callback_sla_text: { type: ['string', 'null'] },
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

function parseTimeTokenTo24h(rawHour: string, rawMin: string | undefined, mer: string | undefined): string | null {
  let hour = Number.parseInt(rawHour, 10);
  const minute = rawMin ? Number.parseInt(rawMin, 10) : 0;
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || minute < 0 || minute > 59) {
    return null;
  }
  const lowerMer = (mer || '').toLowerCase();
  if (lowerMer === 'pm' && hour < 12) hour += 12;
  if (lowerMer === 'am' && hour === 12) hour = 0;
  if (hour < 0 || hour > 23) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function extractHoursFromUtterance(text: string): OperatingHour[] | null {
  const timeRangeMatch =
    text.match(
      /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:to|-|–|till)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i
    ) || null;
  if (!timeRangeMatch) return null;

  const open = parseTimeTokenTo24h(timeRangeMatch[1], timeRangeMatch[2], timeRangeMatch[3]);
  const close = parseTimeTokenTo24h(timeRangeMatch[4], timeRangeMatch[5], timeRangeMatch[6]);
  if (!open || !close || open >= close) {
    return null;
  }

  const lower = text.toLowerCase();
  const sundayClosed = /sunday\s+closed|closed\s+on\s+sunday|mon(?:day)?\s*(?:to|-|–)\s*sat(?:urday)?/i.test(
    lower
  );

  return DAYS_OF_WEEK.map((day) => ({
    day,
    open,
    close,
    closed: day === 'Sunday' ? sundayClosed : false,
  }));
}

function extractCustomerFieldLabels(text: string): VoiceSetupFieldPatch[] {
  const fields: VoiceSetupFieldPatch[] = [];
  const lower = text.toLowerCase();
  if (/\b(name|naam|नाव)\b/.test(lower)) {
    fields.push({ key: 'customer_name', label: 'Customer Name', type: 'text', required: true });
  }
  if (/\b(mobile|phone|number|contact|नंबर|मोबाईल)\b/.test(lower)) {
    fields.push({ key: 'mobile_number', label: 'Mobile Number', type: 'phone', required: true });
  }
  if (/\b(service|treatment|item|order item|package)\b/.test(lower)) {
    fields.push({ key: 'service_name', label: 'Service Needed', type: 'select', required: true });
  }
  if (/\b(address|location|delivery address|पत्ता)\b/.test(lower) && /\bcollect|ask|need|details|address|delivery\b/.test(lower)) {
    fields.push({ key: 'address', label: 'Address', type: 'address', required: true });
  }
  if (/\b(date|day|tarikh|तारीख)\b/.test(lower)) {
    fields.push({ key: 'preferred_date', label: 'Preferred Date', type: 'date', required: true });
  }
  if (/\b(time|slot|timing|baje|वेळ|समय)\b/.test(lower) && /\bcollect|ask|prefer|slot|booking|appointment|visit\b/.test(lower)) {
    fields.push({ key: 'preferred_time', label: 'Preferred Time', type: 'time', required: true });
  }
  if (/\b(note|notes|symptom|issue|problem|remarks)\b/.test(lower)) {
    fields.push({ key: 'notes', label: 'Notes', type: 'text', required: false });
  }
  return fields;
}

export function interpretVoiceSetupDeterministically(
  workspace: DemoWorkspace,
  ownerUtterance: string
): VoiceSetupInterpretation {
  const text = ownerUtterance.trim();
  const draft = workspace.draftBusiness;
  const detectedLang = detectLanguageFromText(
    text,
    workspace.setupLanguage,
    ['en', 'hi', 'hinglish', 'mr']
  );

  const patch: VoiceSetupInterpretation['business_patch'] = {
    services_upsert: [],
    services_remove_names: [],
    faqs_upsert: [],
    request_types_upsert: [],
  };

  let intent: VoiceSetupInterpretation['intent'] = 'provide_details';
  const lower = text.toLowerCase();

  if (/\b(change|update|rename|replace|fix|correct|actually|instead|badal|बदला|बदल)\b/.test(lower)) {
    intent = 'correction';
  } else if (/^(ready|done|looks good|confirm|review|let us review|finish)$/i.test(text)) {
    intent = 'ready_for_review';
  }

  // 1. Business Name extraction
  const nameMatch =
    text.match(
      /(?:business name is|my business is called|my business name is|our business is|this is|call(?:ed)?|we are|shop name is|clinic name is|salon name is|studio name is)\s+["“']?([A-Za-z0-9\u0900-\u097F&'()., -]{2,60}?)["”']?(?=\s*(?:[,.;\n]|which|located\s+(?:at|in)|based\s+(?:at|in)|situated\s+(?:at|in)|and\s+(?:we|it|located|our|open|timing|phone|mobile|offer|collect|address)|in\s+[A-Z]|$))/i
    ) || null;
  if (nameMatch?.[1]) {
    patch.name = nameMatch[1].trim();
  }

  // 2. Category heuristics (only explicit matches)
  if (/\b(salon|parlour|parlor|haircut|grooming|spa)\b/i.test(lower)) {
    patch.category = 'Salon & Wellness';
  } else if (/\b(clinic|dental|doctor|health|diagnostic|physio|pharmacy)\b/i.test(lower)) {
    patch.category = 'Healthcare & Clinic';
  } else if (/\b(bakery|cake|cafe|restaurant|tiffin|catering|kitchen)\b/i.test(lower)) {
    patch.category = 'Food & Bakery';
  } else if (/\b(repair|service center|appliance|plumb|electric|cleaning|maintenance)\b/i.test(lower)) {
    patch.category = 'Home Services & Repair';
  } else if (/\b(tuition|coaching|academy|classes|training)\b/i.test(lower)) {
    patch.category = 'Education & Coaching';
  } else if (/\b(pet|vet|grooming|kennel)\b/i.test(lower)) {
    patch.category = 'Pet Care & Veterinary';
  } else if (/\b(studio|photography|design|agency)\b/i.test(lower)) {
    patch.category = 'Professional Services';
  }

  // 3. Phone extraction (only if explicitly spoken by owner)
  const phoneContext = /(?:phone|mobile|contact|call|number|whatsapp|नंबर|मोबाईल|फोन)/i.test(lower);
  if (phoneContext) {
    const phone = extractPhone(text);
    if (phone) {
      patch.phone = phone;
    }
  }

  // 4. Address / location extraction
  const addrMatch =
    text.match(
      /(?:located at|located in|address is|we are at|we are in|situated at|based in|at)\s+([A-Za-z0-9\u0900-\u097F#,/ -]{4,90}?)(?=\s*(?:[.;\n]|open|timing|hours|phone|mobile|service|offer|collect|$))/i
    ) || null;
  if (addrMatch?.[1] && !/^(morning|afternoon|evening|the moment)$/i.test(addrMatch[1].trim())) {
    patch.address = addrMatch[1].trim();
  }

  // 5. Operating hours extraction (only when explicit time range is spoken)
  const hours = extractHoursFromUtterance(text);
  if (hours) {
    patch.operating_hours_summary = hours;
  }

  // 6. Description extraction from natural summary clauses (never invent facts)
  const descMatch =
    text.match(/(?:we offer|we provide|we specialize in|description is|about us[: ]+)\s+([^.\n]{8,180})/i) ||
    null;
  if (descMatch?.[1]) {
    patch.description = descMatch[1].trim();
  } else if (!draft.description.trim() && text.length >= 18 && intent !== 'ready_for_review') {
    // Only synthesize concise description directly from what owner actually stated if business info is present
    if (patch.name || patch.category || /offer|service|book|order|clinic|salon|bakery|repair/i.test(lower)) {
      patch.description = text.slice(0, 220);
    }
  }

  // 7. Service price removal or correction / upsert
  const removeServiceMatch = text.match(/\bremove\s+(?:service\s+)?([A-Za-z0-9\u0900-\u097F &/-]{2,50})/i);
  if (removeServiceMatch?.[1]) {
    patch.services_remove_names!.push(removeServiceMatch[1].trim());
  }

  // Parse service clauses like "Haircut for Rs 300", "Facial - Rs 1200 (45 mins)", "Haircut price to Rs 500"
  const priceChangeMatch = text.match(
    /(?:change|update|set)\s+([A-Za-z0-9\u0900-\u097F &/-]{2,50}?)\s+(?:price|fee|cost|rate)\s+(?:to|as)\s+((?:rs\.?|inr|₹)?\s*\d+(?:,\d+)*(?:\s*(?:onwards|\/-)?)?)/i
  );
  if (priceChangeMatch) {
    const rawPrice = priceChangeMatch[2].trim();
    const normalizedPrice = /^(rs|₹|inr)/i.test(rawPrice) ? rawPrice : `Rs. ${rawPrice}`;
    patch.services_upsert!.push({
      name: priceChangeMatch[1].trim(),
      price: normalizedPrice,
    });
  } else {
    const servicePatterns = text.matchAll(
      /(?:^|[,\n;]|\band\b|\boffer\b|\bservices?(?:\s+include|\s+are)?[: ]+)\s*([A-Za-z][A-Za-z0-9 &/-]{2,40}?)\s*(?:for|at|-|:|costs?|is)?\s*(?:(rs\.?|₹|inr)\s*(\d+(?:,\d+)*)(?:\s*(?:\(?(\d+\s*(?:min|mins|minutes|hr|hour|hours))\)?))?)/gi
    );
    for (const m of servicePatterns) {
      const sName = m[1]
        .replace(/^(?:we\s+offer|services?\s+(?:are|include)|and)\s+/i, '')
        .trim();
      const amount = m[3]?.trim();
      if (sName && amount) {
        patch.services_upsert!.push({
          name: sName,
          price: `Rs. ${amount}`,
          ...(m[4] ? { duration: m[4].trim() } : {}),
        });
      }
    }
  }

  // 8. Customer request workflow & fields extraction
  const extractedFields = extractCustomerFieldLabels(text);
  const mentionsWorkflow =
    /\b(appointment|booking|order|inquiry|enquiry|consultation|callback|schedule|collect|ask customers)\b/i.test(
      lower
    );
  if (mentionsWorkflow || extractedFields.length > 0) {
    let wfName = draft.requestTypes[0]?.name || 'Service Request';
    if (/\bappointment\b/i.test(lower)) wfName = 'Appointment Booking';
    else if (/\border\b/i.test(lower)) wfName = 'Order Request';
    else if (/\bconsultation\b/i.test(lower)) wfName = 'Consultation Request';
    else if (/\bbooking\b/i.test(lower)) wfName = 'Service Booking';
    else if (/\benquiry|inquiry\b/i.test(lower)) wfName = 'Customer Inquiry';

    patch.request_types_upsert!.push({
      name: wfName,
      description: draft.requestTypes[0]?.description || `Submit a ${wfName.toLowerCase()}`,
      fields: extractedFields,
    });
  }

  // Build focused reply in detectedLang based on what's still missing after patch
  const preview = applyVoiceSetupPatch(draft, patch);
  const missing = computeMissingSetupFields(preview);

  let assistantReply = '';
  if (missing.length === 0) {
    if (detectedLang === 'hi') {
      assistantReply = `बहुत बढ़िया! मैंने "${preview.name}" की जानकारी अपडेट कर दी है। आप अभी Review & Edit पर क्लिक करके पूरी प्रोफाइल जांच सकते हैं और डेमो लॉन्च कर सकते हैं।`;
    } else if (detectedLang === 'hinglish') {
      assistantReply = `Great! Maine "${preview.name}" ki details update kar di hain. Ab aap Review & Edit par jaakar saari fields check aur confirm kar sakte hain.`;
    } else if (detectedLang === 'mr') {
      assistantReply = `छान! मी "${preview.name}" ची माहिती अपडेट केली आहे. आता तुम्ही Review & Edit वर जाऊन सर्व तपशील तपासू आणि डेमो सुरू करू शकता.`;
    } else {
      assistantReply = `Great! I have updated the setup for "${preview.name}". You can review and edit all details below, or add more services, FAQs, and hours anytime.`;
    }
  } else {
    const nextNeed = missing[0];
    if (detectedLang === 'hi') {
      assistantReply = `मैंने आपकी जानकारी सेव कर ली है। आगे बढ़ने के लिए कृपया ${nextNeed} बताएं।`;
    } else if (detectedLang === 'hinglish') {
      assistantReply = `Maine yeh details save kar li hain. Next, कृपया ${nextNeed} bata dijiye.`;
    } else if (detectedLang === 'mr') {
      assistantReply = `मी ही माहिती जतन केली आहे. पुढे जाण्यासाठी कृपया ${nextNeed} सांगा.`;
    } else {
      assistantReply = `Got it — I have saved those details. Could you also share: ${missing.slice(0, 2).join(' and ')}?`;
    }
  }

  return {
    intent,
    detected_language: detectedLang,
    business_patch: patch,
    assistant_reply: assistantReply,
  };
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
      const idx = next.services.findIndex((s) => s.name.trim().toLowerCase() === sName.toLowerCase());
      if (idx >= 0) {
        const existing = next.services[idx];
        next.services[idx] = {
          ...existing,
          description: sPatch.description?.trim() || existing.description,
          duration: sPatch.duration?.trim() || existing.duration,
          price: sPatch.price?.trim() || existing.price,
          keywords:
            Array.isArray(sPatch.keywords) && sPatch.keywords.length > 0
              ? Array.from(new Set([...existing.keywords, ...sPatch.keywords.map((k) => k.trim()).filter(Boolean)]))
              : existing.keywords,
        };
      } else {
        const words = sName.toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
        next.services.push({
          id: uid('srv'),
          name: sName,
          description: sPatch.description?.trim() || '',
          duration: sPatch.duration?.trim() || '',
          price: sPatch.price?.trim() || '',
          keywords:
            Array.isArray(sPatch.keywords) && sPatch.keywords.length > 0
              ? sPatch.keywords.map((k) => k.trim()).filter(Boolean)
              : words,
        });
      }
    }
  }

  if (Array.isArray(patch.faqs_upsert)) {
    for (const fPatch of patch.faqs_upsert) {
      const q = (fPatch.question || '').trim();
      const a = (fPatch.answer || '').trim();
      if (!q || !a) continue;
      const idx = next.faqs.findIndex((f) => f.question.trim().toLowerCase() === q.toLowerCase());
      const item: FaqItem = {
        id: idx >= 0 ? next.faqs[idx].id : uid('faq'),
        question: q,
        answer: a,
        keywords:
          Array.isArray(fPatch.keywords) && fPatch.keywords.length > 0
            ? fPatch.keywords.map((k) => k.trim()).filter(Boolean)
            : q.toLowerCase().split(/\s+/).filter((w) => w.length >= 3),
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
      const targetIdx = existingIdx >= 0 ? existingIdx : next.requestTypes.length === 1 && next.requestTypes.length > 0 && /request/i.test(next.requestTypes[0].name) ? 0 : -1;

      const builtFields: RequestFieldConfig[] = Array.isArray(rtPatch.fields)
        ? rtPatch.fields
            .filter((f) => f && f.label && f.label.trim())
            .map((f) => buildFieldConfigFromLabel(f, next.services))
        : [];

      if (targetIdx >= 0) {
        const existingRt = next.requestTypes[targetIdx];
        const mergedFields = [...existingRt.fields];
        for (const nf of builtFields) {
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
          fields: builtFields,
        };
        next.requestTypes.push(newRt);
      }
    }
  }

  // Keep any select service field synced with services list if options were empty
  if (next.services.length > 0) {
    next.requestTypes = next.requestTypes.map((rt) => ({
      ...rt,
      fields: rt.fields.map((f) =>
        f.key === 'service_name' && f.type === 'select'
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

export async function interpretVoiceSetupWithSarvam(
  workspace: DemoWorkspace,
  ownerUtterance: string
): Promise<VoiceSetupInterpretation> {
  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    return interpretVoiceSetupDeterministically(workspace, ownerUtterance);
  }

  const systemPrompt = [
    'You are BoloDesk’s guided voice business setup assistant helping an owner configure a NEW temporary business front-desk.',
    'Extract structured business configuration details from the owner’s utterance.',
    'STRICT RULES:',
    '1. NEVER invent prices, durations, operating hours, phone numbers, addresses, FAQs, or sample clinic/dental defaults.',
    '2. Set fields in business_patch to null or [] unless the owner explicitly mentioned or corrected them in this turn.',
    '3. Preserve all existing draft details unless the owner asks to correct or remove something.',
    '4. For spoken phone prompts or customer fields, NEVER mention digit counts like "10-digit".',
    '5. Respond warmly in assistant_reply in the owner’s language (use feminine Hindi/Hinglish grammar when speaking Hindi or Hinglish). If key info is still missing (Business Name, Description, at least 1 Service, or what customer fields to collect), ask concisely for the next missing items.',
    '6. Output strict JSON matching the schema.',
  ].join('\n');

  const userPrompt = JSON.stringify({
    setupLanguage: workspace.setupLanguage,
    currentDraft: workspace.draftBusiness,
    missingFields: computeMissingSetupFields(workspace.draftBusiness),
    recentSetupMessages: workspace.setupMessages.slice(-6),
    ownerUtterance,
  });

  try {
    const response = await fetch(SARVAM_CHAT_COMPLETIONS_ENDPOINT, {
      method: 'POST',
      headers: {
        'api-subscription-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: SARVAM_INTERPRETER_MODEL,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.1,
        max_tokens: 2048,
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

    if (!response.ok) {
      return interpretVoiceSetupDeterministically(workspace, ownerUtterance);
    }

    const payload = (await response.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    } | null;
    const rawContent = payload?.choices?.[0]?.message?.content;
    if (typeof rawContent !== 'string' || !rawContent.trim()) {
      return interpretVoiceSetupDeterministically(workspace, ownerUtterance);
    }

    const unfenced = rawContent
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const parsed = JSON.parse(unfenced) as VoiceSetupInterpretation;
    if (!parsed || typeof parsed !== 'object' || !parsed.business_patch || typeof parsed.assistant_reply !== 'string') {
      return interpretVoiceSetupDeterministically(workspace, ownerUtterance);
    }
    return parsed;
  } catch {
    return interpretVoiceSetupDeterministically(workspace, ownerUtterance);
  }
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
