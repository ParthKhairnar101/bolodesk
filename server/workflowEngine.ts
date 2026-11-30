import crypto from 'node:crypto';
import type {
  BusinessConfig,
  ChatMessage,
  ConversationSession,
  RequestFieldConfig,
  RequestTypeConfig,
  ServiceRequestRecord,
  SupportedLanguage,
} from './types.ts';

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

const HINGLISH_MARKERS = new Set([
  'kya', 'hai', 'hain', 'kab', 'khula', 'band', 'chahiye', 'karna', 'karo',
  'karni', 'karwana', 'karwani', 'batao', 'bataiye', 'bataye', 'bhejo', 'bhej',
  'kitna', 'kitne', 'kahan', 'kidhar', 'haan', 'han', 'nahi', 'nai', 'mat',
  'kal', 'aaj', 'subah', 'shaam', 'dopahar', 'madad', 'baat', 'insaan',
  'naam', 'mera', 'meri', 'apna', 'mujhko', 'mujhe', 'theek', 'acha', 'accha',
  'paisa', 'paise', 'kharcha', 'samay', 'baje', 'rehne', 'chhodo', 'dikhaana',
  'daant', 'dard', 'sujan', 'khoon', 'milna', 'aana', 'kaunsa', 'kaunsi',
  'kaise', 'kyun', 'kripya', 'namaste', 'shukriya', 'dhanyawad', 'sirf',
  'gaya', 'gayi', 'hua', 'hui', 'abhi', 'raha', 'rahi',
]);

const CONFIRM_WORDS = [
  'yes', 'yeah', 'yep', 'confirm', 'submit', 'ok', 'okay', 'sure', 'proceed',
  'go ahead', 'haan', 'han', 'ji', 'ji haan', 'theek hai', 'kar do', 'kardo',
  'bhej do', 'submit karo', 'हाँ', 'जी', 'जी हाँ', 'ठीक है', 'कन्फर्म', 'सबमिट', 'भेज दो',
];

const CANCEL_WORDS = [
  'no', 'cancel', 'stop', 'abort', 'nevermind', 'never mind', 'nahi', 'mat karo', 'ruko',
  'band karo', 'नहीं', 'रद्द', 'रुको', 'मत करो',
];

const EXPLICIT_CANCEL_PHRASES = [
  'cancel request', 'cancel booking', 'cancel appointment', 'cancel this', 'cancel draft',
  'cancel', 'stop', 'abort', 'nevermind', 'never mind', 'mat karo', 'band karo', 'ruko',
  'request cancel', 'booking cancel', 'रद्द करें', 'रद्द करो', 'रद्द', 'मत करो', 'बंद करो', 'रुको',
];

const EXPLICIT_SKIP_WORDS = [
  'skip', 'skip it', 'skip this', 'skip for now', 'pass', 'leave it', 'leave blank',
  'rehne do', 'rehne dijiye', 'rehne de', 'chhodo', 'chhod do', 'chhod dijiye',
  'skip karo', 'skip kijiye', 'aage badho', 'aage badhein',
  'छोड़ें', 'छोड़ो', 'छोड़ दो', 'छोड़ दीजिए', 'रहने दें', 'रहने दो', 'रहने दीजिए',
  'स्किप', 'स्किप करें', 'स्किप करो', 'आगे बढ़ें', 'आगे बढ़ो',
];

export function detectLanguageFromText(
  text: string,
  fallback: SupportedLanguage,
  supported: SupportedLanguage[]
): SupportedLanguage {
  const trimmed = text.trim();
  if (!trimmed) return fallback;

  // Devanagari script -> check if code-mixed with Latin words (Saaras codemix output) or pure Hindi
  if (/[\u0900-\u097F]/.test(trimmed)) {
    const latinWords = trimmed
      .toLowerCase()
      .replace(/[^a-z\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2);
    if (latinWords.length >= 1 && supported.includes('hinglish')) {
      return 'hinglish';
    }
    if (supported.includes('hi')) return 'hi';
    if (supported.includes('hinglish')) return 'hinglish';
    return supported[0] ?? 'en';
  }

  // Tokenize Latin words to check Hinglish markers
  const words = trimmed
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  // Neutral inputs (just digits/phone/short proper noun) keep existing language
  if (words.length === 0) {
    return fallback;
  }

  let hinglishHits = 0;
  for (const w of words) {
    if (HINGLISH_MARKERS.has(w)) {
      hinglishHits += 1;
    }
  }

  if (hinglishHits >= 1) {
    if (supported.includes('hinglish')) return 'hinglish';
    if (supported.includes('hi')) return 'hi';
    return supported[0] ?? 'en';
  }

  // If message has clear English words (>= 2 words and no Hinglish markers), shift to English if supported
  const englishCues = new Set([
    'hello', 'hi', 'hey', 'what', 'when', 'where', 'which', 'how', 'much',
    'book', 'appointment', 'need', 'want', 'would', 'like', 'please', 'thanks',
    'thank', 'hours', 'open', 'close', 'price', 'cost', 'fee', 'fees',
    'service', 'services', 'morning', 'afternoon', 'evening', 'tomorrow',
    'today', 'yes', 'confirm', 'cancel', 'talk', 'human', 'staff',
  ]);
  const englishHits = words.filter((w) => englishCues.has(w)).length;
  if (englishHits >= 1 && supported.includes('en')) {
    return 'en';
  }

  return supported.includes(fallback) ? fallback : (supported[0] ?? 'en');
}

export function createInitialGreeting(
  business: BusinessConfig,
  language: SupportedLanguage
): string {
  const firstReq = business.requestTypes[0]?.name || 'service request';
  if (language === 'hi') {
    return `नमस्ते! ${business.name} में आपका स्वागत है। मैं आपकी सेवा, समय, शुल्क से जुड़े सवालों के जवाब दे सकती हूँ या "${firstReq}" दर्ज करने में मदद कर सकती हूँ। बताइए, मैं आपकी क्या सहायता करूँ?`;
  }
  if (language === 'hinglish') {
    return `Namaste! ${business.name} ke front desk par aapka swagat hai. Aap timings, services, ya fees pooch sakte hain, ya "${firstReq}" book kar sakte hain. Batayein, aaj main aapki kya madad karoon?`;
  }
  return `Welcome to ${business.name}. I can answer questions about our services, hours, or fees, and help you submit a request such as ${firstReq}. How can I help you today?`;
}

export function createLanguageSwitchMessage(
  business: BusinessConfig,
  language: SupportedLanguage,
  session: ConversationSession
): string {
  const activeReq = session.activeRequestTypeId
    ? business.requestTypes.find((r) => r.id === session.activeRequestTypeId)
    : null;
  const pendingField =
    activeReq && session.pendingFieldKey
      ? activeReq.fields.find((f) => f.key === session.pendingFieldKey)
      : null;

  if (language === 'hi') {
    const base = 'ठीक है, अब हम हिन्दी में बात करेंगे।';
    if (pendingField) {
      return `${base} ${getFieldPrompt(pendingField, 'hi')}`;
    }
    if (session.state === 'awaiting_confirmation' && activeReq) {
      return `${base}\n\n${buildConfirmationText(activeReq, session.collectedData, 'hi')}`;
    }
    return `${base} बताइए, मैं आपकी क्या मदद कर सकती हूँ?`;
  }

  if (language === 'hinglish') {
    const base = 'Bilkul, ab hum Hinglish mein baat karenge.';
    if (pendingField) {
      return `${base} ${getFieldPrompt(pendingField, 'hinglish')}`;
    }
    if (session.state === 'awaiting_confirmation' && activeReq) {
      return `${base}\n\n${buildConfirmationText(activeReq, session.collectedData, 'hinglish')}`;
    }
    return `${base} Batayein, main aapki kya help kar sakti hoon?`;
  }

  const base = 'Sure, I have switched to English.';
  if (pendingField) {
    return `${base} ${getFieldPrompt(pendingField, 'en')}`;
  }
  if (session.state === 'awaiting_confirmation' && activeReq) {
    return `${base}\n\n${buildConfirmationText(activeReq, session.collectedData, 'en')}`;
  }
  return `${base} How can I assist you?`;
}

export function getFieldPrompt(field: RequestFieldConfig, lang: SupportedLanguage): string {
  if (lang === 'hi') {
    return field.promptHi?.trim() || `कृपया ${field.label} बताएं।`;
  }
  if (lang === 'hinglish') {
    return field.promptHinglish?.trim() || `Please ${field.label} bata dijiye.`;
  }
  return field.promptEn?.trim() || `Please provide ${field.label}.`;
}

function normalizeText(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsKeyword(normText: string, rawKeyword: string): boolean {
  const kw = normalizeText(rawKeyword);
  if (!kw) return false;
  if (/^[a-z0-9\s-]+$/i.test(kw)) {
    const pattern = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(kw)}(?:$|[^a-z0-9])`, 'i');
    return pattern.test(normText);
  }
  return normText.includes(kw);
}

function matchesAnyPhrase(text: string, phrases: string[]): string | null {
  const norm = normalizeText(text);
  for (const phrase of phrases) {
    if (containsKeyword(norm, phrase)) {
      return phrase;
    }
  }
  return null;
}

function isAffirmative(text: string): boolean {
  const norm = normalizeText(text).replace(/[,\s.!?।'"`]+/g, ' ').trim();
  if (!norm) return false;
  if (/\b(?:no|not|nahi|nahin|nai|mat)\b/i.test(norm) || /(?:नहीं|मत)/.test(norm)) {
    return false;
  }
  return CONFIRM_WORDS.some((w) => {
    const nw = normalizeText(w);
    return norm === nw || norm.startsWith(`${nw} `) || norm.endsWith(` ${nw}`) || norm.includes(` ${nw} `);
  });
}

function isExplicitCancellation(text: string): boolean {
  const norm = normalizeText(text);
  if (!norm) return false;
  return EXPLICIT_CANCEL_PHRASES.some((phrase) => {
    const np = normalizeText(phrase);
    return norm === np || norm.startsWith(`${np} `) || norm.endsWith(` ${np}`) || norm.includes(` ${np} `);
  });
}

function cleanPhraseForComparison(text: string): string {
  return normalizeText(text)
    .replace(/^[,\s.!?।;:'"‘’“”()\-]+|[,\s.!?।;:'"‘’“”()\-]+$/gu, '')
    .replace(/[,\s.!?।;:'"‘’“”()\-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isExplicitSkip(text: string): boolean {
  let cleaned = cleanPhraseForComparison(text);
  if (!cleaned) return false;
  cleaned = cleaned
    .replace(/^(?:(?:ok|okay|haan|han|ji|yes|just|please|kindly|जी|हाँ|कृपया)\s+)+/iu, '')
    .replace(/(?:\s+(?:please|kindly|for now|जी|कृपया))+$/iu, '')
    .trim();
  if (!cleaned) return false;
  return EXPLICIT_SKIP_WORDS.some((w) => cleaned === normalizeText(w));
}

const QUESTION_INQUIRY_CUES = new Set([
  'what', 'when', 'where', 'which', 'how', 'who',
  'timing', 'timings', 'hours', 'schedule', 'open', 'close', 'closed',
  'fee', 'fees', 'price', 'prices', 'cost', 'charge', 'charges', 'rate', 'rates',
  'parking', 'address', 'location', 'payment', 'upi', 'gpay', 'phonepe', 'insurance', 'walkin', 'walk-in',
  'kya', 'kab', 'kahan', 'kidhar', 'kitna', 'kitne', 'kitni', 'kaise', 'kaun',
  'batao', 'bataiye', 'bataye', 'samay', 'khula', 'band', 'paisa', 'paise', 'kharcha',
  'क्या', 'कब', 'कहाँ', 'कहां', 'कितना', 'कितने', 'कितनी', 'कैसे', 'कौन',
  'बताओ', 'बताइए', 'बताएं', 'समय', 'खुला', 'बंद', 'शुल्क', 'फीस', 'परामर्श', 'कंसल्टेशन',
  'कीमत', 'दाम', 'चार्ज', 'चार्जेस', 'पता', 'पार्किंग',
]);

const QUESTION_PHRASE_CUES = [
  'do you', 'does your', 'are you', 'is there', 'can i', 'could i', 'tell me',
  'hai kya', 'hain kya', 'hota hai', 'milta hai', 'chalta hai', 'aa sakte',
  'होता है', 'मिलता है', 'आ सकते', 'कितने बजे', 'कब खुलता', 'कब बंद',
];

function looksLikeQuestionOrInfoInquiry(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.includes('?') || trimmed.includes('？')) {
    return true;
  }
  const norm = normalizeText(trimmed);
  if (QUESTION_PHRASE_CUES.some((p) => norm.includes(p))) {
    return true;
  }
  const tokens = norm.split(/[\s,.;:!'"()\-/]+/).filter(Boolean);
  return tokens.some((t) => QUESTION_INQUIRY_CUES.has(t));
}

function isOptionalNegativeOrSkip(text: string): boolean {
  if (isExplicitSkip(text)) {
    return true;
  }
  if (looksLikeQuestionOrInfoInquiry(text)) {
    return false;
  }
  const norm = cleanPhraseForComparison(text);
  if (!norm) return false;

  const exactNegativeOrSkip = new Set([
    'no', 'none', 'na', 'n/a', 'nothing', 'nothing else', 'nothing to add', 'nope',
    'no thanks', 'no thank you', 'no symptoms', 'no symptom', 'no notes', 'no note',
    'no problem', 'no pain', 'nahi', 'nahi hai', 'nahin', 'nai', 'koi nahi', 'kuch nahi',
    'koi problem nahi', 'koi dikkat nahi', 'koi dard nahi', 'bas itna hi',
    'नहीं', 'नहीं है', 'कुछ नहीं', 'कोई नहीं', 'कोई समस्या नहीं', 'कोई दर्द नहीं',
  ]);
  if (exactNegativeOrSkip.has(norm)) {
    return true;
  }

  // Phrases like "नहीं बस teeth cleaning का ही appointment करना है", "nahi bas...", "no just..."
  const leadingNegativePrefixes = [
    'no ', 'nope ', 'nothing ', 'none ',
    'nahi ', 'nahin ', 'nai ',
    'नहीं ',
  ];
  return leadingNegativePrefixes.some((p) => norm.startsWith(p));
}

export function extractPhone(text: string): string | null {
  if (!text) return null;

  // Match standalone Indian 10-digit mobile numbers starting with 6-9,
  // with optional +91 or 91 prefix. Never truncate longer digit sequences
  // or concatenate unrelated numeric fragments.
  const phoneRegex =
    /(?<![\d+])(?:\+?91[\s-]?)?(?:([6-9]\d{9})|([6-9]\d{4})[\s-]([0-9]{5})|([6-9]\d{2})[\s-]([0-9]{3})[\s-]([0-9]{4}))(?![\d-])(?![\s-]\d)/g;

  let match: RegExpExecArray | null;
  while ((match = phoneRegex.exec(text)) !== null) {
    // Reject if preceded by a non-91 country code like "+1 9876543210"
    const prefixStart = Math.max(0, match.index - 6);
    const before = text.slice(prefixStart, match.index);
    if (/\+\d{1,3}[\s-]?$/.test(before)) {
      continue;
    }

    const digits = (match[1] || `${match[2] || ''}${match[3] || ''}${match[4] || ''}${match[5] || ''}${match[6] || ''}`).replace(/\D/g, '');
    if (/^[6-9]\d{9}$/.test(digits)) {
      return digits;
    }
  }

  return null;
}

export function normalizePatientName(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';

  // Remove only recognized self-introduction prefixes while preserving actual name casing/script.
  const prefixPatterns: Array<{ re: RegExp; indicTrailingAux: boolean }> = [
    // Gurmukhi
    { re: /^(?:ਸੋ\s+ਮੈਂ|ਮੇਰਾ\s+ਨਾਮ|ਮੈਂ)(?=[\s,:;\-–—]|$)/u, indicTrailingAux: true },
    // Devanagari
    { re: /^(?:(?:तो|सो|नमस्ते)\s+)?(?:मेरा\s+नाम|मैं)(?=[\s,:;\-–—]|$)/u, indicTrailingAux: true },
    // Hinglish
    { re: /^(?:(?:so|toh|namaste)\s+)?(?:mera\s+naam|main)(?=[\s,:;\-–—]|$)/i, indicTrailingAux: true },
    // English
    { re: /^(?:(?:so|well|hi|hello)[,\s]+)?(?:my\s+name\s+is|this\s+is|i['’]?m|i\s+am)(?=[\s,:;\-–—]|$)/i, indicTrailingAux: false },
  ];

  let matchedPrefix = false;
  let indicTrailingAux = false;
  let cleaned = trimmed;

  for (const { re, indicTrailingAux: allowTrailingAux } of prefixPatterns) {
    const m = cleaned.match(re);
    if (m) {
      matchedPrefix = true;
      indicTrailingAux = allowTrailingAux;
      cleaned = cleaned.slice(m[0].length);
      break;
    }
  }

  // Strip trailing contact/phone clauses (e.g., "and my mobile number is 9587643210") without touching legitimate names
  const contactClausePatterns: RegExp[] = [
    /(?:[,;.\-–—]*\s*(?:\b(?:and|aur)\b|&)\s+|\s*[,;.\-–—]+\s*|\s+)(?:(?:my|mera|meri|apna|the)\s+)?(?:mobile|phone|contact|whatsapp|cell)\s*(?:no\.?|number|num)?\s*(?:is|hai|:|=)?\s*(?:\+?91[\s-]?)?(?:[6-9]\d{4,}|\+?\d[\d\s\-]{6,})(?:\s+(?:hai|hain|hoon|hu|है|हूँ|हूं))?[\s.!?,।]*$/iu,
    /(?:[,;.\-–—]*\s*(?:\b(?:and|aur)\b|&)\s+|\s*[,;.\-–—]+\s*|\s+)(?:(?:my|mera|meri|apna|the)\s+)(?:no\.?|number|num)\s*(?:is|hai|:|=)?\s*(?:\+?91[\s-]?)?(?:[6-9]\d{4,}|\+?\d[\d\s\-]{6,})(?:\s+(?:hai|hain|hoon|hu|है|हूँ|हूं))?[\s.!?,।]*$/iu,
    /(?:[,;.\-–—]*\s*(?:\b(?:and|aur)\b|&)\s+|\s*[,;.\-–—]+\s*)(?:no\.?|number|num)\s*(?:is|hai|:|=)\s*(?:\+?91[\s-]?)?(?:[6-9]\d{4,}|\+?\d[\d\s\-]{6,})(?:\s+(?:hai|hain|hoon|hu|है|हूँ|हूं))?[\s.!?,।]*$/iu,
    /(?:[,;.\-–—]*\s*(?:\b(?:and|aur)\b|&)\s+|\s*[,;.\-–—]+\s*|\s+)(?:call|reach|contact)\s+me\s+(?:at|on)\s+.*$/iu,
    /(?:[,;.\-–—]*\s*(?:और|तथा)\s+|\s*[,;.\-–—]+\s*|\s+)(?:(?:मेरा|मेरी|अपना)\s+)?(?:मोबाइल|फ़ोन|फोन|संपर्क|व्हाट्सएप)\s*(?:नंबर|नं\.?|संख्या)?\s*(?:है|:|=)?\s*(?:\+?91[\s-]?)?(?:[6-9]\d{4,}|\+?\d[\d\s\-]{6,})(?:\s+(?:hai|hain|hoon|hu|है|हूँ|हूं))?[\s.!?,।]*$/iu,
    /(?:[,;.\-–—]*\s*(?:और|तथा)\s+|\s*[,;.\-–—]+\s*|\s+)(?:(?:मेरा|मेरी|अपना)\s+)(?:नंबर|नं\.?|संख्या)\s*(?:है|:|=)?\s*(?:\+?91[\s-]?)?(?:[6-9]\d{4,}|\+?\d[\d\s\-]{6,})(?:\s+(?:hai|hain|hoon|hu|है|हूँ|हूं))?[\s.!?,।]*$/iu,
    /(?:^|[,;.\-–—\s]+)(?:\+?91[\s-]?)?(?:[6-9]\d{9}|[6-9]\d{4}[\s-]\d{5}|[6-9]\d{2}[\s-]\d{3}[\s-]\d{4})[\s.!?,।]*$/u,
  ];

  let strippedContactClause = false;
  for (const clauseRe of contactClausePatterns) {
    const nextCleaned = cleaned.replace(clauseRe, '').trim();
    if (nextCleaned !== cleaned.trim()) {
      cleaned = nextCleaned;
      strippedContactClause = true;
    }
  }

  if (!matchedPrefix && !strippedContactClause) {
    return trimmed;
  }

  // Trim leading/trailing punctuation and whitespace added by speech recognition
  cleaned = cleaned
    .replace(/^[\s,:;\-–—"'‘’“”।.!?]+/u, '')
    .replace(/[\s,:;\-–—"'‘’“”।.!?]+$/u, '')
    .trim();

  if ((indicTrailingAux || strippedContactClause) && cleaned) {
    cleaned = cleaned
      .replace(/\s+(?:hai|hain|hoon|hu|है|हूँ|हूं|ਹੈ|ਹਾਂ)$/iu, '')
      .replace(/[\s,:;\-–—"'‘’“”।.!?]+$/u, '')
      .trim();
  }

  return cleaned;
}

function hasNegatedRelativeDate(text: string): boolean {
  const norm = normalizeText(text);
  if (!norm) return false;
  return (
    /\b(?:not|no|don'?t|do\s+not|can'?t|cannot|won'?t|except|other\s+than)\s+(?:for\s+)?(?:today|tomorrow|tmrw|tmr|kal|aaj)\b/i.test(norm) ||
    /\b(?:today|tomorrow|tmrw|tmr|kal|aaj)\s+(?:nahi|nahin|nai|mat|not)\b/i.test(norm) ||
    /(?:नहीं|मत)\s*(?:कल|आज)|(?:कल|आज)\s*(?:नहीं|मत)/u.test(norm)
  );
}

export function normalizeDateAnswer(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';

  const stripped = trimmed
    .replace(/^[,\s.!?।'"`]+|[,\s.!?।'"`]+$/gu, '')
    .trim();
  const lower = stripped.toLowerCase();

  if (hasNegatedRelativeDate(stripped)) {
    return stripped || trimmed;
  }

  // Do not coerce "day after tomorrow" or explicit calendar dates / weekdays
  const hasExplicitCalendarDate =
    /\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b|\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.test(lower) ||
    /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|somwar|mangalwar|budhwar|guruwar|shukrawar|shaniwar)\b/i.test(lower);

  if (hasExplicitCalendarDate || /\bday\s+after\s+tomorrow\b/i.test(lower)) {
    return stripped || trimmed;
  }

  const hasTomorrowToken =
    /\b(?:tomorrow|tmrw|tmr|kal)\b/i.test(lower) ||
    /(?:^|[\s,.;:!?()'"`\-])कल(?=$|[\s,.;:!?()'"`\-।])/u.test(stripped);
  const hasTodayToken =
    /\b(?:today|aaj)\b/i.test(lower) ||
    /(?:^|[\s,.;:!?()'"`\-])आज(?=$|[\s,.;:!?()'"`\-।])/u.test(stripped);

  if (hasTomorrowToken && !hasTodayToken) {
    return 'Tomorrow';
  }
  if (hasTodayToken && !hasTomorrowToken) {
    return 'Today';
  }

  return stripped || trimmed;
}

function matchSelectOption(text: string, options: string[]): string | null {
  const norm = normalizeText(text).replace(/^[,\s.।!]+|[,\s.।!]+$/g, '');
  if (!norm || options.length === 0) return null;

  // Special-case unambiguous Yes / No handling when those options exist
  const yesOption = options.find((o) => normalizeText(o) === 'yes');
  const noOption = options.find((o) => normalizeText(o) === 'no');
  if (yesOption || noOption) {
    const cleanNegExact = new Set([
      'no', 'nope', 'nahi', 'nahi hai', 'nahin', 'nahin hai', 'nai', 'ji nahi', 'nahi ji',
      'नहीं', 'नहीं है', 'जी नहीं', 'नहीं जी', 'नही', 'नही है',
    ]);
    if (noOption && (cleanNegExact.has(norm) || /^(?:no|nahi|nahin|नहीं)(?:[\s,]+|$)/.test(norm))) {
      return noOption;
    }
    const cleanPosExact = new Set([
      'yes', 'yeah', 'yep', 'haan', 'han', 'ji', 'ji haan', 'haan ji', 'हाँ', 'जी', 'जी हाँ', 'हाँ जी',
    ]);
    if (yesOption && (cleanPosExact.has(norm) || /^(?:yes|haan|han|हाँ)(?:[\s,]+|$)/.test(norm))) {
      return yesOption;
    }
  }

  // Exact match or full-option mention; only match shorter input against option if it is a whole non-numeric word >= 4 chars
  for (const opt of options) {
    const nOpt = normalizeText(opt);
    if (
      norm === nOpt ||
      norm.includes(nOpt) ||
      (norm.length >= 4 && !/^\d+$/.test(norm) && containsKeyword(nOpt, norm))
    ) {
      return opt;
    }
  }

  // Token overlap (handles "cleaning" -> "Teeth Cleaning & Polishing", "morning" -> "Morning (9:30 AM - 1:00 PM)")
  const words = norm.split(/[\s,.;:!'"()\-/]+/).filter((w) => w.length >= 2);
  let bestOpt: string | null = null;
  let bestScore = 0;

  // Hindi/Hinglish time/service aliases (avoid ambiguous 'am'/'pm'/'ji'/'पहली' false positives)
  const aliasMap: Record<string, string[]> = {
    morning: ['subah', 'सुबह', 'savere', 'सवेरे'],
    afternoon: ['dopahar', 'दोपहर', 'lunch'],
    evening: ['shaam', 'शाम', 'raat', 'रात', 'night'],
    yes: ['haan', 'han', 'हाँ'],
    no: ['nahi', 'nahin', 'nai', 'नहीं'],
    cleaning: ['safai', 'clean', 'scaling', 'polish'],
    consultation: ['checkup', 'check-up', 'doctor', 'dikhaana'],
    root: ['rct', 'cavity', 'keeda'],
    rvg: ['xray', 'x-ray', 'scan'],
  };

  for (const opt of options) {
    // Ignore numeric tokens (e.g. "9", "30", "1", "00") and "am"/"pm" from fuzzy overlap
    // so phone numbers like "9876543210" or phrases like "I am Rohan" never match time slots.
    const optTokens = normalizeText(opt)
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !/^\d+$/.test(t) && t !== 'am' && t !== 'pm');
    let score = 0;
    for (const w of words) {
      const matchedOptToken = optTokens.some(
        (ot) => w === ot || (w.length >= 4 && ot.length >= 4 && (ot.startsWith(w) || w.startsWith(ot)))
      );
      if (matchedOptToken) {
        score += 2;
      }
      for (const [canon, aliases] of Object.entries(aliasMap)) {
        if (optTokens.includes(canon) && aliases.includes(w)) {
          score += 2;
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestOpt = opt;
    }
  }

  return bestScore >= 2 ? bestOpt : null;
}

function prefillFieldsFromMessage(
  text: string,
  requestType: RequestTypeConfig,
  collected: Record<string, string>,
  options?: { excludeBooleanSelectExceptKey?: string | null }
): Record<string, string> {
  const next = { ...collected };

  for (const field of requestType.fields) {
    if (next[field.key]) continue;

    if (field.type === 'phone') {
      const phone = extractPhone(text);
      if (phone) next[field.key] = phone;
    } else if (field.type === 'select' && field.options.length > 0) {
      const isBooleanYesNo =
        field.options.length === 2 &&
        field.options.some((o) => normalizeText(o) === 'yes') &&
        field.options.some((o) => normalizeText(o) === 'no');
      if (
        isBooleanYesNo &&
        options?.excludeBooleanSelectExceptKey !== undefined &&
        options.excludeBooleanSelectExceptKey !== field.key
      ) {
        continue;
      }
      const matched = matchSelectOption(text, field.options);
      if (matched) next[field.key] = matched;
    } else if (field.type === 'date') {
      const normalizedRel = normalizeDateAnswer(text);
      if (normalizedRel === 'Tomorrow' || normalizedRel === 'Today') {
        next[field.key] = normalizedRel;
      } else {
        const allowRelative = !hasNegatedRelativeDate(text) && !/\bday\s+after\s+tomorrow\b/i.test(text);
        const dateMatch = text.match(
          allowRelative
            ? /(?:\b(today|tomorrow|kal|aaj|monday|tuesday|wednesday|thursday|friday|saturday|sunday|somwar|mangalwar|budhwar|guruwar|shukrawar|shaniwar|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b|(?:^|[\s,.;:!?()'"`\-])(कल|आज)(?=$|[\s,.;:!?()'"`\-।]))/iu
            : /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|somwar|mangalwar|budhwar|guruwar|shukrawar|shaniwar|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b/iu
        );
        if (dateMatch) {
          const raw = (dateMatch[1] || dateMatch[2] || '').trim();
          const lower = raw.toLowerCase();
          if (lower === 'kal' || raw === 'कल' || lower === 'tomorrow') next[field.key] = 'Tomorrow';
          else if (lower === 'aaj' || raw === 'आज' || lower === 'today') next[field.key] = 'Today';
          else if (/^\d/.test(raw)) next[field.key] = raw;
          else if (raw) next[field.key] = raw.charAt(0).toUpperCase() + raw.slice(1);
        }
      }
    } else if (field.type === 'time') {
      const timeMatch = text.match(
        /\b((?:1[0-2]|0?[1-9])(?::[0-5]\d)?\s*(?:am|pm)|(?:[01]?\d|2[0-3]):[0-5]\d)\b/i
      );
      if (timeMatch) {
        next[field.key] = timeMatch[1].replace(/\s+/g, ' ').trim().toUpperCase();
      }
    }
  }

  return next;
}

export function findNextPendingField(
  requestType: RequestTypeConfig,
  collected: Record<string, string>,
  askedOptionalKeys: string[]
): RequestFieldConfig | null {
  for (const field of requestType.fields) {
    if (field.required && !collected[field.key]) {
      return field;
    }
  }
  for (const field of requestType.fields) {
    if (!field.required && !collected[field.key] && !askedOptionalKeys.includes(field.key)) {
      return field;
    }
  }
  return null;
}

export function buildConfirmationText(
  requestType: RequestTypeConfig,
  collected: Record<string, string>,
  lang: SupportedLanguage
): string {
  const lines = requestType.fields
    .filter((f) => collected[f.key])
    .map((f) => `• ${f.label}: ${collected[f.key]}`);

  const summary = lines.join('\n');

  if (lang === 'hi') {
    return `कृपया अपने "${requestType.confirmationLabel || requestType.name}" का विवरण जांच लें:\n${summary}\n\nक्या मैं यह अनुरोध सबमिट कर दूँ? (पुष्टि के लिए "हाँ" लिखें या नीचे Confirm बटन दबाएं।)`;
  }
  if (lang === 'hinglish') {
    return `Apne "${requestType.confirmationLabel || requestType.name}" ki details check kar lijiye:\n${summary}\n\nKya main yeh request submit kar doon? (Confirm karne ke liye "Haan" likhein ya Confirm button dabayein.)`;
  }
  return `Please review your ${requestType.confirmationLabel || requestType.name} details:\n${summary}\n\nShould I submit this request now? (Reply "Yes" to confirm, or use the Confirm button.)`;
}

const GENERIC_WORKFLOW_FAQ_WORDS = new Set([
  'appointment', 'booking', 'book', 'service', 'services', 'cleaning', 'checkup',
]);

const PRICING_INQUIRY_KEYWORDS = [
  'fee', 'fees', 'price', 'prices', 'pricing', 'cost', 'costs', 'charge', 'charges',
  'rate', 'rates', 'tariff', 'amount', 'expense', 'estimate', 'rupees',
  'kitna', 'kitne', 'kitni', 'paisa', 'paise', 'kharcha', 'daam', 'dam',
  'फीस', 'शुल्क', 'कीमत', 'दाम', 'खर्च', 'खर्चा', 'चार्ज', 'चार्जेस',
  'कितना', 'कितने', 'कितनी', 'पैसे', 'रुपये',
];

const FAQ_CONCEPT_ALIASES: Array<{ faqTokens: string[]; queryAliases: string[] }> = [
  {
    faqTokens: ['fee', 'fees', 'price', 'cost', 'charge', 'charges', 'rupees'],
    queryAliases: [
      'fee', 'fees', 'price', 'cost', 'charge', 'charges', 'rate', 'rates',
      'kitna', 'kitne', 'kitni', 'paisa', 'paise', 'kharcha', 'daam',
      'शुल्क', 'फीस', 'कीमत', 'दाम', 'खर्च', 'खर्चा', 'चार्ज', 'चार्जेस',
      'कितना', 'कितने', 'कितनी', 'पैसे', 'रुपये', 'डॉक्टर फीस',
    ],
  },
  {
    faqTokens: ['consultation', 'doctor'],
    queryAliases: [
      'consultation', 'consult', 'checkup', 'check-up',
      'परामर्श', 'कंसल्टेशन', 'कंसल्ट', 'डॉक्टर', 'जांच', 'जाँच',
    ],
  },
  {
    faqTokens: ['walk-in', 'walkin'],
    queryAliases: ['walk-in', 'walkin', 'direct', 'वॉक-इन', 'वॉक इन', 'सीधे', 'बिना अपॉइंटमेंट'],
  },
  {
    faqTokens: ['payment', 'upi', 'pay', 'cash', 'card'],
    queryAliases: ['payment', 'pay', 'upi', 'cash', 'card', 'पेमेंट', 'भुगतान', 'यूपीआई', 'नकद', 'कार्ड'],
  },
  {
    faqTokens: ['parking'],
    queryAliases: ['parking', 'पार्किंग', 'गाड़ी', 'बाइक', 'स्कूटर'],
  },
];

function isPricingInquiry(normText: string): boolean {
  return PRICING_INQUIRY_KEYWORDS.some((k) => containsKeyword(normText, k));
}

function hasConfiguredPrice(price?: string): boolean {
  const p = normalizeText(price || '');
  if (!p) return false;
  return !['n/a', 'na', 'none', 'tbd', 'not set', 'not available', 'not configured', '-', '--'].includes(p);
}

function answerBusinessQuestion(
  text: string,
  business: BusinessConfig,
  lang: SupportedLanguage,
  options?: { strictQuestionOnly?: boolean }
): { matched: boolean; reply: string; intent?: string; serviceName?: string } {
  const norm = normalizeText(text);
  const strictQuestionOnly = Boolean(options?.strictQuestionOnly);

  if (strictQuestionOnly && !looksLikeQuestionOrInfoInquiry(text)) {
    return { matched: false, reply: '' };
  }

  // 1. Operating hours check
  const hoursKeywords = [
    'hour', 'hours', 'timing', 'timings', 'open', 'close', 'closed', 'schedule',
    'khula', 'khulta', 'band', 'samay', 'baje', 'sunday', 'saturday', 'समय', 'खुला', 'बंद', 'कब', 'बजे', 'टाइम',
  ];
  if (hoursKeywords.some((k) => norm.includes(k))) {
    const openDays = business.operatingHours.filter((h) => !h.closed);
    const closedDays = business.operatingHours.filter((h) => h.closed).map((h) => h.day);
    const sampleHours = openDays.length > 0
      ? openDays.map((h) => `${h.day.slice(0, 3)}: ${h.open}–${h.close}`).join(' · ')
      : 'Contact front desk for schedule';
    const closedText = closedDays.length > 0 ? closedDays.join(', ') : 'None';

    if (lang === 'hi') {
      return {
        matched: true,
        intent: 'operating_hours',
        reply: `${business.name} के खुलने का समय:\n${sampleHours}\nबंद दिन: ${closedText}।`,
      };
    }
    if (lang === 'hinglish') {
      return {
        matched: true,
        intent: 'operating_hours',
        reply: `${business.name} ke timings yeh hain:\n${sampleHours}\nClosed: ${closedText}.`,
      };
    }
    return {
      matched: true,
      intent: 'operating_hours',
      reply: `Our operating hours at ${business.name} are:\n${sampleHours}\nClosed: ${closedText}.`,
    };
  }

  // 2. Compute best FAQ match (with multilingual concept aliases so saved English-keyword FAQs also match Hindi/Hinglish)
  let bestFaq = null as BusinessConfig['faqs'][number] | null;
  let bestFaqScore = 0;

  for (const faq of business.faqs) {
    let score = 0;
    let hasSpecificKeyword = false;
    const faqKeywordSet = new Set(faq.keywords.map((k) => normalizeText(k)).filter(Boolean));
    const qWords = normalizeText(faq.question).split(/[\s?.,!]+/).filter((w) => w.length >= 4);
    const faqConceptTokens = new Set([...faqKeywordSet, ...qWords]);

    for (const nkw of faqKeywordSet) {
      if (containsKeyword(norm, nkw)) {
        score += 3;
        if (!GENERIC_WORKFLOW_FAQ_WORDS.has(nkw)) {
          hasSpecificKeyword = true;
        }
      }
    }
    for (const qw of qWords) {
      if (containsKeyword(norm, qw)) {
        score += 1;
        if (!GENERIC_WORKFLOW_FAQ_WORDS.has(qw)) {
          hasSpecificKeyword = true;
        }
      }
    }
    const pricingQueryForFaq = isPricingInquiry(norm);
    for (const group of FAQ_CONCEPT_ALIASES) {
      const faqHasConcept = group.faqTokens.some((tok) => faqConceptTokens.has(tok));
      if (!faqHasConcept) continue;
      if (group.faqTokens.includes('consultation') && !pricingQueryForFaq) {
        continue;
      }
      if (group.queryAliases.some((alias) => containsKeyword(norm, alias))) {
        score += 3;
        hasSpecificKeyword = true;
      }
    }

    if (strictQuestionOnly && !hasSpecificKeyword) {
      continue;
    }
    if (score > bestFaqScore) {
      bestFaqScore = score;
      bestFaq = faq;
    }
  }

  // 3. Compute best configured service match (using word-boundary matching for ASCII keywords)
  let matchedService = null as BusinessConfig['services'][number] | null;
  let bestServiceScore = 0;
  for (const srv of business.services) {
    let score = 0;
    if (norm.includes(normalizeText(srv.name))) score += 4;
    for (const kw of srv.keywords) {
      if (kw && containsKeyword(norm, kw)) score += 2;
    }
    if (score > bestServiceScore) {
      bestServiceScore = score;
      matchedService = srv;
    }
  }

  const formatFaqResult = (faq: BusinessConfig['faqs'][number]) => {
    if (lang === 'hi') {
      const localized = faq.answerHi?.trim();
      if (localized) {
        return {
          matched: true,
          intent: 'faq',
          reply: `${localized}\n\nयदि आप चाहें, तो मैं इसके लिए अनुरोध भी दर्ज कर सकती हूँ।`,
        };
      }
      return { matched: true, intent: 'faq', reply: faq.answer };
    }
    if (lang === 'hinglish') {
      const localized = faq.answerHinglish?.trim();
      if (localized) {
        return {
          matched: true,
          intent: 'faq',
          reply: `${localized}\n\nAgar aap chahein toh main aapki request ya appointment bhi book kar sakti hoon.`,
        };
      }
      return { matched: true, intent: 'faq', reply: faq.answer };
    }
    return { matched: true, intent: 'faq', reply: faq.answer };
  };

  const formatServiceResult = (srv: BusinessConfig['services'][number], pricingContext: boolean) => {
    if (pricingContext && !hasConfiguredPrice(srv.price)) {
      if (lang === 'hi') {
        return {
          matched: true,
          intent: 'service_price_unavailable',
          serviceName: srv.name,
          reply: `${srv.name} का शुल्क अभी उपलब्ध नहीं है। सटीक जानकारी के लिए कृपया हमारे स्टाफ से बात करें या "Request Human Assistance" चुनें।`,
        };
      }
      if (lang === 'hinglish') {
        return {
          matched: true,
          intent: 'service_price_unavailable',
          serviceName: srv.name,
          reply: `${srv.name} ka price abhi listed nahi hai. Exact charges ke liye aap hamari team se baat kar sakte hain ya "Request Human Assistance" use kar sakte hain.`,
        };
      }
      return {
        matched: true,
        intent: 'service_price_unavailable',
        serviceName: srv.name,
        reply: `The price for ${srv.name} is not currently listed. Please ask to speak with a team member or use "Request Human Assistance" for exact pricing.`,
      };
    }

    const info = `${srv.name} (${srv.duration} · ${srv.price}): ${srv.description}`;
    if (lang === 'hi') {
      return {
        matched: true,
        intent: 'service_detail',
        serviceName: srv.name,
        reply: `${info}\n\nक्या आप इस सेवा के लिए अनुरोध दर्ज करना चाहेंगे?`,
      };
    }
    if (lang === 'hinglish') {
      return {
        matched: true,
        intent: 'service_detail',
        serviceName: srv.name,
        reply: `${info}\n\nKya aap is service ke liye appointment ya request book karna chahenge?`,
      };
    }
    return {
      matched: true,
      intent: 'service_detail',
      serviceName: srv.name,
      reply: `${info}\n\nWould you like to submit a request for this service?`,
    };
  };

  // 4. For pricing inquiries, prioritize a specifically identified service over the generic fee FAQ,
  // while keeping general consultation-fee questions mapped to the consultation-fee FAQ.
  const pricingQuery = isPricingInquiry(norm);
  if (pricingQuery && matchedService && bestServiceScore >= 2) {
    const matchedFullServiceName = norm.includes(normalizeText(matchedService.name));
    const isConsultationFaqTopic =
      Boolean(bestFaq) &&
      bestFaqScore >= 2 &&
      !matchedFullServiceName &&
      bestServiceScore <= 2 &&
      /\bconsultation\b/i.test(normalizeText(bestFaq!.question)) &&
      (containsKeyword(norm, 'consultation') ||
        norm.includes('कंसल्टेशन') ||
        norm.includes('परामर्श') ||
        norm.includes('डॉक्टर फीस'));

    if (isConsultationFaqTopic && bestFaq) {
      return formatFaqResult(bestFaq);
    }
    return formatServiceResult(matchedService, true);
  }

  // 5. Standard FAQ match
  if (bestFaq && bestFaqScore >= 2) {
    return formatFaqResult(bestFaq);
  }

  // 6. Standard service detail / list check
  if (matchedService && bestServiceScore >= 2) {
    return formatServiceResult(matchedService, pricingQuery);
  }

  const serviceIntentWords = [
    'service', 'services', 'treatment', 'offer', 'menu', 'list', 'kya karte',
    'kya hota', 'suvidha', 'सेवा', 'क्या करते',
  ];

  if (serviceIntentWords.some((k) => norm.includes(k))) {
    const listText = business.services
      .map((s) => `• ${s.name} — ${s.price} (${s.duration})`)
      .join('\n');
    if (lang === 'hi') {
      return {
        matched: true,
        intent: 'services_list',
        reply: `${business.name} में उपलब्ध प्रमुख सेवाएं:\n${listText}`,
      };
    }
    if (lang === 'hinglish') {
      return {
        matched: true,
        intent: 'services_list',
        reply: `${business.name} par yeh services available hain:\n${listText}`,
      };
    }
    return {
      matched: true,
      intent: 'services_list',
      reply: `Here are the services offered at ${business.name}:\n${listText}`,
    };
  }

  // 4. Address / contact info check
  if (['address', 'location', 'where', 'phone', 'contact', 'number', 'पता', 'कहाँ'].some((k) => norm.includes(k))) {
    if (lang === 'hi') {
      return {
        matched: true,
        intent: 'contact_info',
        reply: `हमारा पता: ${business.address}\nफ़ोन: ${business.phone}`,
      };
    }
    if (lang === 'hinglish') {
      return {
        matched: true,
        intent: 'contact_info',
        reply: `Hamara address hai: ${business.address}\nContact number: ${business.phone}`,
      };
    }
    return {
      matched: true,
      intent: 'contact_info',
      reply: `You can reach ${business.name} at ${business.address} or call ${business.phone}.`,
    };
  }

  return { matched: false, reply: '' };
}

const GENERIC_DEVANAGARI_SYNONYMS: Record<string, string[]> = {
  book: ['बुक', 'बुकिंग'],
  booking: ['बुकिंग', 'बुक'],
  appointment: ['अपॉइंटमेंट', 'मुलाकात'],
  schedule: ['शेड्यूल'],
  request: ['अनुरोध', 'रिक्वेस्ट'],
  visit: ['विज़िट', 'आना'],
  order: ['ऑर्डर'],
  inquiry: ['पूछताछ', 'जानकारी'],
};

function matchRequestType(text: string, business: BusinessConfig): RequestTypeConfig | null {
  const norm = normalizeText(text);
  let best: RequestTypeConfig | null = null;
  let bestScore = 0;

  for (const rt of business.requestTypes) {
    let score = 0;
    if (containsKeyword(norm, rt.name)) score += 4;
    for (const kw of rt.keywords) {
      if (!kw) continue;
      const nkw = normalizeText(kw);
      if (containsKeyword(norm, nkw)) {
        score += 2;
      } else {
        const syns = GENERIC_DEVANAGARI_SYNONYMS[nkw];
        if (syns && syns.some((s) => containsKeyword(norm, s))) {
          score += 2;
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = rt;
    }
  }

  return bestScore >= 2 ? best : null;
}

function isSubmittedRequestStatusQuery(text: string): boolean {
  const norm = normalizeText(text);
  if (!norm) return false;

  // Do not hijack general walk-in / clinic policy questions unless they clearly ask about "my" / "mera" request
  const hasFirstPerson =
    /\b(?:my|mera|meri|mere|hamara|humara|humari)\b/i.test(norm) ||
    /(?:मेरा|मेरी|मेरे|हमारा|हमारी)/.test(norm);

  if (/\b(?:walk-?in|walkin|walkins)\b/i.test(norm) && !hasFirstPerson) {
    return false;
  }

  const hasRequestEntity =
    /\b(?:appointment|booking|request|slot)\b/i.test(norm) ||
    /(?:अपॉइंटमेंट|बुकिंग|अनुरोध|रिक्वेस्ट)/.test(norm);

  const hasStatusOrCompletionCue =
    /\b(?:status|booked|confirmed|approved|submitted|pending|done|complete|completed|ho gaya|ho gayi|hua|hui|mila|mili|fix hua|fix ho gaya)\b/i.test(norm) ||
    /\b(?:book|confirm|submit|approve)\s+(?:ho\s+gaya|ho\s+gayi|hua|hui|gaya|gayi)\b/i.test(norm) ||
    /(?:स्टेटस|स्थिति|बुक\s+हो\s+गया|बुक\s+हो\s+गई|बुक\s+हुआ|कन्फर्म\s+हुआ|कन्फर्म\s+हो\s+गया|कन्फर्म\s+हो\s+गई|दर्ज\s+हुआ|सबमिट\s+हुआ|हुआ\s+क्या|हो\s+गया\s+क्या)/.test(norm);

  if (hasStatusOrCompletionCue && (hasRequestEntity || hasFirstPerson)) {
    return true;
  }

  if (/\b(?:what\s+is\s+the\s+status|check\s+(?:the\s+)?status|is\s+it\s+(?:booked|confirmed)|has\s+it\s+been\s+(?:booked|confirmed))\b/i.test(norm)) {
    return true;
  }

  return false;
}

export interface EngineProcessResult {
  session: ConversationSession;
  createdOrUpdatedRequest: ServiceRequestRecord | null;
}

export function escalateConversationSession(
  session: ConversationSession,
  business: BusinessConfig,
  reason: string,
  generateReqId: () => string,
  customerMessageText?: string,
  existingLinkedRequest?: ServiceRequestRecord | null
): EngineProcessResult {
  const now = new Date().toISOString();
  const lang = session.language;
  const msgList = [...session.messages];

  if (customerMessageText) {
    msgList.push({
      id: uid('msg'),
      role: 'customer',
      content: customerMessageText,
      language: lang,
      timestamp: now,
    });
  }

  let escalationText = business.escalationRules.escalationMessageEn;
  if (lang === 'hi') escalationText = business.escalationRules.escalationMessageHi;
  else if (lang === 'hinglish') escalationText = business.escalationRules.escalationMessageHinglish;

  msgList.push({
    id: uid('msg'),
    role: 'assistant',
    content: escalationText,
    language: lang,
    timestamp: now,
    metadata: { intent: 'human_escalation', escalationReason: reason },
  });

  const activeReq = session.activeRequestTypeId
    ? business.requestTypes.find((r) => r.id === session.activeRequestTypeId) || null
    : null;
  const nameKey = activeReq?.fields.find((f) => /(?:^|_)name$/i.test(f.key) || f.key.toLowerCase().includes('name'))?.key;
  const phoneKey = activeReq?.fields.find(
    (f) => f.type === 'phone' || f.key.toLowerCase().includes('phone') || f.key.toLowerCase().includes('mobile')
  )?.key;

  const collected = { ...session.collectedData };
  if (customerMessageText) {
    const phone = extractPhone(customerMessageText);
    const targetPhoneKey = phoneKey || 'mobile_number';
    if (phone && !collected[targetPhoneKey]) collected[targetPhoneKey] = phone;
    if (!collected.customer_message) collected.customer_message = customerMessageText;
  }

  // Only reuse linkedRequestId when the session is already in an escalated state.
  // Never overwrite a previously submitted request record!
  const reuseExistingEscalation =
    session.state === 'escalated' && Boolean(session.linkedRequestId);
  const reqId = reuseExistingEscalation && session.linkedRequestId
    ? session.linkedRequestId
    : generateReqId();

  const customerName =
    (nameKey && collected[nameKey]) ||
    collected.patient_name ||
    collected.customer_name ||
    collected.name ||
    'Desk Visitor';
  const customerPhone =
    (phoneKey && collected[phoneKey]) ||
    collected.mobile_number ||
    collected.phone ||
    collected.contact_number ||
    'Not provided yet';

  const priorTimeline =
    reuseExistingEscalation && existingLinkedRequest && existingLinkedRequest.id === reqId
      ? existingLinkedRequest.timeline
      : [];

  const requestRecord: ServiceRequestRecord = {
    id: reqId,
    businessId: business.id,
    conversationId: session.id,
    requestTypeId: activeReq?.id || 'human_escalation',
    requestTypeName: activeReq?.name || 'Human Assistance Request',
    customerName,
    customerPhone,
    language: lang,
    status: 'escalated',
    escalationReason: reason,
    ownerNote:
      reuseExistingEscalation && existingLinkedRequest && existingLinkedRequest.id === reqId
        ? existingLinkedRequest.ownerNote
        : null,
    fields: collected,
    transcript: msgList,
    timeline: [
      ...priorTimeline,
      {
        id: uid('tl'),
        action: 'escalated',
        note: reason,
        actor: 'assistant',
        timestamp: now,
      },
    ],
    createdAt:
      reuseExistingEscalation && existingLinkedRequest && existingLinkedRequest.id === reqId
        ? existingLinkedRequest.createdAt
        : now,
    updatedAt: now,
  };

  const nextSession: ConversationSession = {
    ...session,
    state: 'escalated',
    collectedData: collected,
    pendingFieldKey: null,
    messages: msgList,
    linkedRequestId: reqId,
    updatedAt: now,
  };

  return { session: nextSession, createdOrUpdatedRequest: requestRecord };
}

export function processCustomerMessage(
  session: ConversationSession,
  business: BusinessConfig,
  rawText: string,
  generateReqId: () => string,
  options?: {
    explicitRequestTypeId?: string;
    explicitAction?: 'confirm' | 'cancel';
    existingLinkedRequest?: ServiceRequestRecord | null;
  }
): EngineProcessResult {
  const text = rawText.trim();
  const now = new Date().toISOString();

  // Adapt language automatically from customer text unless only numbers/short input
  const detectedLang = detectLanguageFromText(
    text,
    session.language,
    business.supportedLanguages
  );

  const customerMsg: ChatMessage = {
    id: uid('msg'),
    role: 'customer',
    content: text,
    language: detectedLang,
    timestamp: now,
  };

  let workingSession: ConversationSession = {
    ...session,
    language: detectedLang,
    messages: [...session.messages, customerMsg],
    updatedAt: now,
  };

  // 1. Check escalation rules first (urgent keywords or explicit human request)
  const urgentMatch = matchesAnyPhrase(text, business.escalationRules.autoEscalateUrgentKeywords);
  if (urgentMatch) {
    // Undo adding customerMsg twice by passing without customerMessageText
    const esc = escalateConversationSession(
      workingSession,
      business,
      `Urgent keyword detected: "${urgentMatch}"`,
      generateReqId,
      undefined,
      options?.existingLinkedRequest
    );
    return esc;
  }

  if (business.escalationRules.allowCustomerEscalation) {
    const humanMatch = matchesAnyPhrase(text, business.escalationRules.triggerKeywords);
    if (humanMatch) {
      return escalateConversationSession(
        workingSession,
        business,
        `Customer requested human assistance ("${humanMatch}")`,
        generateReqId,
        undefined,
        options?.existingLinkedRequest
      );
    }
  }

  // Helper to push assistant reply
  const replyWith = (
    content: string,
    nextState: ConversationSession['state'],
    overrides?: Partial<ConversationSession>,
    createdOrUpdatedRequest: ServiceRequestRecord | null = null,
    intent?: string,
    extraMetadata?: { serviceName?: string }
  ): EngineProcessResult => {
    const assistantMsg: ChatMessage = {
      id: uid('msg'),
      role: 'assistant',
      content,
      language: workingSession.language,
      timestamp: new Date().toISOString(),
      metadata: intent
        ? {
            intent,
            requestId: createdOrUpdatedRequest?.id,
            ...(extraMetadata?.serviceName ? { serviceName: extraMetadata.serviceName } : {}),
          }
        : undefined,
    };
    return {
      session: {
        ...workingSession,
        state: nextState,
        ...overrides,
        messages: [...workingSession.messages, assistantMsg],
        updatedAt: new Date().toISOString(),
      },
      createdOrUpdatedRequest,
    };
  };

  // 2. If user is awaiting confirmation
  if (workingSession.state === 'awaiting_confirmation' && workingSession.activeRequestTypeId) {
    const activeReq = business.requestTypes.find((r) => r.id === workingSession.activeRequestTypeId);
    if (activeReq) {
      if (options?.explicitAction === 'confirm' || isAffirmative(text)) {
        const reqId = generateReqId();
        const data = workingSession.collectedData;
        const nameKey = activeReq.fields.find((f) => f.key.includes('name'))?.key;
        const phoneKey = activeReq.fields.find((f) => f.type === 'phone')?.key;
        const customerName = (nameKey && data[nameKey]) || data.patient_name || data.customer_name || 'Customer';
        const customerPhone = (phoneKey && data[phoneKey]) || data.mobile_number || 'Not provided';

        const confirmReply =
          workingSession.language === 'hi'
            ? `धन्यवाद! आपका "${activeReq.name}" अनुरोध (Ref: ${reqId}) सफलतापूर्वक दर्ज हो गया है। हमारे टीम से शीघ्र ही पुष्टि मिलेगी।`
            : workingSession.language === 'hinglish'
              ? `Shukriya! Aapka "${activeReq.name}" request (Ref: ${reqId}) submit ho gaya hai. Hamari team jald hi confirm karegi.`
              : `Thank you! Your ${activeReq.name} request (Ref: ${reqId}) has been submitted to ${business.name}. Our team will review and confirm shortly.`;

        const assistantMsg: ChatMessage = {
          id: uid('msg'),
          role: 'assistant',
          content: confirmReply,
          language: workingSession.language,
          timestamp: new Date().toISOString(),
          metadata: { intent: 'request_submitted', requestId: reqId },
        };

        const finalTranscript = [...workingSession.messages, assistantMsg];

        const newRequest: ServiceRequestRecord = {
          id: reqId,
          businessId: business.id,
          conversationId: workingSession.id,
          requestTypeId: activeReq.id,
          requestTypeName: activeReq.name,
          customerName,
          customerPhone,
          language: workingSession.language,
          status: 'pending',
          escalationReason: null,
          ownerNote: null,
          fields: data,
          transcript: finalTranscript,
          timeline: [
            {
              id: uid('tl'),
              action: 'submitted',
              note: `Submitted via Customer Voice Desk (${workingSession.language}).`,
              actor: 'customer',
              timestamp: new Date().toISOString(),
            },
          ],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };

        return {
          session: {
            ...workingSession,
            state: 'submitted',
            pendingFieldKey: null,
            linkedRequestId: reqId,
            messages: finalTranscript,
            updatedAt: new Date().toISOString(),
          },
          createdOrUpdatedRequest: newRequest,
        };
      }

      const isConfirmationCancel =
        isExplicitCancellation(text) ||
        CANCEL_WORDS.some((w) => {
          const nw = normalizeText(w);
          const norm = normalizeText(text);
          return norm === nw || norm.startsWith(`${nw} `) || norm.includes(` ${nw}`);
        });

      if (options?.explicitAction === 'cancel' || isConfirmationCancel) {
        const cancelMsg =
          workingSession.language === 'hi'
            ? 'ठीक है, मैंने यह ड्राफ़्ट रद्द कर दिया है। अगर आपको कुछ और पूछना या बुक करना हो तो बताएं।'
            : workingSession.language === 'hinglish'
              ? 'Theek hai, maine yeh draft cancel kar diya hai. Agar aapko kuch aur poochna ya book karna ho toh batayein.'
              : 'No problem, I have cancelled that draft. Let me know if you need anything else.';

        return replyWith(cancelMsg, 'idle', {
          activeRequestTypeId: null,
          collectedData: {},
          pendingFieldKey: null,
          askedOptionalKeys: [],
        });
      }

      // Check if user wants to update a field during confirmation
      const updated = prefillFieldsFromMessage(text, activeReq, {});
      if (Object.keys(updated).length > 0) {
        const merged = { ...workingSession.collectedData, ...updated };
        return replyWith(
          buildConfirmationText(activeReq, merged, workingSession.language),
          'awaiting_confirmation',
          { collectedData: merged }
        );
      }

      // Re-prompt confirmation clearly
      return replyWith(
        buildConfirmationText(activeReq, workingSession.collectedData, workingSession.language),
        'awaiting_confirmation'
      );
    }
  }

  // 3. If collecting fields for an active request type
  if (workingSession.state === 'collecting_fields' && workingSession.activeRequestTypeId) {
    const activeReq = business.requestTypes.find((r) => r.id === workingSession.activeRequestTypeId);
    if (activeReq) {
      if (isExplicitCancellation(text)) {
        const cancelMsg =
          workingSession.language === 'hi'
            ? 'ठीक है, मैंने यह अनुरोध रोक दिया है। आप जब चाहें फिर से शुरू कर सकते हैं।'
            : workingSession.language === 'hinglish'
              ? 'Theek hai, maine request cancel kar di hai. Jab chahein phir se start kar sakte hain.'
              : 'Alright, I have cancelled this request. Feel free to start again anytime.';
        return replyWith(cancelMsg, 'idle', {
          activeRequestTypeId: null,
          collectedData: {},
          pendingFieldKey: null,
          askedOptionalKeys: [],
        });
      }

      const pendingField = activeReq.fields.find((f) => f.key === workingSession.pendingFieldKey);
      const collected = { ...workingSession.collectedData };
      const askedOptional = [...workingSession.askedOptionalKeys];

      const answerSideFaqIfGenuine = (): EngineProcessResult | null => {
        if (!pendingField) return null;
        const sideFaq = answerBusinessQuestion(text, business, workingSession.language, {
          strictQuestionOnly: true,
        });
        if (sideFaq.matched) {
          const promptAgain = getFieldPrompt(pendingField, workingSession.language);
          return replyWith(
            `${sideFaq.reply}\n\n${promptAgain}`,
            'collecting_fields',
            undefined,
            null,
            sideFaq.intent
          );
        }
        return null;
      };

      let skippedPendingField = false;

      if (pendingField) {
        if (pendingField.required && isExplicitSkip(text)) {
          const requiredMsg =
            workingSession.language === 'hi'
              ? `अनुरोध दर्ज करने के लिए यह जानकारी आवश्यक है। ${getFieldPrompt(pendingField, 'hi')}`
              : workingSession.language === 'hinglish'
                ? `Request submit karne ke liye yeh detail zaroori hai. ${getFieldPrompt(pendingField, 'hinglish')}`
                : `This detail is required to submit your request. ${getFieldPrompt(pendingField, 'en')}`;
          return replyWith(requiredMsg, 'collecting_fields');
        }

        if (pendingField.type === 'select' && pendingField.options.length > 0) {
          const hasNoOption = pendingField.options.some((o) => normalizeText(o) === 'no');

          // If explicitly skipping an optional select field (e.g., "skip", "rehne do")
          if (!pendingField.required && (isExplicitSkip(text) || (!hasNoOption && isOptionalNegativeOrSkip(text)))) {
            if (!askedOptional.includes(pendingField.key)) {
              askedOptional.push(pendingField.key);
            }
            skippedPendingField = true;
          } else {
            // If user clearly asked an information question (e.g., "What is the consultation fee?"), answer FAQ before matching select words
            if (looksLikeQuestionOrInfoInquiry(text)) {
              const faqRes = answerSideFaqIfGenuine();
              if (faqRes) return faqRes;
            }

            const matchedOption = matchSelectOption(text, pendingField.options);
            if (!matchedOption) {
              const faqRes = answerSideFaqIfGenuine();
              if (faqRes) return faqRes;

              const optsText = pendingField.options.join(', ');
              const invalidOptMsg =
                workingSession.language === 'hi'
                  ? `कृपया दिए गए विकल्पों में से एक चुनें: ${optsText}`
                  : workingSession.language === 'hinglish'
                    ? `Please in options mein se ek select karein: ${optsText}`
                    : `Please choose one of the available options: ${optsText}`;
              return replyWith(invalidOptMsg, 'collecting_fields');
            }
            collected[pendingField.key] = matchedOption;
          }
        } else if (!pendingField.required && isOptionalNegativeOrSkip(text)) {
          // Optional non-select field (e.g., Symptoms or Notes): negative/no-additional-info skips cleanly
          if (!askedOptional.includes(pendingField.key)) {
            askedOptional.push(pendingField.key);
          }
          skippedPendingField = true;
        } else if (pendingField.type === 'phone') {
          const phone = extractPhone(text);
          if (!phone) {
            const faqRes = answerSideFaqIfGenuine();
            if (faqRes) return faqRes;

            const invalidPhoneMsg =
              workingSession.language === 'hi'
                ? 'कृपया सही 10 अंकों का मोबाइल नंबर लिखें (जैसे 9876543210)।'
                : workingSession.language === 'hinglish'
                  ? 'Please valid 10-digit mobile number likhein (jaise 9876543210).'
                  : 'Please enter a valid 10-digit mobile number (e.g., 9876543210).';
            return replyWith(invalidPhoneMsg, 'collecting_fields');
          }
          collected[pendingField.key] = phone;
        } else if (pendingField.type === 'date') {
          const faqRes = answerSideFaqIfGenuine();
          if (faqRes) return faqRes;

          const normalizedValue = normalizeDateAnswer(text);
          if (normalizedValue.length < 2) {
            return replyWith(getFieldPrompt(pendingField, workingSession.language), 'collecting_fields');
          }
          collected[pendingField.key] = normalizedValue;
        } else {
          // Allow genuine FAQ side-question mid-flow without losing progress
          const faqRes = answerSideFaqIfGenuine();
          if (faqRes) return faqRes;

          const normalizedValue =
            pendingField.type === 'text' && /(?:^|_)name$/i.test(pendingField.key)
              ? normalizePatientName(text)
              : text;

          if (normalizedValue.length < 2) {
            return replyWith(getFieldPrompt(pendingField, workingSession.language), 'collecting_fields');
          }
          collected[pendingField.key] = normalizedValue;
        }
      } else {
        const sideFaq = answerBusinessQuestion(text, business, workingSession.language, {
          strictQuestionOnly: true,
        });
        if (sideFaq.matched) {
          return replyWith(sideFaq.reply, 'collecting_fields', undefined, null, sideFaq.intent);
        }
      }

      // Also opportunistically prefill any extra info provided in the same turn
      const merged = skippedPendingField
        ? collected
        : prefillFieldsFromMessage(text, activeReq, collected, {
            excludeBooleanSelectExceptKey: pendingField?.key ?? null,
          });
      const nextField = findNextPendingField(activeReq, merged, askedOptional);

      if (nextField) {
        if (!nextField.required && !askedOptional.includes(nextField.key)) {
          askedOptional.push(nextField.key);
        }
        return replyWith(getFieldPrompt(nextField, workingSession.language), 'collecting_fields', {
          collectedData: merged,
          pendingFieldKey: nextField.key,
          askedOptionalKeys: askedOptional,
        });
      }

      return replyWith(
        buildConfirmationText(activeReq, merged, workingSession.language),
        'awaiting_confirmation',
        {
          collectedData: merged,
          pendingFieldKey: null,
          askedOptionalKeys: askedOptional,
        }
      );
    }
  }

  // If escalated and customer did not explicitly click a new workflow trigger, preserve escalated state
  if (workingSession.state === 'escalated' && !options?.explicitRequestTypeId) {
    const faqDuringEscalated = answerBusinessQuestion(text, business, workingSession.language);
    if (faqDuringEscalated.matched) {
      return replyWith(faqDuringEscalated.reply, 'escalated', undefined, null, faqDuringEscalated.intent);
    }

    const refLabel = workingSession.linkedRequestId ? ` (${workingSession.linkedRequestId})` : '';
    const escalatedAck =
      workingSession.language === 'hi'
        ? `आपका अनुरोध${refLabel} पहले ही हमारी टीम के पास प्राथमिकता पर भेजा जा चुका है। ${business.escalationRules.callbackSlaText}। यदि आप नया अनुरोध शुरू करना चाहते हैं तो "Reset Chat" दबाएं।`
        : workingSession.language === 'hinglish'
          ? `Aapka request${refLabel} pehle hi hamari team ko human callback ke liye bheja ja chuka hai (${business.escalationRules.callbackSlaText}). Naya request start karne ke liye "Reset Chat" use karein.`
          : `Your conversation${refLabel} is already flagged for human callback (${business.escalationRules.callbackSlaText}). Use "Reset Chat" if you want to start a separate request.`;
    return replyWith(escalatedAck, 'escalated', undefined, null, 'human_escalation');
  }

  // 3b. If a request is already submitted and customer asks whether it is booked/confirmed/its status
  if (
    workingSession.state === 'submitted' &&
    !options?.explicitRequestTypeId &&
    !options?.explicitAction &&
    isSubmittedRequestStatusQuery(text)
  ) {
    const linked = options?.existingLinkedRequest;
    const refId = linked?.id || workingSession.linkedRequestId;
    const refText = refId ? ` (Ref: ${refId})` : '';
    const linkedStatus = linked?.status || 'pending';

    let statusReply: string;
    if (linkedStatus === 'needs_info') {
      statusReply =
        workingSession.language === 'hi'
          ? `आपका अनुरोध${refText} सबमिट हो चुका है, लेकिन आपका अपॉइंटमेंट अभी कन्फर्म या बुक नहीं हुआ है। ${business.name} की टीम को आगे की पुष्टि के लिए कुछ अतिरिक्त जानकारी चाहिए।`
          : workingSession.language === 'hinglish'
            ? `Aapka request${refText} submit ho chuka hai, lekin appointment abhi confirm ya book nahi hua hai. ${business.name} ki team ko confirm karne ke liye thodi aur details chahiye.`
            : `Your request${refText} has been submitted, and is not confirmed or booked yet. ${business.name} needs a bit more information before confirming it.`;
    } else if (linkedStatus === 'escalated') {
      statusReply =
        workingSession.language === 'hi'
          ? `आपका अनुरोध${refText} सबमिट हो चुका है और मानव समीक्षा के लिए आगे भेजा गया है; अपॉइंटमेंट अभी कन्फर्म या बुक नहीं हुआ है।`
          : workingSession.language === 'hinglish'
            ? `Aapka request${refText} submit ho chuka hai aur team callback ke liye mark hai; appointment abhi confirm ya book nahi hua hai.`
            : `Your request${refText} has been submitted and flagged for staff follow-up; it is not confirmed or booked as an appointment yet.`;
    } else if (linkedStatus === 'approved') {
      statusReply =
        workingSession.language === 'hi'
          ? `आपका अनुरोध${refText} ${business.name} की टीम द्वारा स्वीकृत (approved) हो चुका है।`
          : workingSession.language === 'hinglish'
            ? `Aapka request${refText} ${business.name} ki team ne approve kar diya hai.`
            : `Your request${refText} has been reviewed and approved by ${business.name}.`;
    } else if (linkedStatus === 'rejected') {
      statusReply =
        workingSession.language === 'hi'
          ? `आपका सबमिट किया गया अनुरोध${refText} स्वीकार नहीं किया जा सका। यदि आप नया अनुरोध दर्ज करना चाहते हैं, तो कृपया बताएं।`
          : workingSession.language === 'hinglish'
            ? `Aapka submitted request${refText} confirm nahi ho paaya. Agar aap naya slot try karna chahein toh batayein.`
            : `Your submitted request${refText} could not be approved by the clinic. Let me know if you would like to submit a new request.`;
    } else {
      statusReply =
        workingSession.language === 'hi'
          ? `आपका अनुरोध${refText} सफलतापूर्वक सबमिट हो चुका है, लेकिन आपका अपॉइंटमेंट अभी कन्फर्म या बुक नहीं हुआ है। ${business.name} की टीम इसे जांचकर शीघ्र ही पुष्टि करेगी।`
          : workingSession.language === 'hinglish'
            ? `Aapka request${refText} submit ho chuka hai, lekin appointment abhi confirm ya book nahi hua hai. ${business.name} ki team ise review karke jald hi confirm karegi.`
            : `Your request${refText} has been submitted, but your appointment is not confirmed or booked yet. The ${business.name} team still needs to review and confirm it.`;
    }

    return replyWith(statusReply, 'submitted', undefined, null, 'request_status');
  }

  // 3c. Handle unambiguous affirmative responses immediately following a service_detail offer
  const prevAssistantMsg = session.messages[session.messages.length - 1];
  if (
    (workingSession.state === 'idle' || workingSession.state === 'submitted') &&
    !options?.explicitRequestTypeId &&
    !options?.explicitAction &&
    prevAssistantMsg?.role === 'assistant' &&
    prevAssistantMsg.metadata?.intent === 'service_detail' &&
    isAffirmative(text) &&
    !looksLikeQuestionOrInfoInquiry(text)
  ) {
    const offeredServiceName = prevAssistantMsg.metadata.serviceName;

    let offerReqType: RequestTypeConfig | null = null;
    let matchedServiceFieldKey: string | null = null;
    let matchedServiceFieldValue: string | null = null;

    if (offeredServiceName) {
      for (const rt of business.requestTypes) {
        const optionField = rt.fields.find(
          (f) => f.type === 'select' && f.options.length > 0 && matchSelectOption(offeredServiceName, f.options)
        );
        if (optionField) {
          offerReqType = rt;
          matchedServiceFieldKey = optionField.key;
          matchedServiceFieldValue = matchSelectOption(offeredServiceName, optionField.options);
          break;
        }
      }
      if (!offerReqType) {
        for (const rt of business.requestTypes) {
          const namedServiceField = rt.fields.find(
            (f) => /(?:^|_)service(?:_name)?$/i.test(f.key) || /\bservice\b/i.test(f.label)
          );
          if (namedServiceField) {
            offerReqType = rt;
            matchedServiceFieldKey = namedServiceField.key;
            matchedServiceFieldValue =
              namedServiceField.type === 'select' && namedServiceField.options.length > 0
                ? matchSelectOption(offeredServiceName, namedServiceField.options) || offeredServiceName
                : offeredServiceName;
            break;
          }
        }
      }
    }

    if (!offerReqType) {
      offerReqType = business.requestTypes[0] || null;
    }

    if (offerReqType) {
      const initialCollected: Record<string, string> = {};
      if (matchedServiceFieldKey && matchedServiceFieldValue) {
        initialCollected[matchedServiceFieldKey] = matchedServiceFieldValue;
      }
      const collected = prefillFieldsFromMessage(text, offerReqType, initialCollected, {
        excludeBooleanSelectExceptKey: null,
      });
      const askedOptional: string[] = [];
      const nextField = findNextPendingField(offerReqType, collected, askedOptional);

      if (nextField) {
        if (!nextField.required) askedOptional.push(nextField.key);
        const intro =
          workingSession.language === 'hi'
            ? `ज़रूर, मैं आपका "${offerReqType.name}" अनुरोध दर्ज करने में मदद करूँगी।`
            : workingSession.language === 'hinglish'
              ? `Bilkul, main aapka "${offerReqType.name}" request start kar rahi hoon.`
              : `I would be glad to help with your ${offerReqType.name}.`;

        return replyWith(
          `${intro} ${getFieldPrompt(nextField, workingSession.language)}`,
          'collecting_fields',
          {
            activeRequestTypeId: offerReqType.id,
            collectedData: collected,
            pendingFieldKey: nextField.key,
            askedOptionalKeys: askedOptional,
            linkedRequestId: null,
          },
          null,
          'start_request'
        );
      }

      return replyWith(
        buildConfirmationText(offerReqType, collected, workingSession.language),
        'awaiting_confirmation',
        {
          activeRequestTypeId: offerReqType.id,
          collectedData: collected,
          pendingFieldKey: null,
          askedOptionalKeys: askedOptional,
          linkedRequestId: null,
        },
        null,
        'confirm_request'
      );
    }
  }

  // 4. Idle / Submitted state: Check explicit request type or intent match
  let matchedReqType: RequestTypeConfig | null = null;
  if (options?.explicitRequestTypeId) {
    matchedReqType = business.requestTypes.find((r) => r.id === options.explicitRequestTypeId) || null;
  } else if (workingSession.state !== 'submitted' || !looksLikeQuestionOrInfoInquiry(text)) {
    matchedReqType = matchRequestType(text, business);
  }

  if (matchedReqType) {
    const collected = prefillFieldsFromMessage(text, matchedReqType, {}, {
      excludeBooleanSelectExceptKey: null,
    });
    const askedOptional: string[] = [];
    const nextField = findNextPendingField(matchedReqType, collected, askedOptional);

    if (nextField) {
      if (!nextField.required) askedOptional.push(nextField.key);
      const intro =
        workingSession.language === 'hi'
          ? `ज़रूर, मैं आपका "${matchedReqType.name}" अनुरोध दर्ज करने में मदद करूँगी।`
          : workingSession.language === 'hinglish'
            ? `Bilkul, main aapka "${matchedReqType.name}" request start kar rahi hoon.`
            : `I would be glad to help with your ${matchedReqType.name}.`;

      return replyWith(
        `${intro} ${getFieldPrompt(nextField, workingSession.language)}`,
        'collecting_fields',
        {
          activeRequestTypeId: matchedReqType.id,
          collectedData: collected,
          pendingFieldKey: nextField.key,
          askedOptionalKeys: askedOptional,
          linkedRequestId: null,
        },
        null,
        'start_request'
      );
    }

    return replyWith(
      buildConfirmationText(matchedReqType, collected, workingSession.language),
      'awaiting_confirmation',
      {
        activeRequestTypeId: matchedReqType.id,
        collectedData: collected,
        pendingFieldKey: null,
        askedOptionalKeys: askedOptional,
        linkedRequestId: null,
      },
      null,
      'confirm_request'
    );
  }

  const preservedTerminalState: ConversationSession['state'] =
    workingSession.state === 'submitted' ? 'submitted' : 'idle';

  // 5. Check FAQ / Business Info / Hours / Services
  const faqAnswer = answerBusinessQuestion(text, business, workingSession.language);
  if (faqAnswer.matched) {
    return replyWith(
      faqAnswer.reply,
      preservedTerminalState,
      undefined,
      null,
      faqAnswer.intent,
      faqAnswer.serviceName ? { serviceName: faqAnswer.serviceName } : undefined
    );
  }

  // 6. Greeting / General fallback
  const greetings = ['hi', 'hello', 'hey', 'namaste', 'namaskar', 'good morning', 'good evening', 'नमस्ते'];
  if (greetings.some((g) => normalizeText(text).startsWith(g))) {
    return replyWith(
      createInitialGreeting(business, workingSession.language),
      preservedTerminalState,
      undefined,
      null,
      'greeting'
    );
  }

  if (workingSession.state === 'submitted' && workingSession.linkedRequestId) {
    const submittedFollowUp =
      workingSession.language === 'hi'
        ? `आपका अनुरोध (${workingSession.linkedRequestId}) पहले ही सबमिट हो चुका है। आप सेवा, समय या शुल्क से जुड़े कोई भी प्रश्न पूछ सकते हैं, या नया अनुरोध शुरू कर सकते हैं।`
        : workingSession.language === 'hinglish'
          ? `Aapka request (${workingSession.linkedRequestId}) submit ho chuka hai. Aap timings, services ya fees pooch sakte hain, ya naya request start kar sakte hain.`
          : `Your request (${workingSession.linkedRequestId}) has been submitted. Feel free to ask about our services, hours, or fees, or start another request anytime.`;
    return replyWith(submittedFollowUp, 'submitted', undefined, null, 'post_submit_followup');
  }

  const reqNames = business.requestTypes.map((r) => r.name).join(', ') || 'a service request';
  const fallbackMsg =
    workingSession.language === 'hi'
      ? `मैं ${business.name} की सेवाओं, समय, शुल्क या "${reqNames}" के लिए आपकी मदद कर सकती हूँ। यदि आप किसी व्यक्ति से बात करना चाहते हैं, तो "Request Human Assistance" चुन सकते हैं।`
      : workingSession.language === 'hinglish'
        ? `Main ${business.name} ki services, timings, fees ya "${reqNames}" mein aapki help kar sakti hoon. Agar aap team se directly baat karna chahein toh "Request Human Assistance" use kar sakte hain.`
        : `I can help with questions about ${business.name}'s services, hours, and fees, or start ${reqNames}. You can also ask to speak with a team member anytime.`;

  return replyWith(fallbackMsg, 'idle', undefined, null, 'fallback');
}
