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
]);

const CONFIRM_WORDS = [
  'yes', 'yeah', 'yep', 'confirm', 'submit', 'ok', 'okay', 'sure', 'proceed',
  'go ahead', 'haan', 'han', 'ji', 'ji haan', 'theek hai', 'kar do', 'kardo',
  'bhej do', 'submit karo', 'हाँ', 'जी', 'जी हाँ', 'ठीक है', 'कन्फर्म', 'सबमिट', 'भेज दो',
];

const CANCEL_WORDS = [
  'no', 'cancel', 'stop', 'abort', 'nevermind', 'nahi', 'mat karo', 'ruko',
  'band karo', 'नहीं', 'रद्द', 'रुको', 'मत करो',
];

const SKIP_WORDS = [
  'skip', 'none', 'na', 'n/a', 'nothing', 'no thanks', 'nahi', 'rehne do',
  'chhodo', 'kuch nahi', 'छोड़ें', 'छोड़ो', 'कुछ नहीं', 'नहीं',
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
    return `नमस्ते! ${business.name} में आपका स्वागत है। मैं आपकी सेवा, समय, शुल्क से जुड़े सवालों के जवाब दे सकता हूँ या "${firstReq}" दर्ज करने में मदद कर सकता हूँ। बताइए, मैं आपकी क्या सहायता करूँ?`;
  }
  if (language === 'hinglish') {
    return `Namaste! ${business.name} ke front desk par aapka swagat hai. Aap timings, services, ya fees pooch sakte hain, ya "${firstReq}" book kar sakte hain. Batayein, aaj main aapki kya madad karoon?`;
  }
  return `Welcome to ${business.name}. I can answer questions about our services, hours, or fees, and help you submit a ${firstReq.toLowerCase()}. How can I help you today?`;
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
    return `${base} बताइए, मैं आपकी क्या मदद कर सकता हूँ?`;
  }

  if (language === 'hinglish') {
    const base = 'Bilkul, ab hum Hinglish mein baat karenge.';
    if (pendingField) {
      return `${base} ${getFieldPrompt(pendingField, 'hinglish')}`;
    }
    if (session.state === 'awaiting_confirmation' && activeReq) {
      return `${base}\n\n${buildConfirmationText(activeReq, session.collectedData, 'hinglish')}`;
    }
    return `${base} Batayein, main aapki kya help kar sakta hoon?`;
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

function getFieldPrompt(field: RequestFieldConfig, lang: SupportedLanguage): string {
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

function matchesAnyPhrase(text: string, phrases: string[]): string | null {
  const norm = normalizeText(text);
  for (const phrase of phrases) {
    const p = normalizeText(phrase);
    if (!p) continue;
    // Check substring or word match
    if (norm.includes(p)) {
      return phrase;
    }
  }
  return null;
}

function isAffirmative(text: string): boolean {
  const norm = normalizeText(text);
  return CONFIRM_WORDS.some((w) => {
    const nw = normalizeText(w);
    return norm === nw || norm.startsWith(`${nw} `) || norm.endsWith(` ${nw}`) || norm.includes(` ${nw} `);
  });
}

function isNegative(text: string): boolean {
  const norm = normalizeText(text);
  return CANCEL_WORDS.some((w) => {
    const nw = normalizeText(w);
    return norm === nw || norm.startsWith(`${nw} `) || norm.includes(` ${nw}`);
  });
}

function isSkip(text: string): boolean {
  const norm = normalizeText(text);
  return SKIP_WORDS.some((w) => norm === normalizeText(w) || norm.startsWith(`${normalizeText(w)} `));
}

function extractPhone(text: string): string | null {
  const digits = text.replace(/[^\d]/g, '');
  // Look for 10-digit Indian mobile number (with optional 91 prefix)
  const match = text.match(/(?:\+?91[\s-]?)?([6-9]\d{9})\b/);
  if (match) return match[1];
  if (digits.length >= 10) {
    const tail = digits.slice(-10);
    if (/^[6-9]\d{9}$/.test(tail)) return tail;
    return tail;
  }
  return null;
}

function matchSelectOption(text: string, options: string[]): string | null {
  const norm = normalizeText(text);
  if (!norm || options.length === 0) return null;

  // Exact or substring match
  for (const opt of options) {
    const nOpt = normalizeText(opt);
    if (norm === nOpt || nOpt.includes(norm) || norm.includes(nOpt)) {
      return opt;
    }
  }

  // Token overlap (handles "cleaning" -> "Teeth Cleaning & Polishing", "morning" -> "Morning (9:30 AM - 1:00 PM)")
  const words = norm.split(/\s+/).filter((w) => w.length >= 3);
  let bestOpt: string | null = null;
  let bestScore = 0;

  // Hindi/Hinglish time/boolean aliases
  const aliasMap: Record<string, string[]> = {
    morning: ['subah', 'सुबह', 'am', 'savere'],
    afternoon: ['dopahar', 'दोपहर', 'lunch'],
    evening: ['shaam', 'शाम', 'pm', 'night'],
    yes: ['haan', 'han', 'ji', 'हाँ', 'पहली'],
    no: ['nahi', 'nai', 'नहीं'],
    cleaning: ['safai', 'clean', 'scaling', 'polish'],
    consultation: ['checkup', 'check-up', 'doctor', 'dikhaana'],
    root: ['rct', 'cavity', 'keeda'],
    xray: ['x-ray', 'rvg', 'scan'],
  };

  for (const opt of options) {
    const optTokens = normalizeText(opt).split(/[^a-z0-9]+/).filter(Boolean);
    let score = 0;
    for (const w of words) {
      if (optTokens.some((ot) => ot.includes(w) || w.includes(ot))) {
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
  collected: Record<string, string>
): Record<string, string> {
  const next = { ...collected };
  const norm = normalizeText(text);

  for (const field of requestType.fields) {
    if (next[field.key]) continue;

    if (field.type === 'phone') {
      const phone = extractPhone(text);
      if (phone) next[field.key] = phone;
    } else if (field.type === 'select' && field.options.length > 0) {
      const matched = matchSelectOption(text, field.options);
      if (matched) next[field.key] = matched;
    } else if (field.type === 'date') {
      const dateMatch = norm.match(
        /(?:\b(today|tomorrow|kal|aaj|monday|tuesday|wednesday|thursday|friday|saturday|sunday|somwar|mangalwar|budhwar|guruwar|shukrawar|shaniwar|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b|कल|आज)/i
      );
      if (dateMatch) {
        const raw = dateMatch[1] || dateMatch[0];
        if (raw === 'kal' || raw === 'कल') next[field.key] = 'Tomorrow';
        else if (raw === 'aaj' || raw === 'आज') next[field.key] = 'Today';
        else next[field.key] = raw.charAt(0).toUpperCase() + raw.slice(1);
      }
    }
  }

  return next;
}

function findNextPendingField(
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

function buildConfirmationText(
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

function answerBusinessQuestion(
  text: string,
  business: BusinessConfig,
  lang: SupportedLanguage
): { matched: boolean; reply: string; intent?: string } {
  const norm = normalizeText(text);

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

  // 2. FAQ matching
  let bestFaq = null as BusinessConfig['faqs'][number] | null;
  let bestFaqScore = 0;

  for (const faq of business.faqs) {
    let score = 0;
    for (const kw of faq.keywords) {
      if (kw && norm.includes(normalizeText(kw))) score += 3;
    }
    const qWords = normalizeText(faq.question).split(/\s+/).filter((w) => w.length >= 4);
    for (const qw of qWords) {
      if (norm.includes(qw)) score += 1;
    }
    if (score > bestFaqScore) {
      bestFaqScore = score;
      bestFaq = faq;
    }
  }

  if (bestFaq && bestFaqScore >= 2) {
    if (lang === 'hi') {
      return {
        matched: true,
        intent: 'faq',
        reply: `${bestFaq.answer}\n\nयदि आप चाहें, तो मैं इसके लिए अनुरोध भी दर्ज कर सकता हूँ।`,
      };
    }
    if (lang === 'hinglish') {
      return {
        matched: true,
        intent: 'faq',
        reply: `${bestFaq.answer}\n\nAgar aap chahein toh main aapki request ya appointment bhi book kar sakta hoon.`,
      };
    }
    return { matched: true, intent: 'faq', reply: bestFaq.answer };
  }

  // 3. Services inquiry check
  const serviceIntentWords = [
    'service', 'services', 'treatment', 'offer', 'menu', 'list', 'kya karte',
    'kya hota', 'suvidha', 'सेवा', 'क्या करते',
  ];
  let matchedService = null as BusinessConfig['services'][number] | null;
  let bestServiceScore = 0;
  for (const srv of business.services) {
    let score = 0;
    if (norm.includes(normalizeText(srv.name))) score += 4;
    for (const kw of srv.keywords) {
      if (kw && norm.includes(normalizeText(kw))) score += 2;
    }
    if (score > bestServiceScore) {
      bestServiceScore = score;
      matchedService = srv;
    }
  }

  if (matchedService && bestServiceScore >= 2) {
    const info = `${matchedService.name} (${matchedService.duration} · ${matchedService.price}): ${matchedService.description}`;
    if (lang === 'hi') {
      return {
        matched: true,
        intent: 'service_detail',
        reply: `${info}\n\nक्या आप इस सेवा के लिए अनुरोध दर्ज करना चाहेंगे?`,
      };
    }
    if (lang === 'hinglish') {
      return {
        matched: true,
        intent: 'service_detail',
        reply: `${info}\n\nKya aap is service ke liye appointment ya request book karna chahenge?`,
      };
    }
    return {
      matched: true,
      intent: 'service_detail',
      reply: `${info}\n\nWould you like to submit a request for this service?`,
    };
  }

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
    if (norm.includes(normalizeText(rt.name))) score += 4;
    for (const kw of rt.keywords) {
      if (!kw) continue;
      const nkw = normalizeText(kw);
      if (norm.includes(nkw)) {
        score += 2;
      } else {
        const syns = GENERIC_DEVANAGARI_SYNONYMS[nkw];
        if (syns && syns.some((s) => norm.includes(s))) {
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

export interface EngineProcessResult {
  session: ConversationSession;
  createdOrUpdatedRequest: ServiceRequestRecord | null;
}

export function escalateConversationSession(
  session: ConversationSession,
  business: BusinessConfig,
  reason: string,
  generateReqId: () => string,
  customerMessageText?: string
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

  const collected = { ...session.collectedData };
  if (customerMessageText) {
    const phone = extractPhone(customerMessageText);
    if (phone && !collected.mobile_number) collected.mobile_number = phone;
    if (!collected.customer_message) collected.customer_message = customerMessageText;
  }

  const reqId = session.linkedRequestId || generateReqId();
  const customerName =
    collected.patient_name || collected.customer_name || collected.name || 'Desk Visitor';
  const customerPhone =
    collected.mobile_number || collected.phone || collected.contact_number || 'Not provided yet';

  const requestRecord: ServiceRequestRecord = {
    id: reqId,
    businessId: business.id,
    conversationId: session.id,
    requestTypeId: session.activeRequestTypeId || 'human_escalation',
    requestTypeName:
      (session.activeRequestTypeId &&
        business.requestTypes.find((r) => r.id === session.activeRequestTypeId)?.name) ||
      'Human Assistance Request',
    customerName,
    customerPhone,
    language: lang,
    status: 'escalated',
    escalationReason: reason,
    ownerNote: null,
    fields: collected,
    transcript: msgList,
    timeline: [
      {
        id: uid('tl'),
        action: 'escalated',
        note: reason,
        actor: 'assistant',
        timestamp: now,
      },
    ],
    createdAt: now,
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
  options?: { explicitRequestTypeId?: string; explicitAction?: 'confirm' | 'cancel' }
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
      generateReqId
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
        generateReqId
      );
    }
  }

  // Helper to push assistant reply
  const replyWith = (
    content: string,
    nextState: ConversationSession['state'],
    overrides?: Partial<ConversationSession>,
    createdOrUpdatedRequest: ServiceRequestRecord | null = null,
    intent?: string
  ): EngineProcessResult => {
    const assistantMsg: ChatMessage = {
      id: uid('msg'),
      role: 'assistant',
      content,
      language: workingSession.language,
      timestamp: new Date().toISOString(),
      metadata: intent ? { intent, requestId: createdOrUpdatedRequest?.id } : undefined,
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

      if (options?.explicitAction === 'cancel' || isNegative(text)) {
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
      if (isNegative(text) && !isSkip(text)) {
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

      // Allow FAQ side-question mid-flow without losing progress
      const sideFaq = answerBusinessQuestion(text, business, workingSession.language);
      if (sideFaq.matched && pendingField && !extractPhone(text)) {
        const promptAgain = getFieldPrompt(pendingField, workingSession.language);
        return replyWith(
          `${sideFaq.reply}\n\n${promptAgain}`,
          'collecting_fields',
          undefined,
          null,
          sideFaq.intent
        );
      }

      if (pendingField) {
        if (!pendingField.required && isSkip(text)) {
          if (!askedOptional.includes(pendingField.key)) {
            askedOptional.push(pendingField.key);
          }
        } else if (pendingField.type === 'phone') {
          const phone = extractPhone(text);
          if (!phone) {
            const invalidPhoneMsg =
              workingSession.language === 'hi'
                ? 'कृपया सही 10 अंकों का मोबाइल नंबर लिखें (जैसे 9876543210)।'
                : workingSession.language === 'hinglish'
                  ? 'Please valid 10-digit mobile number likhein (jaise 9876543210).'
                  : 'Please enter a valid 10-digit mobile number (e.g., 9876543210).';
            return replyWith(invalidPhoneMsg, 'collecting_fields');
          }
          collected[pendingField.key] = phone;
        } else if (pendingField.type === 'select' && pendingField.options.length > 0) {
          const matchedOption = matchSelectOption(text, pendingField.options);
          if (!matchedOption) {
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
        } else {
          if (text.length < 2) {
            return replyWith(getFieldPrompt(pendingField, workingSession.language), 'collecting_fields');
          }
          collected[pendingField.key] = text;
        }
      }

      // Also opportunistically prefill any extra info provided in the same turn
      const merged = prefillFieldsFromMessage(text, activeReq, collected);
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

  // 4. Idle / Submitted state: Check explicit request type or intent match
  let matchedReqType: RequestTypeConfig | null = null;
  if (options?.explicitRequestTypeId) {
    matchedReqType = business.requestTypes.find((r) => r.id === options.explicitRequestTypeId) || null;
  } else {
    matchedReqType = matchRequestType(text, business);
  }

  if (matchedReqType) {
    const collected = prefillFieldsFromMessage(text, matchedReqType, {});
    const askedOptional: string[] = [];
    const nextField = findNextPendingField(matchedReqType, collected, askedOptional);

    if (nextField) {
      if (!nextField.required) askedOptional.push(nextField.key);
      const intro =
        workingSession.language === 'hi'
          ? `ज़रूर, मैं आपका "${matchedReqType.name}" अनुरोध दर्ज करने में मदद करूँगा।`
          : workingSession.language === 'hinglish'
            ? `Bilkul, main aapka "${matchedReqType.name}" request start kar raha hoon.`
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

  // 5. Check FAQ / Business Info / Hours / Services
  const faqAnswer = answerBusinessQuestion(text, business, workingSession.language);
  if (faqAnswer.matched) {
    return replyWith(faqAnswer.reply, 'idle', undefined, null, faqAnswer.intent);
  }

  // 6. Greeting / General fallback
  const greetings = ['hi', 'hello', 'hey', 'namaste', 'namaskar', 'good morning', 'good evening', 'नमस्ते'];
  if (greetings.some((g) => normalizeText(text).startsWith(g))) {
    return replyWith(createInitialGreeting(business, workingSession.language), 'idle', undefined, null, 'greeting');
  }

  const reqNames = business.requestTypes.map((r) => r.name).join(', ') || 'a service request';
  const fallbackMsg =
    workingSession.language === 'hi'
      ? `मैं ${business.name} की सेवाओं, समय, शुल्क या "${reqNames}" के लिए आपकी मदद कर सकता हूँ। यदि आप किसी व्यक्ति से बात करना चाहते हैं, तो "Request Human Assistance" चुन सकते हैं।`
      : workingSession.language === 'hinglish'
        ? `Main ${business.name} ki services, timings, fees ya "${reqNames}" mein aapki help kar sakta hoon. Agar aap team se directly baat karna chahein toh "Request Human Assistance" use kar sakte hain.`
        : `I can help with questions about ${business.name}'s services, hours, and fees, or start ${reqNames}. You can also ask to speak with a team member anytime.`;

  return replyWith(fallbackMsg, 'idle', undefined, null, 'fallback');
}
