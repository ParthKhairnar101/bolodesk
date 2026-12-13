import crypto from 'node:crypto';
import { isSarvamConfigured } from './sarvamVoice.ts';
import {
  interpretCustomerTurn,
  SemanticInterpreterError,
  type SemanticInterpretation,
} from './semanticInterpreter.ts';
import type {
  BusinessConfig,
  ChatMessage,
  ConversationSession,
  FieldLifecycleStatus,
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

const MARATHI_ROMAN_MARKERS = new Set([
  'mala', 'majha', 'majhe', 'majhi', 'mazha', 'mazhe', 'mazhi', 'aahe', 'ahe',
  'aahet', 'ahet', 'hoy', 'kuthe', 'kiti', 'kadhi', 'udya', 'sakali', 'sakal',
  'sandhyakali', 'dupari', 'havi', 'have', 'hava', 'pahije', 'naav', 'patta',
  'karaycha', 'karaychi', 'karayche', 'kasa', 'kashi', 'kase', 'tumchi', 'tumcha',
  'tumhala', 'namaskar', 'dhanyavad', 'krupaya',
]);

const MARATHI_DEVANAGARI_MARKERS = [
  'मला', 'माझं', 'माझ्या', 'माझा', 'माझे', 'माझी', 'तुमची', 'तुमच्या', 'तुम्हाला', 'तुम्ही',
  'आहे', 'आहेत', 'होय', 'कुठे', 'किती', 'कधी', 'उद्या', 'सकाळी', 'सकाळ', 'संध्याकाळी', 'संध्याकाळ',
  'दुपारी', 'दुपार', 'करायचं', 'करायची', 'करायचे', 'हवी', 'हवे', 'हवं', 'पाहिजे', 'सांगा',
  'नाव', 'पत्ता', 'तपासणी', 'रुग्णाचे', 'पुष्टी', 'भेट', 'रद्द', 'नको', 'नंबर', 'वेळ',
  'माहिती', 'नसल्यास', 'सोमवार', 'मंगळवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार', 'रविवार',
  'पुढे', 'थांबा', 'मदत', 'माणूस', 'बोलायचे', 'दुखत', 'तातडीचे', 'आणि', 'किंवा',
];

const CONFIRM_WORDS = [
  'yes', 'yeah', 'yep', 'confirm', 'submit', 'ok', 'okay', 'sure', 'proceed',
  'go ahead', 'haan', 'han', 'ji', 'ji haan', 'theek hai', 'kar do', 'kardo',
  'bhej do', 'submit karo', 'हाँ', 'जी', 'जी हाँ', 'ठीक है', 'कन्फर्म', 'सबमिट', 'भेज दो',
  'होय', 'हो', 'नक्की', 'पुष्टी', 'पाठवा', 'सबमिट करा', 'कन्फर्म करा', 'hoy', 'nakki',
];

const CANCEL_WORDS = [
  'no', 'cancel', 'stop', 'abort', 'nevermind', 'never mind', 'nahi', 'mat karo', 'ruko',
  'band karo', 'नहीं', 'रद्द', 'रुको', 'मत करो',
  'नको', 'थांबा', 'रद्द करा', 'nako', 'thamba',
];

const EXPLICIT_CANCEL_PHRASES = [
  'cancel request', 'cancel booking', 'cancel appointment', 'cancel this', 'cancel draft',
  'cancel', 'stop', 'abort', 'nevermind', 'never mind', 'mat karo', 'band karo', 'ruko',
  'request cancel', 'booking cancel', 'रद्द करें', 'रद्द करो', 'रद्द', 'मत करो', 'बंद करो', 'रुको',
  'रद्द करा', 'थांबा', 'थांबवा', 'बंद करा',
];

const EXPLICIT_SKIP_WORDS = [
  'skip', 'skip it', 'skip this', 'skip for now', 'pass', 'leave it', 'leave blank',
  'rehne do', 'rehne dijiye', 'rehne de', 'chhodo', 'chhod do', 'chhod dijiye',
  'skip karo', 'skip kijiye', 'aage badho', 'aage badhein',
  'छोड़ें', 'छोड़ो', 'छोड़ दो', 'छोड़ दीजिए', 'रहने दें', 'रहने दो', 'रहने दीजिए',
  'स्किप', 'स्किप करें', 'स्किप करो', 'आगे बढ़ें', 'आगे बढ़ो',
  'सोडा', 'सोडून द्या', 'पुढे चला', 'स्किप करा', 'राहू द्या', 'राहू दे',
];

function hasMarathiDevanagariCues(text: string): boolean {
  if (/ळ/.test(text)) return true;
  let hits = 0;
  for (const marker of MARATHI_DEVANAGARI_MARKERS) {
    const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|[\\s,.;:!?'\"()\\-।])${escaped}(?=$|[\\s,.;:!?'\"()\\-।])`, 'u');
    if (re.test(text)) {
      hits += 1;
      if (hits >= 1) return true;
    }
  }
  return false;
}

export function detectLanguageFromText(
  text: string,
  fallback: SupportedLanguage,
  supported: SupportedLanguage[]
): SupportedLanguage {
  const trimmed = text.trim();
  if (!trimmed) return fallback;

  // Devanagari script -> check Marathi first, then Hindi vs code-mixed Hinglish
  if (/[\u0900-\u097F]/.test(trimmed)) {
    const hasMarathiCues = hasMarathiDevanagariCues(trimmed);
    if (hasMarathiCues && supported.includes('mr')) {
      return 'mr';
    }
    const latinWords = trimmed
      .toLowerCase()
      .replace(/[^a-z\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2);
    if (latinWords.length >= 1 && fallback === 'mr' && supported.includes('mr')) {
      // Keep Marathi when customer speaks Devanagari Marathi with English loanwords (e.g. appointment, cleaning)
      const hasHindiOnlyCue = /(?:हूँ|हैं|है|करना|चाहते|चाहता|बनाना|की|का|के)\b/u.test(trimmed);
      if (!hasHindiOnlyCue) {
        return 'mr';
      }
    }
    if (latinWords.length >= 1 && supported.includes('hinglish')) {
      return 'hinglish';
    }
    if (fallback === 'mr' && supported.includes('mr')) {
      const hasHindiOnlyCue = /(?:हूँ|हैं|है|करना|चाहते|चाहता|मुझे|मेरा|मेरी|कृपया)\b/u.test(trimmed);
      if (!hasHindiOnlyCue) {
        return 'mr';
      }
    }
    if (supported.includes('hi')) return 'hi';
    if (supported.includes('mr')) return 'mr';
    if (supported.includes('hinglish')) return 'hinglish';
    return supported[0] ?? 'en';
  }

  // Tokenize Latin words to check Marathi Roman / Hinglish / English markers
  const words = trimmed
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  // Neutral inputs (just digits/phone/short proper noun) keep existing language
  if (words.length === 0) {
    return fallback;
  }

  let marathiRomanHits = 0;
  for (const w of words) {
    if (MARATHI_ROMAN_MARKERS.has(w)) {
      marathiRomanHits += 1;
    }
  }
  if (marathiRomanHits >= 1 && supported.includes('mr')) {
    return 'mr';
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

  // If message has clear English words and no Hinglish/Marathi markers, shift to English if supported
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
  if (language === 'mr') {
    return `नमस्कार! ${business.name} मध्ये तुमचे स्वागत आहे. मी सेवा, वेळ आणि शुल्काबाबतच्या प्रश्नांची उत्तरे देऊ शकते किंवा "${firstReq}" नोंदवण्यासाठी मदत करू शकते. सांगा, मी तुम्हाला कशी मदत करू?`;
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

  if (language === 'mr') {
    const base = 'ठीक आहे, आता आपण मराठीत बोलूया.';
    if (pendingField) {
      return `${base} ${getFieldPrompt(pendingField, 'mr')}`;
    }
    if (session.state === 'awaiting_confirmation' && activeReq) {
      return `${base}\n\n${buildConfirmationText(activeReq, session.collectedData, 'mr')}`;
    }
    return `${base} सांगा, मी तुम्हाला कशी मदत करू शकते?`;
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
  if (lang === 'mr') {
    return field.promptMr?.trim() || `कृपया ${field.label} सांगा.`;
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

function normalizeDigitsForMatching(s: string): string {
  return s.replace(/[\u0966-\u096F]/g, (ch) => String(ch.charCodeAt(0) - 0x0966));
}

function normalizeForGrounding(s: string): string {
  return normalizeDigitsForMatching(s.normalize('NFKC'))
    .toLowerCase()
    .replace(/[,\.;:!?।'"‘’“”()\[\]{}\-–—_/\\]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeForGrounding(s: string): string[] {
  const norm = normalizeForGrounding(s);
  return norm ? norm.split(' ').filter(Boolean) : [];
}

function containsGroundedPhraseOrTokens(rawNorm: string, rawTokens: string[], evText: string): boolean {
  const evNorm = normalizeForGrounding(evText);
  if (!evNorm) return false;
  const evTokens = evNorm.split(' ').filter(Boolean);
  if (evTokens.length === 0) return false;

  if (evTokens.length === 1) {
    const tok = evTokens[0];
    if (rawTokens.includes(tok)) return true;
    // Allow close morphological prefix match only for longer non-trivial tokens (e.g. >= 5 chars)
    if (tok.length >= 5 && rawTokens.some((rt) => rt.startsWith(tok) || tok.startsWith(rt))) {
      return true;
    }
    return false;
  }

  // Multi-word phrase: check contiguous token boundary match or full token coverage
  const paddedRaw = ` ${rawNorm} `;
  if (paddedRaw.includes(` ${evNorm} `)) {
    return true;
  }
  const matchedCount = evTokens.filter((t) =>
    rawTokens.some((rt) => rt === t || (t.length >= 5 && (rt.startsWith(t) || t.startsWith(rt))))
  ).length;
  return matchedCount >= Math.ceil(evTokens.length * 0.75);
}

function hasExplicitCorrectionCue(text: string): boolean {
  const norm = normalizeForGrounding(text);
  if (!norm) return false;

  // English explicit correction / replacement cues (distinguish "please correct / the correct X" from "everything is correct")
  if (
    /\b(?:please\s+correct|correct\s+(?:my|the|this|that|it)|to\s+correct|need\s+to\s+correct|want\s+to\s+correct|correction|the\s+correct\s+[a-z]+|not\s+correct|incorrect|change|changed|changing|update|replace|modify|edit|fix|revise|wrong|mistake|instead|actually\s+no|no\s+actually)\b/i.test(
      norm
    )
  ) {
    return true;
  }
  if (/\bactually\b/i.test(norm) && !/\b(?:maybe|perhaps)\b/i.test(norm) && /\b(?:my|the|it|make|set|put|number|phone|date|time|slot|service|name|address)\b/i.test(norm)) {
    return true;
  }

  // Hinglish correction cues
  if (
    /\b(?:badal|badlo|badalna|badlav|sudhar|sahi\s+kar|theek\s+kar|galat|galti|iske\s+bajay|is\s+ke\s+badle)\b/i.test(
      norm
    )
  ) {
    return true;
  }

  // Hindi & Marathi Devanagari correction cues
  if (
    /(?:बदल|बदलो|बदलना|बदला|बदलें|बदलिए|बदलायच|सुधार|सुधारा|सुधारें|दुरुस्त|गलत|गलती|चूक|चुकीच|चुकीचा|चुकीची|सही\s*कर|ठीक\s*कर|ऐवजी|इसके\s*बजाय)/u.test(
      norm
    )
  ) {
    return true;
  }

  return false;
}

function isAffirmative(text: string): boolean {
  const norm = normalizeText(text).replace(/[,\s.!?।'"`]+/g, ' ').trim();
  if (!norm) return false;
  if (/\b(?:no|not|nahi|nahin|nai|mat|nako)\b/i.test(norm) || /(?:नहीं|मत|नको)/.test(norm)) {
    return false;
  }
  return CONFIRM_WORDS.some((w) => {
    const nw = normalizeText(w);
    return norm === nw || norm.startsWith(`${nw} `) || norm.endsWith(` ${nw}`) || norm.includes(` ${nw} `);
  });
}

function isExplicitNaturalConfirmation(text: string): boolean {
  if (!isAffirmative(text)) return false;
  if (hasExplicitCorrectionCue(text)) return false;
  if (isExplicitCancellation(text)) return false;
  if (looksLikeQuestionOrInfoInquiry(text)) return false;
  return true;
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
    .replace(/^(?:(?:ok|okay|haan|han|ji|yes|just|please|kindly|जी|हाँ|कृपया|हो|होय)\s+)+/iu, '')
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
  'काय', 'कधी', 'कुठे', 'किती', 'कसे', 'सांगा', 'फी', 'तपासणी', 'खर्च', 'वेळ', 'पैसे',
]);

const QUESTION_PHRASE_CUES = [
  'do you', 'does your', 'are you', 'is there', 'can i', 'could i', 'tell me',
  'hai kya', 'hain kya', 'hota hai', 'milta hai', 'chalta hai', 'aa sakte',
  'होता है', 'मिलता है', 'आ सकते', 'कितने बजे', 'कब खुलता', 'कब बंद',
  'आहे का', 'किती आहे', 'कधी उघडे', 'कधी बंद', 'येऊ शकतो का', 'येता येते का',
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
    'नाही', 'काही नाही', 'काही त्रास नाही', 'त्रास नाही', 'नाही काही',
  ]);
  if (exactNegativeOrSkip.has(norm)) {
    return true;
  }

  // Phrases like "नहीं बस teeth cleaning का ही appointment करना है", "nahi bas...", "no just..."
  const leadingNegativePrefixes = [
    'no ', 'nope ', 'nothing ', 'none ',
    'nahi ', 'nahin ', 'nai ',
    'नहीं ', 'नाही ',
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

  // Remove polite fillers and self-introduction prefixes while preserving actual name casing/script.
  const prefixPatterns: Array<{ re: RegExp; indicTrailingAux: boolean }> = [
    // Gurmukhi
    { re: /^(?:ਸੋ\s+ਮੈਂ|ਮੇਰਾ\s+ਨਾਮ|ਮੈਂ)(?=[\s,:;\-–—]|$)/u, indicTrailingAux: true },
    // Devanagari Hindi & Marathi
    {
      re: /^(?:(?:तो|सो|नमस्ते|नमस्कार|अरे\s+हो|हो|माफ\s+करा|क्षमा\s+करा|खरंतर|कृपया)[\s,]+)*(?:मेरा\s+नाम|माझं\s+नाव|माझे\s+नाव|मैं|मी)(?=[\s,:;\-–—]|$)/u,
      indicTrailingAux: true,
    },
    // Hinglish / Roman Marathi
    {
      re: /^(?:(?:so|toh|namaste|namaskar|actually|sorry|arre|ho)[\s,]+)*(?:mera\s+naam|majha\s+naav|majhe\s+naav|main|mi)(?=[\s,:;\-–—]|$)/i,
      indicTrailingAux: true,
    },
    // English (with optional conversational fillers like "Actually", "Oh sorry", "Um", "Please")
    {
      re: /^(?:(?:so|well|hi|hello|hey|actually|sorry|oh\s+sorry|please|kindly|um|uh)[,\s]+)*(?:my\s+name\s+is|this\s+is|i['’]?m|i\s+am|it['’]?s|call\s+me)(?=[\s,:;\-–—]|$)/i,
      indicTrailingAux: false,
    },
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
    /(?:[,;.\-–—]*\s*(?:\b(?:and|aur)\b|&)\s+|\s*[,;.\-–—]+\s*|\s+)(?:(?:my|mera|meri|apna|the)\s+)?(?:mobile|phone|contact|whatsapp|cell)\s*(?:no\.?|number|num)?\s*(?:is|hai|:|=)?\s*(?:\+?91[\s-]?)?(?:[6-9]\d{4,}|\+?\d[\d\s\-]{6,})(?:\s+(?:hai|hain|hoon|hu|है|हूँ|हूं|आहे))?[\s.!?,।]*$/iu,
    /(?:[,;.\-–—]*\s*(?:\b(?:and|aur)\b|&)\s+|\s*[,;.\-–—]+\s*|\s+)(?:(?:my|mera|meri|apna|the)\s+)(?:no\.?|number|num)\s*(?:is|hai|:|=)?\s*(?:\+?91[\s-]?)?(?:[6-9]\d{4,}|\+?\d[\d\s\-]{6,})(?:\s+(?:hai|hain|hoon|hu|है|हूँ|हूं|आहे))?[\s.!?,।]*$/iu,
    /(?:[,;.\-–—]*\s*(?:\b(?:and|aur)\b|&)\s+|\s*[,;.\-–—]+\s*)(?:no\.?|number|num)\s*(?:is|hai|:|=)\s*(?:\+?91[\s-]?)?(?:[6-9]\d{4,}|\+?\d[\d\s\-]{6,})(?:\s+(?:hai|hain|hoon|hu|है|हूँ|हूं|आहे))?[\s.!?,।]*$/iu,
    /(?:[,;.\-–—]*\s*(?:\b(?:and|aur)\b|&)\s+|\s*[,;.\-–—]+\s*|\s+)(?:call|reach|contact)\s+me\s+(?:at|on)\s+.*$/iu,
    /(?:[,;.\-–—]*\s*(?:और|तथा|आणि)\s+|\s*[,;.\-–—]+\s*|\s+)(?:(?:मेरा|मेरी|अपना|माझा)\s+)?(?:मोबाइल|मोबाईल|फ़ोन|फोन|संपर्क|व्हाट्सएप)\s*(?:नंबर|नं\.?|संख्या|क्रमांक)?\s*(?:है|आहे|:|=)?\s*(?:\+?91[\s-]?)?(?:[6-9]\d{4,}|\+?\d[\d\s\-]{6,})(?:\s+(?:hai|hain|hoon|hu|है|हूँ|हूं|आहे))?[\s.!?,।]*$/iu,
    /(?:[,;.\-–—]*\s*(?:और|तथा|आणि)\s+|\s*[,;.\-–—]+\s*|\s+)(?:(?:मेरा|मेरी|अपना|माझा)\s+)(?:नंबर|नं\.?|संख्या|क्रमांक)\s*(?:है|आहे|:|=)?\s*(?:\+?91[\s-]?)?(?:[6-9]\d{4,}|\+?\d[\d\s\-]{6,})(?:\s+(?:hai|hain|hoon|hu|है|हूँ|हूं|आहे))?[\s.!?,।]*$/iu,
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

  // Trim leading/trailing punctuation, whitespace, and trailing polite fillers added by speech recognition
  cleaned = cleaned
    .replace(/^[\s,:;\-–—"'‘’“”।.!?]+/u, '')
    .replace(/[\s,:;\-–—"'‘’“”।.!?]+$/u, '')
    .trim();

  if (cleaned) {
    cleaned = cleaned
      .replace(/(?:[\s,:;\-–—]+(?:please|kindly|thank\s+you|thanks|कृपया|धन्यवाद))+$/iu, '')
      .replace(/[\s,:;\-–—"'‘’“”।.!?]+$/u, '')
      .trim();
  }

  if ((indicTrailingAux || strippedContactClause) && cleaned) {
    cleaned = cleaned
      .replace(/\s+(?:hai|hain|hoon|hu|aahe|ahe|है|हूँ|हूं|आहे|ਹੈ|ਹਾਂ)$/iu, '')
      .replace(/[\s,:;\-–—"'‘’“”।.!?]+$/u, '')
      .trim();
  }

  return cleaned;
}

function hasNegatedRelativeDate(text: string): boolean {
  const norm = normalizeText(text);
  if (!norm) return false;
  return (
    /\b(?:not|no|don'?t|do\s+not|can'?t|cannot|won'?t|except|other\s+than)\s+(?:for\s+)?(?:today|tomorrow|tmrw|tmr|kal|aaj|udya)\b/i.test(norm) ||
    /\b(?:today|tomorrow|tmrw|tmr|kal|aaj|udya)\s+(?:nahi|nahin|nai|mat|not|nako)\b/i.test(norm) ||
    /(?:नहीं|मत|नाही|नको)\s*(?:कल|आज|उद्या)|(?:कल|आज|उद्या)\s*(?:नहीं|मत|नाही|नको)/u.test(norm)
  );
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const WEEKDAY_TOKEN_MAP: Record<string, number> = {
  sun: 0, sunday: 0, ravivar: 0, raviwar: 0, 'रविवार': 0,
  mon: 1, monday: 1, somvar: 1, somwar: 1, 'सोमवार': 1,
  tue: 2, tues: 2, tuesday: 2, mangalvar: 2, mangalwar: 2, 'मंगलवार': 2, 'मंगळवार': 2,
  wed: 3, wednesday: 3, budhvar: 3, budhwar: 3, 'बुधवार': 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, guruvar: 4, guruwar: 4, 'गुरुवार': 4,
  fri: 5, friday: 5, shukravar: 5, shukrawar: 5, 'शुक्रवार': 5,
  sat: 6, saturday: 6, shanivar: 6, shaniwar: 6, 'शनिवार': 6,
};

export interface CalendarDateParts {
  year: number;
  month: number;
  day: number;
  weekdayIndex: number;
  iso: string;
}

export function getIndiaCalendarDate(now: Date = new Date()): CalendarDateParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  });
  const parts = formatter.formatToParts(now);
  const year = Number(parts.find((p) => p.type === 'year')?.value || '2026');
  const month = Number(parts.find((p) => p.type === 'month')?.value || '1');
  const day = Number(parts.find((p) => p.type === 'day')?.value || '1');
  const weekdayShort = (parts.find((p) => p.type === 'weekday')?.value || 'Sun').toLowerCase();
  const weekdayIndex = WEEKDAY_TOKEN_MAP[weekdayShort] ?? new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, weekdayIndex, iso };
}

export function addCalendarDays(
  base: Pick<CalendarDateParts, 'year' | 'month' | 'day'>,
  deltaDays: number
): CalendarDateParts {
  const d = new Date(Date.UTC(base.year, base.month - 1, base.day + deltaDays));
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const weekdayIndex = d.getUTCDay();
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, weekdayIndex, iso };
}

export function resolveRelativeDateToIso(
  relative: 'Today' | 'Tomorrow',
  now: Date = new Date()
): string {
  const today = getIndiaCalendarDate(now);
  return relative === 'Today' ? today.iso : addCalendarDays(today, 1).iso;
}

function buildDateValidationErrorMsg(
  errorType: 'date_past' | 'date_weekday_mismatch' | 'date_invalid',
  lang: SupportedLanguage,
  details?: { iso?: string; expectedWeekday?: string; givenWeekday?: string }
): string {
  if (errorType === 'date_weekday_mismatch' && details?.expectedWeekday) {
    if (lang === 'hi') {
      return `यह तारीख (${details.iso}) ${details.expectedWeekday} को आती है, ${details.givenWeekday || 'बताए गए दिन'} को नहीं। कृपया सही आने वाली तारीख या दिन स्पष्ट करें।`;
    }
    if (lang === 'hinglish') {
      return `Yeh date (${details.iso}) ${details.expectedWeekday} ko aati hai, ${details.givenWeekday || 'bataye gaye din'} ko nahi. Please sahi upcoming date ya din confirm karein.`;
    }
    if (lang === 'mr') {
      return `ही तारीख (${details.iso}) ${details.expectedWeekday} रोजी येते, ${details.givenWeekday || 'सांगितलेल्या दिवशी'} नाही. कृपया अचूक येणारी तारीख किंवा वार स्पष्ट करा.`;
    }
    return `That date (${details.iso}) falls on a ${details.expectedWeekday}, not ${details.givenWeekday || 'the stated day'}. Could you please clarify the exact upcoming date?`;
  }

  if (errorType === 'date_invalid') {
    if (lang === 'hi') {
      return 'यह तारीख मान्य नहीं है। कृपया कोई सही आने वाली तारीख बताएं (जैसे Tomorrow या 18 December 2026)।';
    }
    if (lang === 'hinglish') {
      return 'Yeh date valid nahi hai. Please koi sahi upcoming date batayein (jaise Tomorrow ya 18 December 2026).';
    }
    if (lang === 'mr') {
      return 'ही तारीख वैध नाही. कृपया योग्य येणारी तारीख सांगा (उदा. Tomorrow किंवा 18 December 2026).';
    }
    return 'That calendar date does not appear to be valid. Please provide a valid upcoming date (e.g., Tomorrow or 18 December 2026).';
  }

  if (lang === 'hi') {
    return 'यह तारीख पहले ही बीत चुकी है। कृपया आज या आने वाले किसी दिन की तारीख बताएं।';
  }
  if (lang === 'hinglish') {
    return 'Yeh date pehle hi guzar chuki hai. Please aaj ya aane wale kisi din ki date batayein.';
  }
  if (lang === 'mr') {
    return 'ही तारीख आधीच निघून गेली आहे. कृपया आजची किंवा पुढे येणारी तारीख सांगा.';
  }
  return 'That date has already passed. Please choose today or an upcoming date.';
}

interface ParsedExplicitDate {
  year: number;
  month: number;
  day: number;
  yearExplicit: boolean;
  explicitWeekdayIndex: number | null;
  explicitWeekdayLabel: string | null;
}

function parseExplicitCalendarDate(rawText: string, todayIST: CalendarDateParts): ParsedExplicitDate | 'invalid_calendar' | null {
  const norm = normalizeDigitsForMatching(rawText)
    .replace(/^[,\s.!?।'"`]+|[,\s.!?।'"`]+$/gu, '')
    .trim();
  if (!norm) return null;

  let explicitWeekdayIndex: number | null = null;
  let explicitWeekdayLabel: string | null = null;
  const weekdayMatch = norm.match(
    /(?:^|[\s,])(sunday|sun|monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat|ravivar|raviwar|somvar|somwar|mangalvar|mangalwar|budhvar|budhwar|guruvar|guruwar|shukravar|shukrawar|shanivar|shaniwar|रविवार|सोमवार|मंगलवार|मंगळवार|बुधवार|गुरुवार|शुक्रवार|शनिवार)(?=$|[\s,])/iu
  );
  if (weekdayMatch) {
    const token = weekdayMatch[1].toLowerCase();
    if (token in WEEKDAY_TOKEN_MAP) {
      explicitWeekdayIndex = WEEKDAY_TOKEN_MAP[token];
      explicitWeekdayLabel = WEEKDAY_NAMES[explicitWeekdayIndex];
    }
  }

  let year: number | null = null;
  let month: number | null = null;
  let day: number | null = null;
  let yearExplicit = false;

  // 1. YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = norm.match(/\b(\d{4})[/-](\d{1,2})[/-](\d{1,2})\b/);
  if (isoMatch) {
    year = Number(isoMatch[1]);
    month = Number(isoMatch[2]);
    day = Number(isoMatch[3]);
    yearExplicit = true;
  }

  // 2. DD/MM/YYYY or DD-MM-YYYY or DD/MM/YY or DD/MM
  if (month === null) {
    const slashMatch = norm.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/);
    if (slashMatch) {
      day = Number(slashMatch[1]);
      month = Number(slashMatch[2]);
      if (slashMatch[3]) {
        const yNum = Number(slashMatch[3]);
        year = slashMatch[3].length === 2 ? 2000 + yNum : yNum;
        yearExplicit = true;
      } else {
        year = todayIST.year;
      }
    }
  }

  // 3. DD(st|nd|rd|th)? Month(, YYYY)?
  if (month === null) {
    const dayMonthMatch = norm.match(
      /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s*,?\s*(\d{4}))?\b/i
    );
    if (dayMonthMatch) {
      day = Number(dayMonthMatch[1]);
      month = MONTH_NAME_MAP[dayMonthMatch[2].toLowerCase()] ?? null;
      if (dayMonthMatch[3]) {
        year = Number(dayMonthMatch[3]);
        yearExplicit = true;
      } else {
        year = todayIST.year;
      }
    }
  }

  // 4. Month DD(st|nd|rd|th)?(, YYYY)?
  if (month === null) {
    const monthDayMatch = norm.match(
      /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{4}))?\b/i
    );
    if (monthDayMatch) {
      month = MONTH_NAME_MAP[monthDayMatch[1].toLowerCase()] ?? null;
      day = Number(monthDayMatch[2]);
      if (monthDayMatch[3]) {
        year = Number(monthDayMatch[3]);
        yearExplicit = true;
      } else {
        year = todayIST.year;
      }
    }
  }

  if (year === null || month === null || day === null) {
    return null;
  }

  // Only roll year forward when year was omitted and today is Nov/Dec referring to Jan/Feb
  if (!yearExplicit && todayIST.month >= 11 && month <= 2) {
    year = todayIST.year + 1;
  }

  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2100) {
    return 'invalid_calendar';
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return 'invalid_calendar';
  }

  return {
    year,
    month,
    day,
    yearExplicit,
    explicitWeekdayIndex,
    explicitWeekdayLabel,
  };
}

export function validateAndNormalizeDateValue(
  rawText: string,
  lang: SupportedLanguage,
  now: Date = new Date()
):
  | { ok: true; value: string }
  | { ok: false; errorType: 'empty' | 'date_past' | 'date_weekday_mismatch' | 'date_invalid'; errorMessage: string } {
  const normalized = normalizeDateAnswer(rawText);
  if (normalized.length < 2) {
    return { ok: false, errorType: 'empty', errorMessage: '' };
  }

  const lower = normalizeDigitsForMatching(normalized).toLowerCase();
  if (/\b(?:yesterday|beeta\s+kal)\b/i.test(lower) || /(?:बीता\s+हुआ\s+कल|बीता\s+कल|काल\s+चा)/u.test(normalized)) {
    return {
      ok: false,
      errorType: 'date_past',
      errorMessage: buildDateValidationErrorMsg('date_past', lang),
    };
  }

  if (normalized === 'Tomorrow' || normalized === 'Today') {
    return { ok: true, value: normalized };
  }

  const todayIST = getIndiaCalendarDate(now);
  const parsed = parseExplicitCalendarDate(normalized, todayIST);
  if (parsed === 'invalid_calendar') {
    return {
      ok: false,
      errorType: 'date_invalid',
      errorMessage: buildDateValidationErrorMsg('date_invalid', lang),
    };
  }

  if (parsed) {
    const iso = `${String(parsed.year).padStart(4, '0')}-${String(parsed.month).padStart(2, '0')}-${String(parsed.day).padStart(2, '0')}`;
    if (iso < todayIST.iso) {
      return {
        ok: false,
        errorType: 'date_past',
        errorMessage: buildDateValidationErrorMsg('date_past', lang, { iso }),
      };
    }

    const actualWeekdayIndex = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day)).getUTCDay();
    if (parsed.explicitWeekdayIndex !== null && parsed.explicitWeekdayIndex !== actualWeekdayIndex) {
      return {
        ok: false,
        errorType: 'date_weekday_mismatch',
        errorMessage: buildDateValidationErrorMsg('date_weekday_mismatch', lang, {
          iso,
          expectedWeekday: WEEKDAY_NAMES[actualWeekdayIndex],
          givenWeekday: parsed.explicitWeekdayLabel || undefined,
        }),
      };
    }
  }

  return { ok: true, value: normalized };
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
    /\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b|\b\d{4}[/-]\d{1,2}[/-]\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}(?:st|nd|rd|th)?\b/i.test(
      lower
    ) ||
    /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|somwar|mangalwar|budhwar|guruwar|shukrawar|shaniwar)\b/i.test(lower);

  if (hasExplicitCalendarDate || /\bday\s+after\s+tomorrow\b/i.test(lower)) {
    return stripped || trimmed;
  }

  const hasTomorrowToken =
    /\b(?:tomorrow|tmrw|tmr|kal|udya)\b/i.test(lower) ||
    /(?:^|[\s,.;:!?()'"`\-])(?:कल|उद्या)(?=$|[\s,.;:!?()'"`\-।])/u.test(stripped);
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
  const norm = normalizeText(text).replace(/^[,\s.।!'"‘’“”;:\-]+|[,\s.।!'"‘’“”;:\-]+$/gu, '');
  if (!norm || options.length === 0) return null;

  // Special-case unambiguous Yes / No handling when those options exist
  const yesOption = options.find((o) => normalizeText(o) === 'yes');
  const noOption = options.find((o) => normalizeText(o) === 'no');
  if (yesOption || noOption) {
    const cleanNegExact = new Set([
      'no', 'nope', 'nahi', 'nahi hai', 'nahin', 'nahin hai', 'nai', 'ji nahi', 'nahi ji',
      'नहीं', 'नहीं है', 'जी नहीं', 'नहीं जी', 'नही', 'नही है',
      'नाही', 'नाही हो', 'nako',
    ]);
    if (noOption && (cleanNegExact.has(norm) || /^(?:no|nahi|nahin|नहीं|नाही)(?:[\s,]+|$)/.test(norm))) {
      return noOption;
    }
    const cleanPosExact = new Set([
      'yes', 'yeah', 'yep', 'haan', 'han', 'ji', 'ji haan', 'haan ji', 'हाँ', 'जी', 'जी हाँ', 'हाँ जी',
      'हो', 'होय', 'hoy',
    ]);
    if (yesOption && (cleanPosExact.has(norm) || /^(?:yes|haan|han|हाँ|हो|होय)(?:[\s,]+|$)/.test(norm))) {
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
  const words = norm.split(/[\s,.;:!'"‘’“”।()\-/]+/).filter((w) => w.length >= 2);
  let bestOpt: string | null = null;
  let bestScore = 0;

  // Hindi/Hinglish/Marathi time/service aliases
  const aliasMap: Record<string, string[]> = {
    morning: ['subah', 'सुबह', 'savere', 'सवेरे', 'sakali', 'sakal', 'सकाळी', 'सकाळ'],
    afternoon: ['dopahar', 'दोपहर', 'lunch', 'dupari', 'dupar', 'दुपारी', 'दुपार'],
    evening: ['shaam', 'शाम', 'raat', 'रात', 'night', 'sandhyakali', 'sandhyakal', 'संध्याकाळी', 'संध्याकाळ'],
    yes: ['haan', 'han', 'हाँ', 'हो', 'होय', 'hoy'],
    no: ['nahi', 'nahin', 'nai', 'नहीं', 'नाही'],
    cleaning: ['safai', 'clean', 'scaling', 'polish', 'स्वच्छता'],
    consultation: ['checkup', 'check-up', 'doctor', 'dikhaana', 'तपासणी'],
    root: ['rct', 'cavity', 'keeda'],
    rvg: ['xray', 'x-ray', 'scan'],
  };

  for (const opt of options) {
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

export function hasHouseOrLandmarkDetail(address: string): boolean {
  const norm = normalizeText(address);
  if (!norm) return false;
  if (
    /\b(?:flat|apt|apartment|house|home|bungalow|villa|plot|shop|suite|room|floor|wing|tower|bldg|building|society|chs|residency|enclave|complex|arcade|plaza|mall|lane|gali|street|road|rd|cross|main|sector|phase|block|near|opp|opposite|behind|beside|next\s+to|adjacent|landmark|corner)\b/i.test(
      norm
    )
  ) {
    return true;
  }
  if (
    /(?:फ्लॅट|घर|बंगला|इमारत|मजला|विंग|जवळ|समोर|मागे|रोड|रस्ता|लेन|मकान|बिल्डिंग|पास|सामने|पीछे|गली)/u.test(
      norm
    )
  ) {
    return true;
  }
  // Unit / house numbers (excluding 6-digit Indian pincodes)
  const withoutPincode = norm.replace(/\b\d{6}\b/g, ' ');
  if (/(?:^|[\s,#-])(?:no\.?\s*)?\d{1,4}[a-z]?(?:\/\d{1,4}[a-z]?)?(?=$|[\s,])/i.test(withoutPincode)) {
    return true;
  }
  return false;
}

export function mergeAddressWithDetail(existingLocality: string, detail: string): string {
  const loc = existingLocality.trim().replace(/,+$/, '');
  const det = detail.trim().replace(/^,+/, '');
  if (!loc) return det;
  if (!det) return loc;

  const normForCompare = (s: string): string =>
    normalizeText(s)
      .replace(/[.,;:/\-()]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const detNorm = normForCompare(det);
  const locNorm = normForCompare(loc);
  if (!locNorm || detNorm.includes(locNorm)) {
    return det;
  }

  const locSegments = loc
    .split(',')
    .map((seg) => seg.trim())
    .filter(Boolean);

  const remainingSegments: string[] = [];
  const seenSegNorms = new Set<string>();
  for (const seg of locSegments) {
    const segNorm = normForCompare(seg);
    if (!segNorm || seenSegNorms.has(segNorm)) continue;
    seenSegNorms.add(segNorm);
    const segPattern = new RegExp(`(?:^|\\s)${escapeRegExp(segNorm)}(?:$|\\s)`, 'i');
    if (segPattern.test(detNorm)) {
      continue;
    }
    remainingSegments.push(seg);
  }

  if (remainingSegments.length === 0) {
    return det;
  }
  return `${det}, ${remainingSegments.join(', ')}`;
}

export function getAddressDetailPrompt(
  existingLocality: string,
  field: RequestFieldConfig,
  lang: SupportedLanguage
): string {
  if (lang === 'hi') {
    return `मैंने क्षेत्र "${existingLocality}" नोट कर लिया है। कृपया ${field.label} के लिए फ्लैट/मकान नंबर, बिल्डिंग का नाम या पास का कोई लैंडमार्क बताएं।`;
  }
  if (lang === 'hinglish') {
    return `Area "${existingLocality}" note kar liya hai. Please ${field.label} ke liye flat/house number, building name, ya koi nearby landmark bata dijiye.`;
  }
  if (lang === 'mr') {
    return `मी "${existingLocality}" हा परिसर नोंदवला आहे. कृपया ${field.label} साठी फ्लॅट/घर क्रमांक, इमारतीचे नाव किंवा जवळची खूण (landmark) सांगा.`;
  }
  return `I have noted the locality (${existingLocality}). Could you please share the flat/house number, building name, or a nearby landmark for ${field.label}?`;
}

export function formatPhoneDigitsForReadback(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10) {
    return digits.split('').join(' ');
  }
  return phone;
}

export function syncFieldStates(
  requestType: RequestTypeConfig,
  collected: Record<string, string>,
  prevStates: Record<string, FieldLifecycleStatus> | undefined,
  pendingAddressDetailKey?: string | null,
  commitAll = false,
  correctedKeys?: Set<string>
): Record<string, FieldLifecycleStatus> {
  const next: Record<string, FieldLifecycleStatus> = {};
  for (const field of requestType.fields) {
    const hasVal = Boolean(collected[field.key]?.trim());
    if (!hasVal) {
      next[field.key] = 'missing';
      continue;
    }
    if (commitAll) {
      next[field.key] = 'committed';
      continue;
    }
    if (pendingAddressDetailKey === field.key) {
      next[field.key] = 'proposed';
      continue;
    }
    if (correctedKeys?.has(field.key)) {
      next[field.key] = 'validated';
      continue;
    }
    const prev = prevStates?.[field.key];
    next[field.key] = prev === 'confirmed' || prev === 'committed' ? prev : 'validated';
  }
  return next;
}

function prefillFieldsFromMessage(
  text: string,
  requestType: RequestTypeConfig,
  collected: Record<string, string>,
  options?: { excludeBooleanSelectExceptKey?: string | null; now?: Date }
): Record<string, string> {
  const next = { ...collected };

  for (const field of requestType.fields) {
    if (next[field.key]) continue;

    if (field.type === 'phone') {
      const phone = extractPhone(normalizeDigitsForMatching(text));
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
      const todayIST = getIndiaCalendarDate(options?.now);
      const explicitCalendar = parseExplicitCalendarDate(text, todayIST);
      if (explicitCalendar) {
        if (explicitCalendar !== 'invalid_calendar') {
          const explicitPhraseMatch = text.match(
            /(?:(?:sunday|sun|monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat|ravivar|raviwar|somvar|somwar|mangalvar|mangalwar|budhvar|budhwar|guruvar|guruwar|shukravar|shukrawar|shanivar|shaniwar|रविवार|सोमवार|मंगलवार|मंगळवार|बुधवार|गुरुवार|शुक्रवार|शनिवार)[,\s]+)?(?:\d{4}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s*,?\s*\d{4})?|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?(?:\s*,?\s*\d{4})?)/iu
          );
          const candidateDate = explicitPhraseMatch ? explicitPhraseMatch[0].trim() : text;
          const dateRes = validateAndNormalizeDateValue(candidateDate, 'en', options?.now);
          if (dateRes.ok) {
            next[field.key] = dateRes.value;
          }
        }
      } else {
        const normalizedRel = normalizeDateAnswer(text);
        if (normalizedRel === 'Tomorrow' || normalizedRel === 'Today') {
          next[field.key] = normalizedRel;
        } else {
          const allowRelative = !hasNegatedRelativeDate(text) && !/\bday\s+after\s+tomorrow\b/i.test(text);
          const dateMatch = text.match(
            allowRelative
              ? /(?:\b(today|tomorrow|kal|aaj|udya|monday|tuesday|wednesday|thursday|friday|saturday|sunday|somwar|mangalwar|budhwar|guruwar|shukrawar|shaniwar)\b|(?:^|[\s,.;:!?()'"`\-])(कल|आज|उद्या)(?=$|[\s,.;:!?()'"`\-।]))/iu
              : /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|somwar|mangalwar|budhwar|guruwar|shukrawar|shaniwar)\b/iu
          );
          if (dateMatch) {
            const raw = (dateMatch[1] || dateMatch[2] || '').trim();
            const lower = raw.toLowerCase();
            if (lower === 'kal' || raw === 'कल' || raw === 'उद्या' || lower === 'udya' || lower === 'tomorrow') next[field.key] = 'Tomorrow';
            else if (lower === 'aaj' || raw === 'आज' || lower === 'today') next[field.key] = 'Today';
            else if (raw) {
              const dateRes = validateAndNormalizeDateValue(raw.charAt(0).toUpperCase() + raw.slice(1), 'en', options?.now);
              if (dateRes.ok) next[field.key] = dateRes.value;
            }
          }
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
  askedOptionalKeys: string[],
  pendingAddressDetailKey?: string | null
): RequestFieldConfig | null {
  if (pendingAddressDetailKey) {
    const addrField = requestType.fields.find((f) => f.key === pendingAddressDetailKey);
    if (addrField) {
      return addrField;
    }
  }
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
    .map((f) => {
      const displayValue =
        f.type === 'phone' ? formatPhoneDigitsForReadback(collected[f.key]) : collected[f.key];
      return `• ${f.label}: ${displayValue}`;
    });

  const summary = lines.join('\n');

  if (lang === 'hi') {
    return `कृपया अपने "${requestType.confirmationLabel || requestType.name}" का विवरण जांच लें:\n${summary}\n\nक्या मैं यह अनुरोध सबमिट कर दूँ? (पुष्टि के लिए "हाँ" लिखें या नीचे Confirm बटन दबाएं।)`;
  }
  if (lang === 'hinglish') {
    return `Apne "${requestType.confirmationLabel || requestType.name}" ki details check kar lijiye:\n${summary}\n\nKya main yeh request submit kar doon? (Confirm karne ke liye "Haan" likhein ya Confirm button dabayein.)`;
  }
  if (lang === 'mr') {
    return `कृपया तुमच्या "${requestType.confirmationLabel || requestType.name}" विनंतीचा तपशील तपासा:\n${summary}\n\nमी ही विनंती सबमिट करू का? (पुष्टीसाठी "होय" म्हणा किंवा खालील Confirm बटण दाबा.)`;
  }
  return `Please review your ${requestType.confirmationLabel || requestType.name} details:\n${summary}\n\nShould I submit this request now? (Reply "Yes" to confirm, or use the Confirm button.)`;
}

const GENERIC_WORKFLOW_FAQ_WORDS = new Set([
  'appointment', 'booking', 'book', 'service', 'services', 'cleaning', 'checkup',
]);

const PRICING_INQUIRY_KEYWORDS = [
  'fee', 'fees', 'price', 'prices', 'pricing', 'cost', 'costs', 'charge', 'charges',
  'rate', 'rates', 'tariff', 'amount', 'expense', 'estimate', 'rupees',
  'kitna', 'kitne', 'kitni', 'paisa', 'paise', 'kharcha', 'daam', 'dam', 'kiti', 'kharch',
  'फीस', 'फी', 'शुल्क', 'कीमत', 'दाम', 'खर्च', 'खर्चा', 'चार्ज', 'चार्जेस', 'दर',
  'कितना', 'कितने', 'कितनी', 'किती', 'पैसे', 'रुपये',
];

const FAQ_CONCEPT_ALIASES: Array<{ faqTokens: string[]; queryAliases: string[] }> = [
  {
    faqTokens: ['fee', 'fees', 'price', 'cost', 'charge', 'charges', 'rupees'],
    queryAliases: [
      'fee', 'fees', 'price', 'cost', 'charge', 'charges', 'rate', 'rates',
      'kitna', 'kitne', 'kitni', 'kiti', 'paisa', 'paise', 'kharcha', 'kharch', 'daam',
      'शुल्क', 'फीस', 'फी', 'कीमत', 'दाम', 'दर', 'खर्च', 'खर्चा', 'चार्ज', 'चार्जेस',
      'कितना', 'कितने', 'कितनी', 'किती', 'पैसे', 'रुपये', 'डॉक्टर फीस', 'तपासणी शुल्क',
    ],
  },
  {
    faqTokens: ['consultation', 'doctor'],
    queryAliases: [
      'consultation', 'consult', 'checkup', 'check-up',
      'परामर्श', 'कंसल्टेशन', 'कंसल्ट', 'डॉक्टर', 'जांच', 'जाँच', 'तपासणी',
    ],
  },
  {
    faqTokens: ['walk-in', 'walkin'],
    queryAliases: ['walk-in', 'walkin', 'direct', 'वॉक-इन', 'वॉक इन', 'सीधे', 'बिना अपॉइंटमेंट', 'थेट'],
  },
  {
    faqTokens: ['payment', 'upi', 'pay', 'cash', 'card'],
    queryAliases: ['payment', 'pay', 'upi', 'cash', 'card', 'पेमेंट', 'भुगतान', 'यूपीआई', 'नकद', 'रोख', 'कार्ड'],
  },
  {
    faqTokens: ['parking'],
    queryAliases: ['parking', 'पार्किंग', 'गाड़ी', 'गाडी', 'बाइक', 'स्कूटर'],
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

function formatOperatingHoursReply(
  business: BusinessConfig,
  lang: SupportedLanguage
): { matched: true; intent: 'operating_hours'; reply: string } {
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
  if (lang === 'mr') {
    return {
      matched: true,
      intent: 'operating_hours',
      reply: `${business.name} च्या कामकाजाच्या वेळा:\n${sampleHours}\nबंद दिवस: ${closedText}.`,
    };
  }
  return {
    matched: true,
    intent: 'operating_hours',
    reply: `Our operating hours at ${business.name} are:\n${sampleHours}\nClosed: ${closedText}.`,
  };
}

function formatFaqResult(
  faq: BusinessConfig['faqs'][number],
  lang: SupportedLanguage
): { matched: true; intent: 'faq'; reply: string } {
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
  if (lang === 'mr') {
    const localized = faq.answerMr?.trim();
    if (localized) {
      return {
        matched: true,
        intent: 'faq',
        reply: `${localized}\n\nजर तुम्हाला हवे असेल, तर मी यासाठी विनंती देखील नोंदवू शकते.`,
      };
    }
    return { matched: true, intent: 'faq', reply: faq.answer };
  }
  return { matched: true, intent: 'faq', reply: faq.answer };
}

function formatServiceResult(
  srv: BusinessConfig['services'][number],
  lang: SupportedLanguage,
  pricingContext: boolean
): { matched: true; intent: 'service_detail' | 'service_price_unavailable'; serviceName: string; reply: string } {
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
    if (lang === 'mr') {
      return {
        matched: true,
        intent: 'service_price_unavailable',
        serviceName: srv.name,
        reply: `${srv.name} चे शुल्क सध्या उपलब्ध नाही. अचूक माहितीसाठी कृपया आमच्या टीमशी बोला किंवा "Request Human Assistance" वापरा.`,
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
  if (lang === 'mr') {
    return {
      matched: true,
      intent: 'service_detail',
      serviceName: srv.name,
      reply: `${info}\n\nतुम्हाला या सेवेसाठी विनंती नोंदवायची आहे का?`,
    };
  }
  return {
    matched: true,
    intent: 'service_detail',
    serviceName: srv.name,
    reply: `${info}\n\nWould you like to submit a request for this service?`,
  };
}

function formatServicesListReply(
  business: BusinessConfig,
  lang: SupportedLanguage
): { matched: true; intent: 'services_list'; reply: string } {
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
  if (lang === 'mr') {
    return {
      matched: true,
      intent: 'services_list',
      reply: `${business.name} मध्ये उपलब्ध प्रमुख सेवा:\n${listText}`,
    };
  }
  return {
    matched: true,
    intent: 'services_list',
    reply: `Here are the services offered at ${business.name}:\n${listText}`,
  };
}

function formatContactInfoReply(
  business: BusinessConfig,
  lang: SupportedLanguage
): { matched: true; intent: 'contact_info'; reply: string } {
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
  if (lang === 'mr') {
    return {
      matched: true,
      intent: 'contact_info',
      reply: `आमचा पत्ता: ${business.address}\nसंपर्क क्रमांक: ${business.phone}`,
    };
  }
  return {
    matched: true,
    intent: 'contact_info',
    reply: `You can reach ${business.name} at ${business.address} or call ${business.phone}.`,
  };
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
    'khula', 'khulta', 'band', 'samay', 'baje', 'sunday', 'saturday',
    'समय', 'खुला', 'बंद', 'कब', 'बजे', 'टाइम', 'वेळ', 'वेळा', 'उघडे', 'कधी',
  ];
  if (hoursKeywords.some((k) => norm.includes(k))) {
    return formatOperatingHoursReply(business, lang);
  }

  // 2. Compute best FAQ match (with multilingual concept aliases)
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

  // 3. Compute best configured service match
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

  // 4. For pricing inquiries, prioritize a specifically identified service over the generic fee FAQ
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
        norm.includes('तपासणी') ||
        norm.includes('डॉक्टर फीस'));

    if (isConsultationFaqTopic && bestFaq) {
      return formatFaqResult(bestFaq, lang);
    }
    return formatServiceResult(matchedService, lang, true);
  }

  // 5. Standard FAQ match
  if (bestFaq && bestFaqScore >= 2) {
    return formatFaqResult(bestFaq, lang);
  }

  // 6. Standard service detail / list check
  if (matchedService && bestServiceScore >= 2) {
    return formatServiceResult(matchedService, lang, pricingQuery);
  }

  const serviceIntentWords = [
    'service', 'services', 'treatment', 'offer', 'menu', 'list', 'kya karte',
    'kya hota', 'suvidha', 'सेवा', 'क्या करते', 'सुविधा', 'उपचार',
  ];

  if (serviceIntentWords.some((k) => norm.includes(k))) {
    return formatServicesListReply(business, lang);
  }

  // 7. Address / contact info check
  if (
    ['address', 'location', 'where', 'phone', 'contact', 'number', 'पता', 'कहाँ', 'पत्ता', 'कुठे'].some((k) =>
      norm.includes(k)
    )
  ) {
    return formatContactInfoReply(business, lang);
  }

  return { matched: false, reply: '' };
}

const GENERIC_DEVANAGARI_SYNONYMS: Record<string, string[]> = {
  book: ['बुक', 'बुकिंग', 'नोंदणी', 'नोंदवा', 'नोंदवायचे', 'नोंदवायची'],
  booking: ['बुकिंग', 'बुक', 'नोंदणी'],
  appointment: ['अपॉइंटमेंट', 'मुलाकात', 'भेट'],
  schedule: ['शेड्यूल', 'वेळ'],
  request: ['अनुरोध', 'रिक्वेस्ट', 'विनंती'],
  visit: ['विज़िट', 'आना', 'भेट'],
  order: ['ऑर्डर'],
  inquiry: ['पूछताछ', 'जानकारी', 'चौकशी', 'माहिती'],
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

  const hasFirstPerson =
    /\b(?:my|mera|meri|mere|hamara|humara|humari|majha|majhi|majhe|mazha|mazhi|mazhe)\b/i.test(norm) ||
    /(?:मेरा|मेरी|मेरे|हमारा|हमारी|माझा|माझी|माझं|माझे|आमचा|आमची)/.test(norm);

  if (/\b(?:walk-?in|walkin|walkins)\b/i.test(norm) && !hasFirstPerson) {
    return false;
  }

  const hasRequestEntity =
    /\b(?:appointment|booking|request|slot)\b/i.test(norm) ||
    /(?:अपॉइंटमेंट|बुकिंग|अनुरोध|रिक्वेस्ट|विनंती|भेट)/.test(norm);

  const hasStatusOrCompletionCue =
    /\b(?:status|booked|confirmed|approved|submitted|pending|done|complete|completed|ho gaya|ho gayi|hua|hui|mila|mili|fix hua|fix ho gaya|jhala|jhali)\b/i.test(norm) ||
    /\b(?:book|confirm|submit|approve)\s+(?:ho\s+gaya|ho\s+gayi|hua|hui|gaya|gayi|jhala|jhali)\b/i.test(norm) ||
    /(?:स्टेटस|स्थिति|स्थिती|बुक\s+हो\s+गया|बुक\s+हो\s+गई|बुक\s+हुआ|कन्फर्म\s+हुआ|कन्फर्म\s+हो\s+गया|कन्फर्म\s+हो\s+गई|दर्ज\s+हुआ|सबमिट\s+हुआ|हुआ\s+क्या|हो\s+गया\s+क्या|झालं\s+का|झाली\s+का|झाला\s+का|नोंदवली\s+गेली\s+का|पुष्टी\s+झाली\s+का)/.test(norm);

  if (hasStatusOrCompletionCue && (hasRequestEntity || hasFirstPerson)) {
    return true;
  }

  if (/\b(?:what\s+is\s+the\s+status|check\s+(?:the\s+)?status|is\s+it\s+(?:booked|confirmed)|has\s+it\s+been\s+(?:booked|confirmed))\b/i.test(norm)) {
    return true;
  }

  return false;
}

function buildSubmittedStatusReply(
  business: BusinessConfig,
  lang: SupportedLanguage,
  refId: string | null,
  linkedStatus: ServiceRequestRecord['status']
): string {
  const refText = refId ? ` (Ref: ${refId})` : '';
  if (linkedStatus === 'needs_info') {
    if (lang === 'hi') {
      return `आपका अनुरोध${refText} सबमिट हो चुका है, लेकिन आपका अपॉइंटमेंट अभी कन्फर्म या बुक नहीं हुआ है। ${business.name} की टीम को आगे की पुष्टि के लिए कुछ अतिरिक्त जानकारी चाहिए।`;
    }
    if (lang === 'hinglish') {
      return `Aapka request${refText} submit ho chuka hai, lekin appointment abhi confirm ya book nahi hua hai. ${business.name} ki team ko confirm karne ke liye thodi aur details chahiye.`;
    }
    if (lang === 'mr') {
      return `तुमची विनंती${refText} सबमिट झाली आहे, पण अपॉइंटमेंट अद्याप कन्फर्म झालेली नाही. पुढील पुष्टीसाठी ${business.name} च्या टीमला काही अतिरिक्त माहिती हवी आहे.`;
    }
    return `Your request${refText} has been submitted, and is not confirmed or booked yet. ${business.name} needs a bit more information before confirming it.`;
  }
  if (linkedStatus === 'escalated') {
    if (lang === 'hi') {
      return `आपका अनुरोध${refText} सबमिट हो चुका है और मानव समीक्षा के लिए आगे भेजा गया है; अपॉइंटमेंट अभी कन्फर्म या बुक नहीं हुआ है।`;
    }
    if (lang === 'hinglish') {
      return `Aapka request${refText} submit ho chuka hai aur team callback ke liye mark hai; appointment abhi confirm ya book nahi hua hai.`;
    }
    if (lang === 'mr') {
      return `तुमची विनंती${refText} सबमिट झाली आहे आणि टीमच्या कॉलबॅकसाठी पाठवली आहे; अपॉइंटमेंट अद्याप कन्फर्म झालेली नाही.`;
    }
    return `Your request${refText} has been submitted and flagged for staff follow-up; it is not confirmed or booked as an appointment yet.`;
  }
  if (linkedStatus === 'approved') {
    if (lang === 'hi') {
      return `आपका अनुरोध${refText} ${business.name} की टीम द्वारा स्वीकृत (approved) हो चुका है।`;
    }
    if (lang === 'hinglish') {
      return `Aapka request${refText} ${business.name} ki team ne approve kar diya hai.`;
    }
    if (lang === 'mr') {
      return `तुमची विनंती${refText} ${business.name} च्या टीमने मंजूर (approved) केली आहे.`;
    }
    return `Your request${refText} has been reviewed and approved by ${business.name}.`;
  }
  if (linkedStatus === 'rejected') {
    if (lang === 'hi') {
      return `आपका सबमिट किया गया अनुरोध${refText} स्वीकार नहीं किया जा सका। यदि आप नया अनुरोध दर्ज करना चाहते हैं, तो कृपया बताएं।`;
    }
    if (lang === 'hinglish') {
      return `Aapka submitted request${refText} confirm nahi ho paaya. Agar aap naya slot try karna chahein toh batayein.`;
    }
    if (lang === 'mr') {
      return `तुमची सबमिट केलेली विनंती${refText} मंजूर होऊ शकली नाही. तुम्हाला नवीन विनंती नोंदवायची असल्यास कृपया सांगा.`;
    }
    return `Your submitted request${refText} could not be approved by the clinic. Let me know if you would like to submit a new request.`;
  }
  if (lang === 'hi') {
    return `आपका अनुरोध${refText} सफलतापूर्वक सबमिट हो चुका है, लेकिन आपका अपॉइंटमेंट अभी कन्फर्म या बुक नहीं हुआ है। ${business.name} की टीम इसे जांचकर शीघ्र ही पुष्टि करेगी।`;
  }
  if (lang === 'hinglish') {
    return `Aapka request${refText} submit ho chuka hai, lekin appointment abhi confirm ya book nahi hua hai. ${business.name} ki team ise review karke jald hi confirm karegi.`;
  }
  if (lang === 'mr') {
    return `तुमची विनंती${refText} यशस्वीरित्या सबमिट झाली आहे, पण अपॉइंटमेंट अद्याप कन्फर्म झालेली नाही. ${business.name} ची टीम तपासणी करून लवकरच पुष्टी करेल.`;
  }
  return `Your request${refText} has been submitted, but your appointment is not confirmed or booked yet. The ${business.name} team still needs to review and confirm it.`;
}

function buildAlreadyEscalatedAck(
  business: BusinessConfig,
  lang: SupportedLanguage,
  linkedRequestId: string | null
): string {
  const refLabel = linkedRequestId ? ` (${linkedRequestId})` : '';
  if (lang === 'hi') {
    return `आपका अनुरोध${refLabel} पहले ही हमारी टीम के पास प्राथमिकता पर भेजा जा चुका है। ${business.escalationRules.callbackSlaText}। यदि आप नया अनुरोध शुरू करना चाहते हैं तो "Reset Chat" दबाएं।`;
  }
  if (lang === 'hinglish') {
    return `Aapka request${refLabel} pehle hi hamari team ko human callback ke liye bheja ja chuka hai (${business.escalationRules.callbackSlaText}). Naya request start karne ke liye "Reset Chat" use karein.`;
  }
  if (lang === 'mr') {
    return `तुमची विनंती${refLabel} आधीच आमच्या टीमकडे कॉलबॅकसाठी पाठवली गेली आहे (${business.escalationRules.callbackSlaText}). नवीन विनंती सुरू करण्यासाठी "Reset Chat" वापरा.`;
  }
  return `Your conversation${refLabel} is already flagged for human callback (${business.escalationRules.callbackSlaText}). Use "Reset Chat" if you want to start a separate request.`;
}

function buildRequestSubmittedReply(
  business: BusinessConfig,
  reqType: RequestTypeConfig,
  reqId: string,
  lang: SupportedLanguage
): string {
  if (lang === 'hi') {
    return `धन्यवाद! आपका "${reqType.name}" अनुरोध (Ref: ${reqId}) सफलतापूर्वक दर्ज हो गया है। हमारे टीम से शीघ्र ही पुष्टि मिलेगी।`;
  }
  if (lang === 'hinglish') {
    return `Shukriya! Aapka "${reqType.name}" request (Ref: ${reqId}) submit ho gaya hai. Hamari team jald hi confirm karegi.`;
  }
  if (lang === 'mr') {
    return `धन्यवाद! तुमची "${reqType.name}" विनंती (Ref: ${reqId}) यशस्वीरित्या नोंदवली गेली आहे. आमची टीम लवकरच पुष्टी करेल.`;
  }
  return `Thank you! Your ${reqType.name} request (Ref: ${reqId}) has been submitted to ${business.name}. Our team will review and confirm shortly.`;
}

function buildCancelDraftReply(lang: SupportedLanguage, duringCollection: boolean): string {
  if (duringCollection) {
    if (lang === 'hi') return 'ठीक है, मैंने यह अनुरोध रोक दिया है। आप जब चाहें फिर से शुरू कर सकते हैं।';
    if (lang === 'hinglish') return 'Theek hai, maine request cancel kar di hai. Jab chahein phir se start kar sakte hain.';
    if (lang === 'mr') return 'ठीक आहे, मी ही विनंती रद्द केली आहे. तुम्हाला हवे तेव्हा पुन्हा सुरू करू शकता.';
    return 'Alright, I have cancelled this request. Feel free to start again anytime.';
  }
  if (lang === 'hi') return 'ठीक है, मैंने यह ड्राफ़्ट रद्द कर दिया है। अगर आपको कुछ और पूछना या बुक करना हो तो बताएं।';
  if (lang === 'hinglish') return 'Theek hai, maine yeh draft cancel kar diya hai. Agar aapko kuch aur poochna ya book karna ho toh batayein.';
  if (lang === 'mr') return 'ठीक आहे, मी हा मसुदा रद्द केला आहे. तुम्हाला आणखी काही विचारायचे किंवा बुक करायचे असल्यास सांगा.';
  return 'No problem, I have cancelled that draft. Let me know if you need anything else.';
}

function buildStartRequestIntro(reqType: RequestTypeConfig, lang: SupportedLanguage): string {
  if (lang === 'hi') return `ज़रूर, मैं आपका "${reqType.name}" अनुरोध दर्ज करने में मदद करूँगी।`;
  if (lang === 'hinglish') return `Bilkul, main aapka "${reqType.name}" request start kar rahi hoon.`;
  if (lang === 'mr') return `नक्कीच, मी तुमची "${reqType.name}" विनंती नोंदवण्यात मदत करते.`;
  return `I would be glad to help with your ${reqType.name}.`;
}

function buildRequiredFieldWarning(field: RequestFieldConfig, lang: SupportedLanguage): string {
  if (lang === 'hi') return `अनुरोध दर्ज करने के लिए यह जानकारी आवश्यक है। ${getFieldPrompt(field, 'hi')}`;
  if (lang === 'hinglish') return `Request submit karne ke liye yeh detail zaroori hai. ${getFieldPrompt(field, 'hinglish')}`;
  if (lang === 'mr') return `विनंती सबमिट करण्यासाठी ही माहिती आवश्यक आहे. ${getFieldPrompt(field, 'mr')}`;
  return `This detail is required to submit your request. ${getFieldPrompt(field, 'en')}`;
}

function buildInvalidSelectMsg(options: string[], lang: SupportedLanguage): string {
  const optsText = options.join(', ');
  if (lang === 'hi') return `कृपया दिए गए विकल्पों में से एक चुनें: ${optsText}`;
  if (lang === 'hinglish') return `Please in options mein se ek select karein: ${optsText}`;
  if (lang === 'mr') return `कृपया दिलेल्या पर्यायांपैकी एक निवडा: ${optsText}`;
  return `Please choose one of the available options: ${optsText}`;
}

function buildInvalidPhoneMsg(lang: SupportedLanguage): string {
  if (lang === 'hi') return 'कृपया सही मोबाइल नंबर बताएं (जैसे 9876543210)।';
  if (lang === 'hinglish') return 'Please sahi mobile number batayein (jaise 9876543210).';
  if (lang === 'mr') return 'कृपया वैध मोबाईल नंबर सांगा (उदा. 9876543210).';
  return 'Please share a valid mobile number (e.g., 9876543210).';
}

function buildInterpreterRetryReply(lang: SupportedLanguage): string {
  if (lang === 'hi') {
    return 'माफ़ कीजिए, अभी आपका संदेश पूरी तरह समझना या प्रोसेस करना संभव नहीं हो सका। आपकी पिछली जानकारी सुरक्षित है—कृपया अपनी बात थोड़े स्पष्ट शब्दों में दोबारा कहें या भेजें।';
  }
  if (lang === 'hinglish') {
    return 'Maaf kijiye, abhi aapka message process karne mein problem aayi. Aapki ab tak ki details safe hain—please apni baat clear words mein dobara bhejein.';
  }
  if (lang === 'mr') {
    return 'माफ करा, सध्या तुमचा संदेश नीट समजू शकले नाही किंवा सेवेत अडचण आली. तुमची आतापर्यंतची माहिती सुरक्षित आहे—कृपया पुन्हा एकदा स्पष्टपणे सांगा किंवा पाठवा.';
  }
  return 'Sorry, I could not process that clearly right now. Your progress so far is preserved—please rephrase or send your message again.';
}

function buildClarificationReply(
  business: BusinessConfig,
  lang: SupportedLanguage,
  candidateServices: BusinessConfig['services'],
  isPricing: boolean,
  pendingField: RequestFieldConfig | null,
  pendingAddressDetailKey: string | null,
  collectedData: Record<string, string>
): string {
  let mainText = '';
  if (candidateServices.length >= 2) {
    const list = candidateServices
      .map((s) => (isPricing ? `${s.name} (${s.price})` : s.name))
      .join(', ');
    if (lang === 'hi') {
      mainText = `कृपया स्पष्ट करें कि आप इनमें से किस सेवा के बारे में पूछ रहे हैं: ${list}।`;
    } else if (lang === 'hinglish') {
      mainText = `Please clear karein ki aap inmein se kis service ke baare mein pooch rahe hain: ${list}.`;
    } else if (lang === 'mr') {
      mainText = `कृपया स्पष्ट करा की तुम्हाला यापैकी कोणत्या सेवेबद्दल माहिती हवी आहे: ${list}.`;
    } else {
      mainText = `Could you clarify which service you mean: ${list}?`;
    }
  } else if (isPricing) {
    const topServices = business.services.slice(0, 5).map((s) => s.name).join(', ');
    if (lang === 'hi') {
      mainText = topServices
        ? `हम अलग-अलग सेवाओं के लिए अलग शुल्क लेते हैं। कृपया बताएं कि आप किस सेवा का शुल्क जानना चाहते हैं (जैसे ${topServices})?`
        : 'कृपया बताएं कि आप किस सेवा या परामर्श का शुल्क जानना चाहते हैं?';
    } else if (lang === 'hinglish') {
      mainText = topServices
        ? `Har service ka charge alag hota hai. Please batayein aap kis service ki fee pooch rahe hain (jaise ${topServices})?`
        : 'Please batayein aap kis service ya consultation ka fee pooch rahe hain?';
    } else if (lang === 'mr') {
      mainText = topServices
        ? `प्रत्येक सेवेचे शुल्क वेगळे असते. कृपया तुम्ही कोणत्या सेवेचे शुल्क विचारत आहात ते सांगा (उदा. ${topServices})?`
        : 'कृपया तुम्ही कोणत्या सेवेचे किंवा तपासणीचे शुल्क विचारत आहात ते सांगा?';
    } else {
      mainText = topServices
        ? `Charges depend on the specific service. Could you share which service you would like pricing for (such as ${topServices})?`
        : 'Could you please specify which service you would like pricing information for?';
    }
  } else {
    const reqNames = business.requestTypes.map((r) => r.name).join(', ') || 'a service request';
    if (lang === 'hi') {
      mainText = `मैं आपकी बात पूरी तरह समझ नहीं सकी। आप ${business.name} की सेवाओं, समय, शुल्क के बारे में पूछ सकते हैं या "${reqNames}" शुरू कर सकते हैं।`;
    } else if (lang === 'hinglish') {
      mainText = `Main aapki baat poori tarah samajh nahi paayi. Aap ${business.name} ki services, timings, fees pooch sakte hain ya "${reqNames}" start kar sakte hain.`;
    } else if (lang === 'mr') {
      mainText = `मला तुमचा संदेश नीट समजला नाही. तुम्ही ${business.name} च्या सेवा, वेळा, शुल्क याबद्दल विचारू शकता किंवा "${reqNames}" सुरू करू शकता.`;
    } else {
      mainText = `I did not quite catch that. You can ask about ${business.name}'s services, hours, or fees, or start ${reqNames}.`;
    }
  }

  if (pendingAddressDetailKey && pendingField && pendingField.key === pendingAddressDetailKey && collectedData[pendingField.key]) {
    return `${mainText}\n\n${getAddressDetailPrompt(collectedData[pendingField.key], pendingField, lang)}`;
  }
  if (pendingField) {
    return `${mainText}\n\n${getFieldPrompt(pendingField, lang)}`;
  }
  return mainText;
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
  else if (lang === 'mr') {
    escalationText =
      business.escalationRules.escalationMessageMr?.trim() ||
      business.escalationRules.escalationMessageEn;
  }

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

  const nextFieldStates = activeReq
    ? syncFieldStates(activeReq, collected, session.fieldStates, null, false)
    : session.fieldStates || {};

  const nextSession: ConversationSession = {
    ...session,
    state: 'escalated',
    collectedData: collected,
    fieldStates: nextFieldStates,
    pendingFieldKey: null,
    pendingAddressDetailKey: null,
    messages: msgList,
    linkedRequestId: reqId,
    updatedAt: now,
  };

  return { session: nextSession, createdOrUpdatedRequest: requestRecord };
}

function findMatchingRequestTypeForServiceOffer(
  business: BusinessConfig,
  offeredServiceName: string | undefined
): {
  offerReqType: RequestTypeConfig | null;
  matchedServiceFieldKey: string | null;
  matchedServiceFieldValue: string | null;
} {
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

  return { offerReqType, matchedServiceFieldKey, matchedServiceFieldValue };
}

function resolveMatchedServiceField(
  reqType: RequestTypeConfig,
  business: BusinessConfig,
  matchedServiceId: string | null | undefined
): { field: RequestFieldConfig; value: string } | null {
  if (!matchedServiceId) return null;
  const srv = business.services.find((s) => s.id === matchedServiceId);
  if (!srv) return null;

  const isBooleanField = (f: RequestFieldConfig) =>
    f.type === 'select' &&
    f.options.length === 2 &&
    f.options.some((o) => normalizeText(o) === 'yes') &&
    f.options.some((o) => normalizeText(o) === 'no');

  const selectFields = reqType.fields.filter(
    (f) => f.type === 'select' && f.options.length > 0 && !isBooleanField(f)
  );

  // 1. Exact option match on any non-boolean select field (prioritizing service-named fields)
  const sortedSelectFields = [...selectFields].sort((a, b) => {
    const aNamed = /(?:^|_)service|\bservice\b|\btreatment\b/i.test(`${a.key} ${a.label}`) ? 0 : 1;
    const bNamed = /(?:^|_)service|\bservice\b|\btreatment\b/i.test(`${b.key} ${b.label}`) ? 0 : 1;
    return aNamed - bNamed;
  });

  for (const f of sortedSelectFields) {
    const exact = f.options.find((o) => normalizeText(o) === normalizeText(srv.name));
    if (exact) return { field: f, value: exact };
  }

  // 2. Fuzzy/keyword match against service-option select fields
  for (const f of sortedSelectFields) {
    const matchedOpt = matchSelectOption(srv.name, f.options);
    if (matchedOpt) return { field: f, value: matchedOpt };
  }

  // 3. Dedicated text service field fallback
  const namedServiceField = reqType.fields.find(
    (f) => f.type !== 'select' && (/(?:^|_)service(?:_name|_type)?$/i.test(f.key) || /\bservice\b/i.test(f.label))
  );
  if (namedServiceField) {
    return { field: namedServiceField, value: srv.name };
  }

  return null;
}

function buildCorrectionClarificationMsg(lang: SupportedLanguage): string {
  if (lang === 'hi') {
    return 'कृपया स्पष्ट रूप से बताएं कि आप किस विवरण को बदलना चाहते हैं और नया मान क्या रखना है (जैसे नया मोबाइल नंबर या तारीख)।';
  }
  if (lang === 'hinglish') {
    return 'Please clear batayein ki aap kaunsi detail change karna chahte hain aur naya value kya hai (jaise naya mobile number ya date).';
  }
  if (lang === 'mr') {
    return 'कृपया कोणता तपशील बदलायचा आहे आणि नवीन माहिती काय ठेवायची आहे ते स्पष्ट सांगा (उदा. नवीन मोबाईल नंबर किंवा तारीख).';
  }
  return 'Could you please specify which detail you would like to update and repeat the new value?';
}

interface WorkflowDiagnosticEvent {
  stateBeforeInterpretation: ConversationSession['state'];
  interpreterIntent: string;
  matchedRequestTypeId: string | null;
  matchedServiceId: string | null;
  updatedFieldKeys: string[];
  usedDeterministicFallback: boolean;
  guardBlocked: string | null;
}

function logWorkflowDiagnostics(diag: WorkflowDiagnosticEvent): void {
  const isProd = process.env.NODE_ENV === 'production';
  if (isProd) return;
  const isTest = process.env.NODE_ENV === 'test' || process.argv.includes('--test');
  if (isTest && process.env.BOLODESK_DEBUG_WORKFLOW !== 'true') return;
  console.debug('[bolodesk:workflow]', JSON.stringify(diag));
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
    now?: Date;
  }
): EngineProcessResult {
  const text = rawText.trim();
  const now = new Date().toISOString();

  const detectedLang =
    options?.explicitAction || options?.explicitRequestTypeId
      ? session.language
      : detectLanguageFromText(text, session.language, business.supportedLanguages);

  const customerMsg: ChatMessage = {
    id: uid('msg'),
    role: 'customer',
    content: text,
    language: detectedLang,
    timestamp: now,
  };

  const workingSession: ConversationSession = {
    ...session,
    language: detectedLang,
    messages: [...session.messages, customerMsg],
    updatedAt: now,
  };

  // 1. Check escalation rules first (urgent keywords or explicit human request)
  const urgentMatch = matchesAnyPhrase(text, business.escalationRules.autoEscalateUrgentKeywords);
  if (urgentMatch) {
    return escalateConversationSession(
      workingSession,
      business,
      `Urgent keyword detected: "${urgentMatch}"`,
      generateReqId,
      undefined,
      options?.existingLinkedRequest
    );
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

  const replyWith = (
    content: string,
    nextState: ConversationSession['state'],
    overrides?: Partial<ConversationSession>,
    createdOrUpdatedRequest: ServiceRequestRecord | null = null,
    intent?: string,
    extraMetadata?: { serviceName?: string; candidateServices?: string[] }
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
            ...(extraMetadata?.candidateServices ? { candidateServices: extraMetadata.candidateServices } : {}),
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

  // Guard: an already-submitted conversation must never create a second duplicate submission
  if (workingSession.state === 'submitted' && !options?.explicitRequestTypeId && options?.explicitAction === 'confirm') {
    const linked = options?.existingLinkedRequest;
    const refId = linked?.id || workingSession.linkedRequestId || null;
    const linkedStatus = linked?.status || 'pending';
    return replyWith(
      buildSubmittedStatusReply(business, workingSession.language, refId, linkedStatus),
      'submitted',
      undefined,
      null,
      'request_status'
    );
  }

  // 2. If user is awaiting confirmation
  if (workingSession.state === 'awaiting_confirmation' && workingSession.activeRequestTypeId) {
    const activeReq = business.requestTypes.find((r) => r.id === workingSession.activeRequestTypeId);
    if (activeReq) {
      const submitAwaitingConfirmation = (): EngineProcessResult => {
        const reqId = generateReqId();
        const data = workingSession.collectedData;
        const nameKey = activeReq.fields.find((f) => f.key.includes('name'))?.key;
        const phoneKey = activeReq.fields.find((f) => f.type === 'phone')?.key;
        const customerName = (nameKey && data[nameKey]) || data.patient_name || data.customer_name || 'Customer';
        const customerPhone = (phoneKey && data[phoneKey]) || data.mobile_number || 'Not provided';

        const confirmReply = buildRequestSubmittedReply(business, activeReq, reqId, workingSession.language);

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
            fieldStates: syncFieldStates(activeReq, data, workingSession.fieldStates, null, true),
            pendingFieldKey: null,
            pendingAddressDetailKey: null,
            linkedRequestId: reqId,
            messages: finalTranscript,
            updatedAt: new Date().toISOString(),
          },
          createdOrUpdatedRequest: newRequest,
        };
      };

      if (options?.explicitAction === 'confirm') {
        return submitAwaitingConfirmation();
      }

      const isConfirmationCancel =
        isExplicitCancellation(text) ||
        CANCEL_WORDS.some((w) => {
          const nw = normalizeText(w);
          const norm = normalizeText(text);
          return norm === nw || norm.startsWith(`${nw} `) || norm.includes(` ${nw}`);
        });

      if (options?.explicitAction === 'cancel' || (isConfirmationCancel && !hasExplicitCorrectionCue(text))) {
        return replyWith(buildCancelDraftReply(workingSession.language, false), 'idle', {
          activeRequestTypeId: null,
          collectedData: {},
          fieldStates: {},
          pendingFieldKey: null,
          pendingAddressDetailKey: null,
          askedOptionalKeys: [],
        });
      }

      // Check field updates / correction cues BEFORE natural-language confirmation
      const isBooleanSelectField = (field: RequestFieldConfig): boolean =>
        field.type === 'select' &&
        field.options.length > 0 &&
        field.options.length <= 2 &&
        field.options.every((opt) => /^(?:yes|no|हाँ|नहीं|होय|नाही)$/iu.test(opt.trim()));
      const updated = prefillFieldsFromMessage(text, activeReq, {}, { now: options?.now });
      const rawNormForConfirm = normalizeForGrounding(text);
      const rawTokensForConfirm = tokenizeForGrounding(text);
      const changedEntries = Object.entries(updated).filter(([k, v]) => {
        if (!v || v === workingSession.collectedData[k]) return false;
        const field = activeReq.fields.find((f) => f.key === k);
        if (field && isBooleanSelectField(field)) {
          const mentionsField =
            containsGroundedPhraseOrTokens(rawNormForConfirm, rawTokensForConfirm, field.label) ||
            /\b(?:visit|first\s*time)\b/i.test(text);
          if (!hasExplicitCorrectionCue(text) && !mentionsField) {
            return false;
          }
        }
        return true;
      });
      if (changedEntries.length > 0) {
        const merged = { ...workingSession.collectedData };
        const correctedKeys = new Set<string>();
        for (const [k, v] of changedEntries) {
          merged[k] = v;
          correctedKeys.add(k);
        }
        return replyWith(
          buildConfirmationText(activeReq, merged, workingSession.language),
          'awaiting_confirmation',
          {
            collectedData: merged,
            fieldStates: syncFieldStates(activeReq, merged, workingSession.fieldStates, null, false, correctedKeys),
          }
        );
      }

      if (hasExplicitCorrectionCue(text)) {
        return replyWith(
          buildCorrectionClarificationMsg(workingSession.language),
          'awaiting_confirmation',
          undefined,
          null,
          'clarification_needed'
        );
      }

      if (isExplicitNaturalConfirmation(text)) {
        return submitAwaitingConfirmation();
      }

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
        return replyWith(buildCancelDraftReply(workingSession.language, true), 'idle', {
          activeRequestTypeId: null,
          collectedData: {},
          fieldStates: {},
          pendingFieldKey: null,
          pendingAddressDetailKey: null,
          askedOptionalKeys: [],
        });
      }

      const pendingField = activeReq.fields.find((f) => f.key === workingSession.pendingFieldKey);
      const collected = { ...workingSession.collectedData };
      const askedOptional = [...workingSession.askedOptionalKeys];
      let nextPendingAddressDetailKey: string | null = workingSession.pendingAddressDetailKey || null;

      const answerSideFaqIfGenuine = (): EngineProcessResult | null => {
        if (!pendingField) return null;
        const sideFaq = answerBusinessQuestion(text, business, workingSession.language, {
          strictQuestionOnly: true,
        });
        if (sideFaq.matched) {
          const promptAgain =
            nextPendingAddressDetailKey === pendingField.key && collected[pendingField.key]
              ? getAddressDetailPrompt(collected[pendingField.key], pendingField, workingSession.language)
              : getFieldPrompt(pendingField, workingSession.language);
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
          return replyWith(
            buildRequiredFieldWarning(pendingField, workingSession.language),
            'collecting_fields'
          );
        }

        if (pendingField.type === 'select' && pendingField.options.length > 0) {
          const hasNoOption = pendingField.options.some((o) => normalizeText(o) === 'no');
          if (!pendingField.required && (isExplicitSkip(text) || (!hasNoOption && isOptionalNegativeOrSkip(text)))) {
            if (!askedOptional.includes(pendingField.key)) {
              askedOptional.push(pendingField.key);
            }
            skippedPendingField = true;
          } else {
            if (looksLikeQuestionOrInfoInquiry(text)) {
              const faqRes = answerSideFaqIfGenuine();
              if (faqRes) return faqRes;
            }
            const matchedOption = matchSelectOption(text, pendingField.options);
            if (!matchedOption) {
              const faqRes = answerSideFaqIfGenuine();
              if (faqRes) return faqRes;
              return replyWith(
                buildInvalidSelectMsg(pendingField.options, workingSession.language),
                'collecting_fields'
              );
            }
            collected[pendingField.key] = matchedOption;
          }
        } else if (!pendingField.required && isOptionalNegativeOrSkip(text)) {
          if (!askedOptional.includes(pendingField.key)) {
            askedOptional.push(pendingField.key);
          }
          if (nextPendingAddressDetailKey === pendingField.key) {
            nextPendingAddressDetailKey = null;
          }
          skippedPendingField = true;
        } else if (pendingField.type === 'phone') {
          const phone = extractPhone(text);
          if (!phone) {
            const faqRes = answerSideFaqIfGenuine();
            if (faqRes) return faqRes;
            return replyWith(buildInvalidPhoneMsg(workingSession.language), 'collecting_fields');
          }
          collected[pendingField.key] = phone;
        } else if (pendingField.type === 'date') {
          const faqRes = answerSideFaqIfGenuine();
          if (faqRes) return faqRes;
          const dateRes = validateAndNormalizeDateValue(text, workingSession.language, options?.now);
          if (!dateRes.ok) {
            return replyWith(
              dateRes.errorMessage || getFieldPrompt(pendingField, workingSession.language),
              'collecting_fields'
            );
          }
          collected[pendingField.key] = dateRes.value;
        } else if (pendingField.type === 'address') {
          const faqRes = answerSideFaqIfGenuine();
          if (faqRes) return faqRes;

          if (nextPendingAddressDetailKey === pendingField.key && collected[pendingField.key]) {
            const mergedAddr = mergeAddressWithDetail(collected[pendingField.key], text);
            if (!hasHouseOrLandmarkDetail(mergedAddr)) {
              return replyWith(
                getAddressDetailPrompt(collected[pendingField.key], pendingField, workingSession.language),
                'collecting_fields'
              );
            }
            collected[pendingField.key] = mergedAddr;
            nextPendingAddressDetailKey = null;
          } else {
            if (text.length < 2) {
              return replyWith(getFieldPrompt(pendingField, workingSession.language), 'collecting_fields');
            }
            collected[pendingField.key] = text;
            if (!hasHouseOrLandmarkDetail(text)) {
              nextPendingAddressDetailKey = pendingField.key;
              return replyWith(
                getAddressDetailPrompt(text, pendingField, workingSession.language),
                'collecting_fields',
                {
                  collectedData: collected,
                  fieldStates: syncFieldStates(activeReq, collected, workingSession.fieldStates, nextPendingAddressDetailKey, false),
                  pendingFieldKey: pendingField.key,
                  pendingAddressDetailKey: nextPendingAddressDetailKey,
                  askedOptionalKeys: askedOptional,
                }
              );
            }
          }
        } else {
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

      const merged = skippedPendingField
        ? collected
        : prefillFieldsFromMessage(text, activeReq, collected, {
            excludeBooleanSelectExceptKey: pendingField?.key ?? null,
            now: options?.now,
          });
      const nextField = findNextPendingField(activeReq, merged, askedOptional, nextPendingAddressDetailKey);

      if (nextField) {
        if (!nextField.required && !askedOptional.includes(nextField.key)) {
          askedOptional.push(nextField.key);
        }
        return replyWith(getFieldPrompt(nextField, workingSession.language), 'collecting_fields', {
          collectedData: merged,
          fieldStates: syncFieldStates(activeReq, merged, workingSession.fieldStates, nextPendingAddressDetailKey, false),
          pendingFieldKey: nextField.key,
          pendingAddressDetailKey: nextPendingAddressDetailKey,
          askedOptionalKeys: askedOptional,
        });
      }

      return replyWith(
        buildConfirmationText(activeReq, merged, workingSession.language),
        'awaiting_confirmation',
        {
          collectedData: merged,
          fieldStates: syncFieldStates(activeReq, merged, workingSession.fieldStates, null, false),
          pendingFieldKey: null,
          pendingAddressDetailKey: null,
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
    return replyWith(
      buildAlreadyEscalatedAck(business, workingSession.language, workingSession.linkedRequestId),
      'escalated',
      undefined,
      null,
      'human_escalation'
    );
  }

  // 3b. Submitted request status query
  if (
    workingSession.state === 'submitted' &&
    !options?.explicitRequestTypeId &&
    !options?.explicitAction &&
    isSubmittedRequestStatusQuery(text)
  ) {
    const linked = options?.existingLinkedRequest;
    const refId = linked?.id || workingSession.linkedRequestId || null;
    const linkedStatus = linked?.status || 'pending';
    return replyWith(
      buildSubmittedStatusReply(business, workingSession.language, refId, linkedStatus),
      'submitted',
      undefined,
      null,
      'request_status'
    );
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
    const { offerReqType, matchedServiceFieldKey, matchedServiceFieldValue } =
      findMatchingRequestTypeForServiceOffer(business, prevAssistantMsg.metadata.serviceName);

    if (offerReqType) {
      const initialCollected: Record<string, string> = {};
      if (matchedServiceFieldKey && matchedServiceFieldValue) {
        initialCollected[matchedServiceFieldKey] = matchedServiceFieldValue;
      }
      const collected = prefillFieldsFromMessage(text, offerReqType, initialCollected, {
        excludeBooleanSelectExceptKey: null,
        now: options?.now,
      });
      const askedOptional: string[] = [];
      const nextField = findNextPendingField(offerReqType, collected, askedOptional);

      if (nextField) {
        if (!nextField.required) askedOptional.push(nextField.key);
        return replyWith(
          `${buildStartRequestIntro(offerReqType, workingSession.language)} ${getFieldPrompt(nextField, workingSession.language)}`,
          'collecting_fields',
          {
            activeRequestTypeId: offerReqType.id,
            collectedData: collected,
            fieldStates: syncFieldStates(offerReqType, collected, undefined, null, false),
            pendingFieldKey: nextField.key,
            pendingAddressDetailKey: null,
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
          fieldStates: syncFieldStates(offerReqType, collected, undefined, null, false),
          pendingFieldKey: null,
          pendingAddressDetailKey: null,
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
      now: options?.now,
    });
    const askedOptional: string[] = [];
    const nextField = findNextPendingField(matchedReqType, collected, askedOptional);

    if (nextField) {
      if (!nextField.required) askedOptional.push(nextField.key);
      return replyWith(
        `${buildStartRequestIntro(matchedReqType, workingSession.language)} ${getFieldPrompt(nextField, workingSession.language)}`,
        'collecting_fields',
        {
          activeRequestTypeId: matchedReqType.id,
          collectedData: collected,
          fieldStates: syncFieldStates(matchedReqType, collected, undefined, null, false),
          pendingFieldKey: nextField.key,
          pendingAddressDetailKey: null,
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
        fieldStates: syncFieldStates(matchedReqType, collected, undefined, null, false),
        pendingFieldKey: null,
        pendingAddressDetailKey: null,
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
  const greetings = ['hi', 'hello', 'hey', 'namaste', 'namaskar', 'good morning', 'good evening', 'नमस्ते', 'नमस्कार'];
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
          : workingSession.language === 'mr'
            ? `तुमची विनंती (${workingSession.linkedRequestId}) आधीच सबमिट झाली आहे. तुम्ही सेवा, वेळा किंवा शुल्काबद्दल प्रश्न विचारू शकता किंवा नवीन विनंती सुरू करू शकता.`
            : `Your request (${workingSession.linkedRequestId}) has been submitted. Feel free to ask about our services, hours, or fees, or start another request anytime.`;
    return replyWith(submittedFollowUp, 'submitted', undefined, null, 'post_submit_followup');
  }

  const reqNames = business.requestTypes.map((r) => r.name).join(', ') || 'a service request';
  const fallbackMsg =
    workingSession.language === 'hi'
      ? `मैं ${business.name} की सेवाओं, समय, शुल्क या "${reqNames}" के लिए आपकी मदद कर सकती हूँ। यदि आप किसी व्यक्ति से बात करना चाहते हैं, तो "Request Human Assistance" चुन सकते हैं।`
      : workingSession.language === 'hinglish'
        ? `Main ${business.name} ki services, timings, fees ya "${reqNames}" mein aapki help kar sakti hoon. Agar aap team se directly baat karna chahein toh "Request Human Assistance" use kar sakte hain.`
        : workingSession.language === 'mr'
          ? `मी ${business.name} च्या सेवा, वेळा, शुल्क किंवा "${reqNames}" साठी मदत करू शकते. तुम्हाला टीमशी थेट बोलायचे असल्यास "Request Human Assistance" वापरू शकता.`
          : `I can help with questions about ${business.name}'s services, hours, and fees, or start ${reqNames}. You can also ask to speak with a team member anytime.`;

  return replyWith(fallbackMsg, 'idle', undefined, null, 'fallback');
}

function hasBooleanSemanticEvidenceInRaw(rawNorm: string, targetYesNo: 'yes' | 'no'): boolean {
  if (targetYesNo === 'yes') {
    return (
      /\b(?:first\s+time|first\s+visit|new\s+patient|pahli\s+baar|pehli\s+baar|pahilyaanda)\b/i.test(rawNorm) ||
      /(?:पहली\s*बार|पहिल्यांदा)/u.test(rawNorm)
    );
  }
  return (
    /\b(?:visited\s+before|already\s+visited|returning\s+patient|existing\s+patient|regular\s+patient|pehle\s+aa|aadhi\s+aalo)\b/i.test(
      rawNorm
    ) || /(?:पहले\s*(?:भी\s*)?आ|आधी\s*आलो|नियमित\s*रुग्ण)/u.test(rawNorm)
  );
}

function isAddressUpdateGroundedInRaw(
  proposedValue: string,
  evidenceText: string,
  rawText: string
): boolean {
  const rawNorm = normalizeForGrounding(rawText);
  const rawTokens = tokenizeForGrounding(rawText);
  if (evidenceText.trim()) {
    return containsGroundedPhraseOrTokens(rawNorm, rawTokens, evidenceText);
  }
  if (proposedValue.trim()) {
    return containsGroundedPhraseOrTokens(rawNorm, rawTokens, proposedValue);
  }
  return false;
}

function validateAndNormalizeInterpretedField(
  field: RequestFieldConfig,
  proposedValue: string,
  evidenceText: string,
  rawText: string,
  lang: SupportedLanguage = 'en',
  now: Date = new Date()
):
  | { ok: true; value: string }
  | {
      ok: false;
      errorType: 'phone' | 'select' | 'empty' | 'ungrounded' | 'date_past' | 'date_weekday_mismatch' | 'date_invalid';
      errorMessage?: string;
    } {
  const candidate = proposedValue.trim() || evidenceText.trim();
  if (!candidate) {
    return { ok: false, errorType: 'empty' };
  }

  const rawNorm = normalizeForGrounding(rawText);
  const rawTokens = tokenizeForGrounding(rawText);
  const rawDigits = normalizeDigitsForMatching(rawText);

  if (field.type === 'phone') {
    const phone =
      extractPhone(normalizeDigitsForMatching(proposedValue)) ||
      extractPhone(normalizeDigitsForMatching(evidenceText));
    if (!phone) {
      return { ok: false, errorType: 'phone' };
    }
    const rawCompactDigits = rawDigits.replace(/[\s-]+/g, '');
    if (!rawCompactDigits.includes(phone)) {
      return { ok: false, errorType: 'ungrounded' };
    }
    if (evidenceText.trim()) {
      const evDigits = normalizeDigitsForMatching(evidenceText).replace(/\D/g, '');
      if (evDigits && !evDigits.includes(phone)) {
        return { ok: false, errorType: 'ungrounded' };
      }
    }
    return { ok: true, value: phone };
  }

  if (field.type === 'select' && field.options.length > 0) {
    const exact = field.options.find((opt) => normalizeText(opt) === normalizeText(candidate));
    const matched = exact || matchSelectOption(candidate, field.options) || matchSelectOption(evidenceText, field.options);
    if (!matched) {
      return { ok: false, errorType: 'select' };
    }

    // Grounding check: evidence_text (if provided) must exist as whole token/phrase in rawText,
    // and either evidence/rawText must match the option or carry explicit semantic Yes/No cues.
    const evTrim = evidenceText.trim();
    if (evTrim && !containsGroundedPhraseOrTokens(rawNorm, rawTokens, evTrim)) {
      return { ok: false, errorType: 'ungrounded' };
    }

    const supportSource = evTrim || rawText;
    const supportMatch = matchSelectOption(supportSource, field.options);
    const rawMatch = matchSelectOption(rawText, field.options);
    const isYesNoOpt = normalizeText(matched) === 'yes' || normalizeText(matched) === 'no';
    const hasSemanticYesNo =
      isYesNoOpt &&
      hasBooleanSemanticEvidenceInRaw(rawNorm, normalizeText(matched) === 'yes' ? 'yes' : 'no');

    if (supportMatch !== matched && rawMatch !== matched && !hasSemanticYesNo) {
      return { ok: false, errorType: 'ungrounded' };
    }

    return { ok: true, value: matched };
  }

  if (field.type === 'date') {
    const evTrim = evidenceText.trim();
    const stripOrdinal = (s: string) => s.replace(/\b(\d{1,2})(?:st|nd|rd|th)\b/gi, '$1');
    const dateRawNorm = stripOrdinal(rawNorm);
    const dateRawTokens = dateRawNorm ? dateRawNorm.split(' ').filter(Boolean) : [];
    const groundedByEv = evTrim
      ? containsGroundedPhraseOrTokens(dateRawNorm, dateRawTokens, stripOrdinal(evTrim))
      : false;
    const groundedByCand = containsGroundedPhraseOrTokens(dateRawNorm, dateRawTokens, stripOrdinal(candidate));
    const relRaw = normalizeDateAnswer(rawText);
    const relCand = normalizeDateAnswer(candidate);
    const groundedByRel =
      (relCand === 'Tomorrow' || relCand === 'Today') && relRaw === relCand;

    if (evTrim ? !groundedByEv : !groundedByCand && !groundedByRel) {
      return { ok: false, errorType: 'ungrounded' };
    }

    const dateRes = validateAndNormalizeDateValue(candidate, lang, now);
    if (!dateRes.ok) {
      return { ok: false, errorType: dateRes.errorType, errorMessage: dateRes.errorMessage };
    }
    return { ok: true, value: dateRes.value };
  }

  if (field.type === 'time') {
    const evTrim = evidenceText.trim();
    if (evTrim && !containsGroundedPhraseOrTokens(rawNorm, rawTokens, evTrim)) {
      return { ok: false, errorType: 'ungrounded' };
    }
    const timeMatch = candidate.match(
      /\b((?:1[0-2]|0?[1-9])(?::[0-5]\d)?\s*(?:am|pm)|(?:[01]?\d|2[0-3]):[0-5]\d)\b/i
    );
    if (timeMatch) {
      const normalizedTime = timeMatch[1].replace(/\s+/g, ' ').trim().toUpperCase();
      if (!evTrim && !containsGroundedPhraseOrTokens(rawNorm, rawTokens, normalizedTime)) {
        return { ok: false, errorType: 'ungrounded' };
      }
      return { ok: true, value: normalizedTime };
    }
    if (candidate.length < 2) {
      return { ok: false, errorType: 'empty' };
    }
    if (!evTrim && !containsGroundedPhraseOrTokens(rawNorm, rawTokens, candidate)) {
      return { ok: false, errorType: 'ungrounded' };
    }
    return { ok: true, value: candidate };
  }

  if (field.type === 'text' && /(?:^|_)name$/i.test(field.key)) {
    const cleanedName = normalizePatientName(candidate);
    if (cleanedName.length < 2) {
      return { ok: false, errorType: 'empty' };
    }
    const evTrim = evidenceText.trim();
    if (evTrim && !containsGroundedPhraseOrTokens(rawNorm, rawTokens, evTrim)) {
      return { ok: false, errorType: 'ungrounded' };
    }
    if (!containsGroundedPhraseOrTokens(rawNorm, rawTokens, cleanedName)) {
      return { ok: false, errorType: 'ungrounded' };
    }
    return { ok: true, value: cleanedName };
  }

  if (candidate.length < 2) {
    return { ok: false, errorType: 'empty' };
  }
  const evTrim = evidenceText.trim();
  if (evTrim) {
    if (!containsGroundedPhraseOrTokens(rawNorm, rawTokens, evTrim)) {
      return { ok: false, errorType: 'ungrounded' };
    }
  } else if (!containsGroundedPhraseOrTokens(rawNorm, rawTokens, candidate)) {
    return { ok: false, errorType: 'ungrounded' };
  }
  return { ok: true, value: candidate };
}

function buildInfoResponseFromInterpretation(
  business: BusinessConfig,
  interpretation: SemanticInterpretation,
  lang: SupportedLanguage
): { reply: string; intent: string; serviceName?: string } | null {
  const faq = interpretation.matched_faq_id
    ? business.faqs.find((f) => f.id === interpretation.matched_faq_id) || null
    : null;
  const service = interpretation.matched_service_id
    ? business.services.find((s) => s.id === interpretation.matched_service_id) || null
    : null;

  if (interpretation.pricing_query && service) {
    const res = formatServiceResult(service, lang, true);
    return { reply: res.reply, intent: res.intent, serviceName: res.serviceName };
  }

  if (interpretation.intent === 'operating_hours') {
    return formatOperatingHoursReply(business, lang);
  }
  if (interpretation.intent === 'services_list') {
    return formatServicesListReply(business, lang);
  }
  if (interpretation.intent === 'contact_info') {
    return formatContactInfoReply(business, lang);
  }
  if (interpretation.intent === 'service_detail' && service) {
    const res = formatServiceResult(service, lang, interpretation.pricing_query);
    return { reply: res.reply, intent: res.intent, serviceName: res.serviceName };
  }
  const allowFaqSideReply =
    interpretation.intent === 'faq' ||
    interpretation.pricing_query ||
    !['request_creation', 'confirmation', 'cancellation', 'escalation', 'greeting'].includes(
      interpretation.intent
    );
  if (faq && allowFaqSideReply && (interpretation.intent === 'faq' || interpretation.pricing_query || !service)) {
    const res = formatFaqResult(faq, lang);
    return { reply: res.reply, intent: res.intent };
  }
  if (service && (interpretation.intent === 'service_detail' || interpretation.pricing_query)) {
    const res = formatServiceResult(service, lang, interpretation.pricing_query);
    return { reply: res.reply, intent: res.intent, serviceName: res.serviceName };
  }
  return null;
}

export function applySemanticInterpretation(
  session: ConversationSession,
  business: BusinessConfig,
  rawText: string,
  interpretation: SemanticInterpretation,
  generateReqId: () => string,
  options?: {
    explicitRequestTypeId?: string;
    explicitAction?: 'confirm' | 'cancel';
    existingLinkedRequest?: ServiceRequestRecord | null;
    now?: Date;
  }
): EngineProcessResult {
  const text = rawText.trim();
  const clockNow = options?.now ?? new Date();
  const now = new Date().toISOString();
  const stateBeforeInterpretation = session.state;
  const updatedFieldKeys: string[] = [];
  let usedDeterministicFallback = false;
  let guardBlocked: string | null = null;

  const emitDiagnostics = () => {
    logWorkflowDiagnostics({
      stateBeforeInterpretation,
      interpreterIntent: interpretation.intent,
      matchedRequestTypeId: interpretation.matched_request_type_id,
      matchedServiceId: interpretation.matched_service_id,
      updatedFieldKeys: [...new Set(updatedFieldKeys)],
      usedDeterministicFallback,
      guardBlocked,
    });
  };

  // Preserve explicit session language for numeric/neutral inputs or when text does not corroborate a language switch
  const hasLinguisticChars = /[a-zA-Z\u0900-\u097F]/.test(text);
  const textDetectedLang = hasLinguisticChars
    ? detectLanguageFromText(text, session.language, business.supportedLanguages)
    : session.language;
  const lang: SupportedLanguage = !hasLinguisticChars
    ? session.language
    : !business.supportedLanguages.includes(interpretation.detected_language)
      ? session.language
      : interpretation.detected_language === session.language
        ? session.language
        : textDetectedLang === interpretation.detected_language
          ? interpretation.detected_language
          : session.language;

  const customerMsg: ChatMessage = {
    id: uid('msg'),
    role: 'customer',
    content: text,
    language: lang,
    timestamp: now,
  };

  const workingSession: ConversationSession = {
    ...session,
    language: lang,
    messages: [...session.messages, customerMsg],
    updatedAt: now,
  };

  // 1. Deterministic escalation guard + semantic escalation intent
  const urgentMatch = matchesAnyPhrase(text, business.escalationRules.autoEscalateUrgentKeywords);
  if (urgentMatch) {
    emitDiagnostics();
    return escalateConversationSession(
      workingSession,
      business,
      `Urgent keyword detected: "${urgentMatch}"`,
      generateReqId,
      undefined,
      options?.existingLinkedRequest
    );
  }

  if (business.escalationRules.allowCustomerEscalation) {
    const humanMatch = matchesAnyPhrase(text, business.escalationRules.triggerKeywords);
    if (humanMatch || interpretation.intent === 'escalation') {
      const reason =
        interpretation.escalation_reason ||
        (humanMatch
          ? `Customer requested human assistance ("${humanMatch}")`
          : 'Customer requested human assistance');
      emitDiagnostics();
      return escalateConversationSession(
        workingSession,
        business,
        reason,
        generateReqId,
        undefined,
        options?.existingLinkedRequest
      );
    }
  }

  const replyWith = (
    content: string,
    nextState: ConversationSession['state'],
    overrides?: Partial<ConversationSession>,
    createdOrUpdatedRequest: ServiceRequestRecord | null = null,
    intent?: string,
    extraMetadata?: { serviceName?: string; candidateServices?: string[] }
  ): EngineProcessResult => {
    emitDiagnostics();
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
            ...(extraMetadata?.candidateServices?.length
              ? { candidateServices: extraMetadata.candidateServices }
              : {}),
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

  // 2. Preserve escalated session unless explicit new workflow trigger
  if (workingSession.state === 'escalated' && !options?.explicitRequestTypeId) {
    const infoDuringEscalated = buildInfoResponseFromInterpretation(business, interpretation, lang);
    if (infoDuringEscalated) {
      return replyWith(
        infoDuringEscalated.reply,
        'escalated',
        undefined,
        null,
        infoDuringEscalated.intent,
        infoDuringEscalated.serviceName ? { serviceName: infoDuringEscalated.serviceName } : undefined
      );
    }
    return replyWith(
      buildAlreadyEscalatedAck(business, lang, workingSession.linkedRequestId),
      'escalated',
      undefined,
      null,
      'human_escalation'
    );
  }

  const prevAssistantMsg = session.messages[session.messages.length - 1];

  // Guard: already-submitted conversation must NEVER create a duplicate submission
  if (
    workingSession.state === 'submitted' &&
    !options?.explicitRequestTypeId &&
    (options?.explicitAction === 'confirm' ||
      (interpretation.intent === 'confirmation' && prevAssistantMsg?.metadata?.intent !== 'service_detail'))
  ) {
    guardBlocked = 'already_submitted';
    const linked = options?.existingLinkedRequest;
    const refId = linked?.id || workingSession.linkedRequestId || null;
    const linkedStatus = linked?.status || 'pending';
    return replyWith(
      buildSubmittedStatusReply(business, lang, refId, linkedStatus),
      'submitted',
      undefined,
      null,
      'request_status'
    );
  }

  // 3. Awaiting confirmation state — corrections & side checks ALWAYS take priority over natural confirmation
  if (workingSession.state === 'awaiting_confirmation' && workingSession.activeRequestTypeId) {
    const activeReq = business.requestTypes.find((r) => r.id === workingSession.activeRequestTypeId);
    if (activeReq) {
      const submitAwaitingConfirmation = (): EngineProcessResult => {
        const reqId = generateReqId();
        const data = workingSession.collectedData;
        const nameKey = activeReq.fields.find((f) => f.key.includes('name'))?.key;
        const phoneKey = activeReq.fields.find((f) => f.type === 'phone')?.key;
        const customerName = (nameKey && data[nameKey]) || data.patient_name || data.customer_name || 'Customer';
        const customerPhone = (phoneKey && data[phoneKey]) || data.mobile_number || 'Not provided';

        const confirmReply = buildRequestSubmittedReply(business, activeReq, reqId, lang);

        const assistantMsg: ChatMessage = {
          id: uid('msg'),
          role: 'assistant',
          content: confirmReply,
          language: lang,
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
          language: lang,
          status: 'pending',
          escalationReason: null,
          ownerNote: null,
          fields: data,
          transcript: finalTranscript,
          timeline: [
            {
              id: uid('tl'),
              action: 'submitted',
              note: `Submitted via Customer Voice Desk (${lang}).`,
              actor: 'customer',
              timestamp: new Date().toISOString(),
            },
          ],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };

        emitDiagnostics();
        return {
          session: {
            ...workingSession,
            state: 'submitted',
            fieldStates: syncFieldStates(activeReq, data, workingSession.fieldStates, null, true),
            pendingFieldKey: null,
            pendingAddressDetailKey: null,
            linkedRequestId: reqId,
            messages: finalTranscript,
            updatedAt: new Date().toISOString(),
          },
          createdOrUpdatedRequest: newRequest,
        };
      };

      // 3a. Explicit UI Confirm button
      if (options?.explicitAction === 'confirm') {
        return submitAwaitingConfirmation();
      }

      const rawCorrectionCue = hasExplicitCorrectionCue(text);
      const hasCorrCue = rawCorrectionCue || interpretation.intent === 'field_correction';

      // 3b. Explicit cancellation
      if (
        options?.explicitAction === 'cancel' ||
        ((interpretation.intent === 'cancellation' || isExplicitCancellation(text)) && !hasCorrCue)
      ) {
        return replyWith(buildCancelDraftReply(lang, false), 'idle', {
          activeRequestTypeId: null,
          collectedData: {},
          fieldStates: {},
          pendingFieldKey: null,
          pendingAddressDetailKey: null,
          askedOptionalKeys: [],
        });
      }

      // 3c. Process field corrections / updates BEFORE considering natural-language confirmation
      const merged = { ...workingSession.collectedData };
      const correctedKeys = new Set<string>();
      let validationErrorMsg: string | null = null;
      let nextPendingAddressDetailKey: string | null = null;
      let didApplyChange = false;

      if (interpretation.field_updates.length > 0) {
        const rawNormConfirm = normalizeForGrounding(text);
        const rawTokensConfirm = tokenizeForGrounding(text);
        const isBoolSelect = (f: RequestFieldConfig): boolean =>
          f.type === 'select' &&
          f.options.length > 0 &&
          f.options.length <= 2 &&
          f.options.every((opt) => /^(?:yes|no|हाँ|नहीं|होय|नाही)$/iu.test(opt.trim()));
        for (const upd of interpretation.field_updates) {
          const field = activeReq.fields.find((f) => f.key === upd.field_key);
          if (!field) continue;

          if (isBoolSelect(field) && isExplicitNaturalConfirmation(text) && !hasCorrCue && !upd.is_correction) {
            const mentionsField =
              containsGroundedPhraseOrTokens(rawNormConfirm, rawTokensConfirm, field.label) ||
              /\b(?:visit|first\s*time)\b/i.test(text);
            if (!mentionsField) {
              continue;
            }
          }

          const existingVal = merged[field.key];
          const existingStatus = workingSession.fieldStates?.[field.key];
          const allowCorrection =
            upd.is_correction ||
            hasCorrCue ||
            (interpretation.intent === 'confirmation' && existingStatus !== 'confirmed');

          if (existingVal && existingStatus !== 'missing' && existingStatus !== 'proposed' && !allowCorrection) {
            continue;
          }

          if (upd.skip_requested && !field.required) {
            if (field.key in merged) {
              delete merged[field.key];
              correctedKeys.add(field.key);
              updatedFieldKeys.push(field.key);
              didApplyChange = true;
            }
            continue;
          }

          if (field.type === 'address') {
            if (!isAddressUpdateGroundedInRaw(upd.proposed_value, upd.evidence_text, text)) {
              guardBlocked = guardBlocked || 'ungrounded_field_update';
              continue;
            }
            const addrVal = (upd.proposed_value || upd.evidence_text).trim();
            if (addrVal.length < 2) continue;
            if (addrVal === existingVal && !upd.is_correction && !hasCorrCue) continue;
            merged[field.key] = addrVal;
            correctedKeys.add(field.key);
            updatedFieldKeys.push(field.key);
            didApplyChange = true;
            if (!hasHouseOrLandmarkDetail(addrVal)) {
              nextPendingAddressDetailKey = field.key;
            }
            continue;
          }

          const validated = validateAndNormalizeInterpretedField(
            field,
            upd.proposed_value,
            upd.evidence_text,
            text,
            lang,
            clockNow
          );
          if (!validated.ok) {
            if (validated.errorType === 'phone') validationErrorMsg = buildInvalidPhoneMsg(lang);
            else if (validated.errorType === 'select') validationErrorMsg = buildInvalidSelectMsg(field.options, lang);
            else if (
              validated.errorType === 'date_past' ||
              validated.errorType === 'date_weekday_mismatch' ||
              validated.errorType === 'date_invalid'
            ) {
              validationErrorMsg = validated.errorMessage || buildDateValidationErrorMsg(validated.errorType, lang);
              guardBlocked = validated.errorType;
            } else if (validated.errorType === 'ungrounded') {
              guardBlocked = guardBlocked || 'ungrounded_field_update';
            }
            continue;
          }

          if (validated.value === existingVal && !upd.is_correction && !hasCorrCue) {
            continue;
          }
          merged[field.key] = validated.value;
          correctedKeys.add(field.key);
          updatedFieldKeys.push(field.key);
          didApplyChange = true;
        }
      }

      // 3c-ii. Check matched_service_id service switch/correction during awaiting_confirmation
      if (
        !interpretation.service_ambiguity.is_ambiguous &&
        interpretation.matched_service_id &&
        !interpretation.pricing_query &&
        interpretation.intent !== 'service_detail' &&
        interpretation.intent !== 'faq'
      ) {
        const srvMapping = resolveMatchedServiceField(activeReq, business, interpretation.matched_service_id);
        if (srvMapping) {
          const existingVal = merged[srvMapping.field.key];
          if (
            (!existingVal || (srvMapping.value !== existingVal && (hasCorrCue || interpretation.intent === 'confirmation')))
          ) {
            merged[srvMapping.field.key] = srvMapping.value;
            correctedKeys.add(srvMapping.field.key);
            updatedFieldKeys.push(srvMapping.field.key);
            didApplyChange = true;
          }
        }
      }

      if (validationErrorMsg && !didApplyChange) {
        guardBlocked = guardBlocked || 'correction_validation_error';
        return replyWith(validationErrorMsg, 'awaiting_confirmation', undefined, null, 'clarification_needed');
      }

      if (nextPendingAddressDetailKey) {
        if (interpretation.intent === 'confirmation') {
          guardBlocked = 'correction_blocked_confirmation';
        }
        const addrField = activeReq.fields.find((f) => f.key === nextPendingAddressDetailKey)!;
        return replyWith(
          getAddressDetailPrompt(merged[addrField.key], addrField, lang),
          'collecting_fields',
          {
            collectedData: merged,
            fieldStates: syncFieldStates(activeReq, merged, workingSession.fieldStates, nextPendingAddressDetailKey, false, correctedKeys),
            pendingFieldKey: addrField.key,
            pendingAddressDetailKey: nextPendingAddressDetailKey,
          }
        );
      }

      if (didApplyChange) {
        if (interpretation.intent === 'confirmation') {
          guardBlocked = 'correction_blocked_confirmation';
        }
        return replyWith(
          buildConfirmationText(activeReq, merged, lang),
          'awaiting_confirmation',
          {
            collectedData: merged,
            fieldStates: syncFieldStates(activeReq, merged, workingSession.fieldStates, null, false, correctedKeys),
          },
          null,
          'confirm_request'
        );
      }

      if (hasCorrCue) {
        guardBlocked = 'correction_missing_value';
        return replyWith(
          buildCorrectionClarificationMsg(lang),
          'awaiting_confirmation',
          undefined,
          null,
          'clarification_needed'
        );
      }

      // 3d. Side FAQ/info query during awaiting_confirmation
      const sideInfoDuringConfirm = buildInfoResponseFromInterpretation(business, interpretation, lang);
      if (sideInfoDuringConfirm || looksLikeQuestionOrInfoInquiry(text)) {
        if (interpretation.intent === 'confirmation') {
          guardBlocked = 'info_query_blocked_confirmation';
        }
        if (sideInfoDuringConfirm) {
          return replyWith(
            `${sideInfoDuringConfirm.reply}\n\n${buildConfirmationText(activeReq, workingSession.collectedData, lang)}`,
            'awaiting_confirmation',
            undefined,
            null,
            sideInfoDuringConfirm.intent
          );
        }
        return replyWith(
          buildConfirmationText(activeReq, workingSession.collectedData, lang),
          'awaiting_confirmation',
          undefined,
          null,
          'confirm_request'
        );
      }

      // 3e. Natural-language confirmation — strictly requires explicit affirmative raw utterance check
      if (isExplicitNaturalConfirmation(text) && (interpretation.intent === 'confirmation' || interpretation.field_updates.length === 0)) {
        return submitAwaitingConfirmation();
      }

      if (interpretation.intent === 'confirmation') {
        guardBlocked = 'non_affirmative_confirmation';
      }

      // Re-prompt confirmation without submitting
      return replyWith(
        buildConfirmationText(activeReq, workingSession.collectedData, lang),
        'awaiting_confirmation',
        undefined,
        null,
        'confirm_request'
      );
    }
  }

  // 4. Collecting fields state
  if (workingSession.state === 'collecting_fields' && workingSession.activeRequestTypeId) {
    const activeReq = business.requestTypes.find((r) => r.id === workingSession.activeRequestTypeId);
    if (activeReq) {
      if (options?.explicitAction === 'cancel' || (interpretation.intent === 'cancellation' && !hasExplicitCorrectionCue(text))) {
        return replyWith(buildCancelDraftReply(lang, true), 'idle', {
          activeRequestTypeId: null,
          collectedData: {},
          fieldStates: {},
          pendingFieldKey: null,
          pendingAddressDetailKey: null,
          askedOptionalKeys: [],
        });
      }

      const explicitPending = workingSession.pendingFieldKey
        ? activeReq.fields.find((f) => f.key === workingSession.pendingFieldKey)
        : undefined;
      const pendingField =
        explicitPending &&
        (!workingSession.collectedData[explicitPending.key] ||
          workingSession.pendingAddressDetailKey === explicitPending.key)
          ? explicitPending
          : findNextPendingField(
              activeReq,
              workingSession.collectedData,
              workingSession.askedOptionalKeys,
              workingSession.pendingAddressDetailKey
            );

      // Ambiguous or generic pricing side-inquiry mid-collection: clarify without dropping progress
      const candidateServices = interpretation.service_ambiguity.is_ambiguous
        ? interpretation.service_ambiguity.candidate_service_ids
            .map((id) => business.services.find((s) => s.id === id))
            .filter((s): s is BusinessConfig['services'][number] => Boolean(s))
        : [];
      if (
        candidateServices.length >= 2 ||
        (interpretation.pricing_query && !interpretation.matched_service_id && !interpretation.matched_faq_id)
      ) {
        return replyWith(
          buildClarificationReply(
            business,
            lang,
            candidateServices,
            interpretation.pricing_query,
            pendingField,
            workingSession.pendingAddressDetailKey || null,
            workingSession.collectedData
          ),
          'collecting_fields',
          undefined,
          null,
          'clarification_needed',
          candidateServices.length >= 2
            ? { candidateServices: candidateServices.map((s) => s.name) }
            : undefined
        );
      }

      const collected = { ...workingSession.collectedData };
      const askedOptional = [...workingSession.askedOptionalKeys];
      const correctedKeys = new Set<string>();
      let nextPendingAddressDetailKey: string | null = workingSession.pendingAddressDetailKey || null;
      let fieldValidationError: string | null = null;
      let requiredSkipBlocked: RequestFieldConfig | null = null;
      let updatedAnyField = false;
      const hasCorrCue = hasExplicitCorrectionCue(text) || interpretation.intent === 'field_correction';

      // Apply validated, evidence-grounded field updates
      for (const upd of interpretation.field_updates) {
        const field = activeReq.fields.find((f) => f.key === upd.field_key);
        if (!field) continue;

        const existingVal = collected[field.key];
        const existingStatus = workingSession.fieldStates?.[field.key];
        const isAwaitingAddrDetailForThisField = nextPendingAddressDetailKey === field.key;
        const effectiveIsCorrection = upd.is_correction || hasCorrCue;

        if (
          existingVal &&
          existingStatus !== 'missing' &&
          existingStatus !== 'proposed' &&
          !isAwaitingAddrDetailForThisField &&
          !effectiveIsCorrection
        ) {
          continue;
        }

        if (upd.skip_requested) {
          if (field.required) {
            requiredSkipBlocked = field;
            continue;
          }
          if (!askedOptional.includes(field.key)) askedOptional.push(field.key);
          if (isAwaitingAddrDetailForThisField) {
            nextPendingAddressDetailKey = null;
          }
          updatedAnyField = true;
          continue;
        }

        if (field.type === 'address') {
          if (!isAddressUpdateGroundedInRaw(upd.proposed_value, upd.evidence_text, text)) {
            guardBlocked = guardBlocked || 'ungrounded_field_update';
            continue;
          }
          const detailRaw = (upd.proposed_value || upd.evidence_text).trim();
          if (isAwaitingAddrDetailForThisField && collected[field.key] && !effectiveIsCorrection) {
            const mergedAddr = mergeAddressWithDetail(collected[field.key], detailRaw || text);
            if (!hasHouseOrLandmarkDetail(mergedAddr)) {
              fieldValidationError = getAddressDetailPrompt(collected[field.key], field, lang);
              continue;
            }
            collected[field.key] = mergedAddr;
            nextPendingAddressDetailKey = null;
            updatedFieldKeys.push(field.key);
            updatedAnyField = true;
          } else {
            if (detailRaw.length < 2) {
              fieldValidationError = getFieldPrompt(field, lang);
              continue;
            }
            collected[field.key] = detailRaw;
            if (effectiveIsCorrection) correctedKeys.add(field.key);
            updatedFieldKeys.push(field.key);
            updatedAnyField = true;
            if (!hasHouseOrLandmarkDetail(detailRaw)) {
              nextPendingAddressDetailKey = field.key;
            } else if (isAwaitingAddrDetailForThisField) {
              nextPendingAddressDetailKey = null;
            }
          }
          continue;
        }

        const validated = validateAndNormalizeInterpretedField(
          field,
          upd.proposed_value,
          upd.evidence_text,
          text,
          lang,
          clockNow
        );
        if (!validated.ok) {
          if (validated.errorType === 'ungrounded') {
            guardBlocked = guardBlocked || 'ungrounded_field_update';
          }
          if (pendingField?.key === field.key || effectiveIsCorrection || interpretation.field_updates.length === 1) {
            if (validated.errorType === 'phone') fieldValidationError = buildInvalidPhoneMsg(lang);
            else if (validated.errorType === 'select') fieldValidationError = buildInvalidSelectMsg(field.options, lang);
            else if (
              validated.errorType === 'date_past' ||
              validated.errorType === 'date_weekday_mismatch' ||
              validated.errorType === 'date_invalid'
            ) {
              fieldValidationError = validated.errorMessage || buildDateValidationErrorMsg(validated.errorType, lang);
              guardBlocked = validated.errorType;
            } else if (validated.errorType !== 'ungrounded') {
              fieldValidationError = getFieldPrompt(field, lang);
            }
          }
          continue;
        }
        collected[field.key] = validated.value;
        if (effectiveIsCorrection) correctedKeys.add(field.key);
        updatedFieldKeys.push(field.key);
        updatedAnyField = true;
      }

      // Map matched_service_id onto configured service field if not already handled
      if (
        !interpretation.service_ambiguity.is_ambiguous &&
        interpretation.matched_service_id &&
        !interpretation.pricing_query &&
        interpretation.intent !== 'service_detail' &&
        interpretation.intent !== 'faq'
      ) {
        const srvMapping = resolveMatchedServiceField(activeReq, business, interpretation.matched_service_id);
        if (srvMapping) {
          const existingVal = collected[srvMapping.field.key];
          if (!existingVal) {
            collected[srvMapping.field.key] = srvMapping.value;
            updatedFieldKeys.push(srvMapping.field.key);
            updatedAnyField = true;
          } else if (srvMapping.value !== existingVal && hasCorrCue) {
            collected[srvMapping.field.key] = srvMapping.value;
            correctedKeys.add(srvMapping.field.key);
            updatedFieldKeys.push(srvMapping.field.key);
            updatedAnyField = true;
          }
        }
      }

      // Handle skip_optional intent even if field_updates array was empty
      if (interpretation.intent === 'skip_optional' && !updatedAnyField && pendingField) {
        if (pendingField.required) {
          requiredSkipBlocked = pendingField;
        } else {
          if (!askedOptional.includes(pendingField.key)) askedOptional.push(pendingField.key);
          if (nextPendingAddressDetailKey === pendingField.key) {
            nextPendingAddressDetailKey = null;
          }
          updatedAnyField = true;
        }
      }

      // Check side question (FAQ / service / hours / contact)
      const sideInfo = buildInfoResponseFromInterpretation(business, interpretation, lang);

      // Constrained deterministic fallback for the CURRENT pendingField ONLY
      const nonFieldIntents = new Set([
        'faq',
        'service_detail',
        'operating_hours',
        'services_list',
        'contact_info',
        'greeting',
        'cancellation',
        'escalation',
      ]);
      if (
        !updatedAnyField &&
        !fieldValidationError &&
        !requiredSkipBlocked &&
        !sideInfo &&
        pendingField &&
        !looksLikeQuestionOrInfoInquiry(text) &&
        !isExplicitCancellation(text) &&
        !nonFieldIntents.has(interpretation.intent)
      ) {
        if (pendingField.required && isExplicitSkip(text)) {
          requiredSkipBlocked = pendingField;
          usedDeterministicFallback = true;
        } else if (
          !pendingField.required &&
          (isExplicitSkip(text) ||
            ((pendingField.type !== 'select' ||
              !pendingField.options.some((o) => normalizeText(o) === 'no')) &&
              isOptionalNegativeOrSkip(text)))
        ) {
          if (!askedOptional.includes(pendingField.key)) askedOptional.push(pendingField.key);
          if (nextPendingAddressDetailKey === pendingField.key) {
            nextPendingAddressDetailKey = null;
          }
          updatedAnyField = true;
          usedDeterministicFallback = true;
        } else if (pendingField.type === 'select' && pendingField.options.length > 0) {
          const matchedOption = matchSelectOption(text, pendingField.options);
          if (matchedOption) {
            collected[pendingField.key] = matchedOption;
            updatedFieldKeys.push(pendingField.key);
            updatedAnyField = true;
            usedDeterministicFallback = true;
          } else if (text.length > 0) {
            fieldValidationError = buildInvalidSelectMsg(pendingField.options, lang);
            usedDeterministicFallback = true;
          }
        } else if (pendingField.type === 'phone') {
          const phone = extractPhone(normalizeDigitsForMatching(text));
          if (phone) {
            collected[pendingField.key] = phone;
            updatedFieldKeys.push(pendingField.key);
            updatedAnyField = true;
            usedDeterministicFallback = true;
          } else if (/\d/.test(normalizeDigitsForMatching(text))) {
            fieldValidationError = buildInvalidPhoneMsg(lang);
            usedDeterministicFallback = true;
          }
        } else if (pendingField.type === 'date') {
          const dateRes = validateAndNormalizeDateValue(text, lang, clockNow);
          if (dateRes.ok) {
            collected[pendingField.key] = dateRes.value;
            updatedFieldKeys.push(pendingField.key);
            updatedAnyField = true;
            usedDeterministicFallback = true;
          } else if (dateRes.errorMessage) {
            fieldValidationError = dateRes.errorMessage;
            guardBlocked = dateRes.errorType;
            usedDeterministicFallback = true;
          }
        } else if (pendingField.type === 'time') {
          const timeMatch = text.match(
            /\b((?:1[0-2]|0?[1-9])(?::[0-5]\d)?\s*(?:am|pm)|(?:[01]?\d|2[0-3]):[0-5]\d)\b/i
          );
          if (timeMatch) {
            collected[pendingField.key] = timeMatch[1].replace(/\s+/g, ' ').trim().toUpperCase();
            updatedFieldKeys.push(pendingField.key);
            updatedAnyField = true;
            usedDeterministicFallback = true;
          }
        } else if (pendingField.type === 'address') {
          if (nextPendingAddressDetailKey === pendingField.key && collected[pendingField.key]) {
            const mergedAddr = mergeAddressWithDetail(collected[pendingField.key], text);
            if (!hasHouseOrLandmarkDetail(mergedAddr)) {
              fieldValidationError = getAddressDetailPrompt(collected[pendingField.key], pendingField, lang);
              usedDeterministicFallback = true;
            } else {
              collected[pendingField.key] = mergedAddr;
              nextPendingAddressDetailKey = null;
              updatedFieldKeys.push(pendingField.key);
              updatedAnyField = true;
              usedDeterministicFallback = true;
            }
          } else if (
            interpretation.intent !== 'unclear' &&
            !interpretation.needs_clarification &&
            !hasExplicitCorrectionCue(text) &&
            text.length >= 2
          ) {
            collected[pendingField.key] = text;
            updatedFieldKeys.push(pendingField.key);
            updatedAnyField = true;
            usedDeterministicFallback = true;
            if (!hasHouseOrLandmarkDetail(text)) {
              nextPendingAddressDetailKey = pendingField.key;
            }
          }
        } else if (
          interpretation.intent !== 'unclear' &&
          !interpretation.needs_clarification &&
          !hasExplicitCorrectionCue(text)
        ) {
          const normalizedValue =
            pendingField.type === 'text' && /(?:^|_)name$/i.test(pendingField.key)
              ? normalizePatientName(text)
              : text;
          if (normalizedValue.length >= 2) {
            collected[pendingField.key] = normalizedValue;
            updatedFieldKeys.push(pendingField.key);
            updatedAnyField = true;
            usedDeterministicFallback = true;
          }
        }
      }

      if (requiredSkipBlocked) {
        return replyWith(
          buildRequiredFieldWarning(requiredSkipBlocked, lang),
          'collecting_fields',
          undefined,
          null,
          'clarification_needed'
        );
      }

      if (fieldValidationError && !updatedAnyField && !sideInfo) {
        return replyWith(
          fieldValidationError,
          'collecting_fields',
          {
            collectedData: collected,
            fieldStates: syncFieldStates(activeReq, collected, workingSession.fieldStates, nextPendingAddressDetailKey, false, correctedKeys),
            pendingFieldKey: pendingField?.key ?? null,
            pendingAddressDetailKey: nextPendingAddressDetailKey,
            askedOptionalKeys: askedOptional,
          },
          null,
          'clarification_needed'
        );
      }

      // Unclear / needs_clarification mid-collection with no field update and no info answer
      if (
        (interpretation.intent === 'unclear' || interpretation.needs_clarification) &&
        !updatedAnyField &&
        !sideInfo
      ) {
        return replyWith(
          buildClarificationReply(
            business,
            lang,
            [],
            interpretation.pricing_query,
            pendingField,
            nextPendingAddressDetailKey,
            collected
          ),
          'collecting_fields',
          undefined,
          null,
          'clarification_needed'
        );
      }

      // If an address field still needs flat/house/building/landmark detail, prompt specifically for it
      if (nextPendingAddressDetailKey) {
        const addrField = activeReq.fields.find((f) => f.key === nextPendingAddressDetailKey);
        if (addrField && collected[addrField.key]) {
          const addrPrompt = getAddressDetailPrompt(collected[addrField.key], addrField, lang);
          const fullReply = sideInfo ? `${sideInfo.reply}\n\n${addrPrompt}` : addrPrompt;
          return replyWith(
            fullReply,
            'collecting_fields',
            {
              collectedData: collected,
              fieldStates: syncFieldStates(activeReq, collected, workingSession.fieldStates, nextPendingAddressDetailKey, false, correctedKeys),
              pendingFieldKey: addrField.key,
              pendingAddressDetailKey: nextPendingAddressDetailKey,
              askedOptionalKeys: askedOptional,
            },
            null,
            sideInfo?.intent || 'collect_address_detail'
          );
        }
      }

      const nextField = findNextPendingField(activeReq, collected, askedOptional, null);
      if (nextField) {
        if (!nextField.required && !askedOptional.includes(nextField.key)) {
          askedOptional.push(nextField.key);
        }
        const promptText = getFieldPrompt(nextField, lang);
        const fullReply = sideInfo ? `${sideInfo.reply}\n\n${promptText}` : promptText;
        return replyWith(
          fullReply,
          'collecting_fields',
          {
            collectedData: collected,
            fieldStates: syncFieldStates(activeReq, collected, workingSession.fieldStates, null, false, correctedKeys),
            pendingFieldKey: nextField.key,
            pendingAddressDetailKey: null,
            askedOptionalKeys: askedOptional,
          },
          null,
          sideInfo?.intent
        );
      }

      const confirmText = buildConfirmationText(activeReq, collected, lang);
      const fullReply = sideInfo ? `${sideInfo.reply}\n\n${confirmText}` : confirmText;
      return replyWith(
        fullReply,
        'awaiting_confirmation',
        {
          collectedData: collected,
          fieldStates: syncFieldStates(activeReq, collected, workingSession.fieldStates, null, false, correctedKeys),
          pendingFieldKey: null,
          pendingAddressDetailKey: null,
          askedOptionalKeys: askedOptional,
        },
        null,
        sideInfo?.intent || 'confirm_request'
      );
    }
  }

  // 5. Submitted request status query
  if (
    workingSession.state === 'submitted' &&
    !options?.explicitRequestTypeId &&
    !options?.explicitAction &&
    interpretation.intent === 'request_status'
  ) {
    const linked = options?.existingLinkedRequest;
    const refId = linked?.id || workingSession.linkedRequestId || null;
    const linkedStatus = linked?.status || 'pending';
    return replyWith(
      buildSubmittedStatusReply(business, lang, refId, linkedStatus),
      'submitted',
      undefined,
      null,
      'request_status'
    );
  }

  // 6. Ambiguous service or generic pricing query in idle/submitted state
  const candidateServices = interpretation.service_ambiguity.is_ambiguous
    ? interpretation.service_ambiguity.candidate_service_ids
        .map((id) => business.services.find((s) => s.id === id))
        .filter((s): s is BusinessConfig['services'][number] => Boolean(s))
    : [];
  const preservedState: ConversationSession['state'] =
    workingSession.state === 'submitted' ? 'submitted' : 'idle';

  if (
    candidateServices.length >= 2 ||
    (interpretation.pricing_query && !interpretation.matched_service_id && !interpretation.matched_faq_id)
  ) {
    return replyWith(
      buildClarificationReply(
        business,
        lang,
        candidateServices,
        interpretation.pricing_query,
        null,
        null,
        {}
      ),
      preservedState,
      undefined,
      null,
      'clarification_needed',
      candidateServices.length >= 2
        ? { candidateServices: candidateServices.map((s) => s.name) }
        : undefined
    );
  }

  // 7. Affirmative follow-up to service_detail offer
  if (
    (workingSession.state === 'idle' || workingSession.state === 'submitted') &&
    !options?.explicitRequestTypeId &&
    !options?.explicitAction &&
    prevAssistantMsg?.role === 'assistant' &&
    prevAssistantMsg.metadata?.intent === 'service_detail' &&
    interpretation.intent === 'confirmation' &&
    isExplicitNaturalConfirmation(text)
  ) {
    const { offerReqType, matchedServiceFieldKey, matchedServiceFieldValue } =
      findMatchingRequestTypeForServiceOffer(business, prevAssistantMsg.metadata.serviceName);

    if (offerReqType) {
      const collected: Record<string, string> = {};
      if (matchedServiceFieldKey && matchedServiceFieldValue) {
        collected[matchedServiceFieldKey] = matchedServiceFieldValue;
        updatedFieldKeys.push(matchedServiceFieldKey);
      }
      for (const upd of interpretation.field_updates) {
        const field = offerReqType.fields.find((f) => f.key === upd.field_key);
        if (!field || upd.skip_requested) continue;
        const validated = validateAndNormalizeInterpretedField(
          field,
          upd.proposed_value,
          upd.evidence_text,
          text,
          lang,
          clockNow
        );
        if (validated.ok && !collected[field.key]) {
          collected[field.key] = validated.value;
          updatedFieldKeys.push(field.key);
        }
      }
      const askedOptional: string[] = [];
      const nextField = findNextPendingField(offerReqType, collected, askedOptional);
      if (nextField) {
        if (!nextField.required) askedOptional.push(nextField.key);
        return replyWith(
          `${buildStartRequestIntro(offerReqType, lang)} ${getFieldPrompt(nextField, lang)}`,
          'collecting_fields',
          {
            activeRequestTypeId: offerReqType.id,
            collectedData: collected,
            fieldStates: syncFieldStates(offerReqType, collected, undefined, null, false),
            pendingFieldKey: nextField.key,
            pendingAddressDetailKey: null,
            askedOptionalKeys: askedOptional,
            linkedRequestId: null,
          },
          null,
          'start_request'
        );
      }
      return replyWith(
        buildConfirmationText(offerReqType, collected, lang),
        'awaiting_confirmation',
        {
          activeRequestTypeId: offerReqType.id,
          collectedData: collected,
          fieldStates: syncFieldStates(offerReqType, collected, undefined, null, false),
          pendingFieldKey: null,
          pendingAddressDetailKey: null,
          askedOptionalKeys: askedOptional,
          linkedRequestId: null,
        },
        null,
        'confirm_request'
      );
    }
  }

  // 8. Start a configured request workflow (with multi-field prefill + matched_service_id mapping)
  const targetReqId = options?.explicitRequestTypeId || interpretation.matched_request_type_id;
  const matchedReqType = targetReqId
    ? business.requestTypes.find((rt) => rt.id === targetReqId) || null
    : null;

  if (
    matchedReqType &&
    (Boolean(options?.explicitRequestTypeId) ||
      interpretation.intent === 'request_creation' ||
      interpretation.intent === 'provide_fields' ||
      interpretation.field_updates.length > 0)
  ) {
    const collected: Record<string, string> = {};
    let nextPendingAddressDetailKey: string | null = null;
    const rejectedFieldMessages = new Map<string, string>();

    for (const upd of interpretation.field_updates) {
      const field = matchedReqType.fields.find((f) => f.key === upd.field_key);
      if (!field || upd.skip_requested) continue;

      if (field.type === 'address') {
        if (!isAddressUpdateGroundedInRaw(upd.proposed_value, upd.evidence_text, text)) {
          guardBlocked = guardBlocked || 'ungrounded_field_update';
          continue;
        }
        const addrRaw = (upd.proposed_value || upd.evidence_text).trim();
        if (addrRaw.length >= 2) {
          collected[field.key] = addrRaw;
          updatedFieldKeys.push(field.key);
          if (!hasHouseOrLandmarkDetail(addrRaw)) {
            nextPendingAddressDetailKey = field.key;
          }
        }
        continue;
      }

      const validated = validateAndNormalizeInterpretedField(
        field,
        upd.proposed_value,
        upd.evidence_text,
        text,
        lang,
        clockNow
      );
      if (validated.ok) {
        collected[field.key] = validated.value;
        updatedFieldKeys.push(field.key);
      } else {
        if (validated.errorType === 'ungrounded') {
          guardBlocked = guardBlocked || 'ungrounded_field_update';
        } else if (
          (validated.errorType === 'date_past' ||
            validated.errorType === 'date_weekday_mismatch' ||
            validated.errorType === 'date_invalid') &&
          validated.errorMessage
        ) {
          rejectedFieldMessages.set(field.key, validated.errorMessage);
          guardBlocked = validated.errorType;
        } else if (validated.errorType === 'phone') {
          rejectedFieldMessages.set(field.key, buildInvalidPhoneMsg(lang));
        }
      }
    }

    // Bug 2: map matched_service_id onto the configured service field even when field_updates omitted it
    if (!interpretation.service_ambiguity.is_ambiguous && interpretation.matched_service_id) {
      const srvMapping = resolveMatchedServiceField(matchedReqType, business, interpretation.matched_service_id);
      if (srvMapping && !collected[srvMapping.field.key]) {
        collected[srvMapping.field.key] = srvMapping.value;
        updatedFieldKeys.push(srvMapping.field.key);
      }
    }

    const askedOptional: string[] = [];

    if (nextPendingAddressDetailKey) {
      const addrField = matchedReqType.fields.find((f) => f.key === nextPendingAddressDetailKey)!;
      return replyWith(
        `${buildStartRequestIntro(matchedReqType, lang)} ${getAddressDetailPrompt(collected[addrField.key], addrField, lang)}`,
        'collecting_fields',
        {
          activeRequestTypeId: matchedReqType.id,
          collectedData: collected,
          fieldStates: syncFieldStates(matchedReqType, collected, undefined, nextPendingAddressDetailKey, false),
          pendingFieldKey: addrField.key,
          pendingAddressDetailKey: nextPendingAddressDetailKey,
          askedOptionalKeys: askedOptional,
          linkedRequestId: null,
        },
        null,
        'start_request'
      );
    }

    const nextField = findNextPendingField(matchedReqType, collected, askedOptional, null);
    if (nextField) {
      if (!nextField.required) askedOptional.push(nextField.key);
      const specificNotice = rejectedFieldMessages.get(nextField.key);
      const promptPart = specificNotice
        ? `${specificNotice} ${getFieldPrompt(nextField, lang)}`
        : getFieldPrompt(nextField, lang);
      return replyWith(
        `${buildStartRequestIntro(matchedReqType, lang)} ${promptPart}`,
        'collecting_fields',
        {
          activeRequestTypeId: matchedReqType.id,
          collectedData: collected,
          fieldStates: syncFieldStates(matchedReqType, collected, undefined, null, false),
          pendingFieldKey: nextField.key,
          pendingAddressDetailKey: null,
          askedOptionalKeys: askedOptional,
          linkedRequestId: null,
        },
        null,
        'start_request'
      );
    }

    return replyWith(
      buildConfirmationText(matchedReqType, collected, lang),
      'awaiting_confirmation',
      {
        activeRequestTypeId: matchedReqType.id,
        collectedData: collected,
        fieldStates: syncFieldStates(matchedReqType, collected, undefined, null, false),
        pendingFieldKey: null,
        pendingAddressDetailKey: null,
        askedOptionalKeys: askedOptional,
        linkedRequestId: null,
      },
      null,
      'confirm_request'
    );
  }

  // 9. Configured FAQ / Service / Operating Hours / Contact info
  const infoRes = buildInfoResponseFromInterpretation(business, interpretation, lang);
  if (infoRes) {
    return replyWith(
      infoRes.reply,
      preservedState,
      undefined,
      null,
      infoRes.intent,
      infoRes.serviceName ? { serviceName: infoRes.serviceName } : undefined
    );
  }

  // 10. Greeting
  if (interpretation.intent === 'greeting') {
    return replyWith(
      createInitialGreeting(business, lang),
      preservedState,
      undefined,
      null,
      'greeting'
    );
  }

  // 11. Unclear / Clarification needed
  if (interpretation.intent === 'unclear' || interpretation.needs_clarification) {
    return replyWith(
      buildClarificationReply(business, lang, [], interpretation.pricing_query, null, null, {}),
      preservedState,
      undefined,
      null,
      'clarification_needed'
    );
  }

  // 12. Polite fallback
  const reqNames = business.requestTypes.map((r) => r.name).join(', ') || 'a service request';
  const fallbackMsg =
    lang === 'hi'
      ? `मैं ${business.name} की सेवाओं, समय, शुल्क या "${reqNames}" के लिए आपकी मदद कर सकती हूँ। यदि आप किसी व्यक्ति से बात करना चाहते हैं, तो "Request Human Assistance" चुन सकते हैं।`
      : lang === 'hinglish'
        ? `Main ${business.name} ki services, timings, fees ya "${reqNames}" mein aapki help kar sakti hoon. Agar aap team se directly baat karna chahein toh "Request Human Assistance" use kar sakte hain.`
        : lang === 'mr'
          ? `मी ${business.name} च्या सेवा, वेळा, शुल्क किंवा "${reqNames}" साठी मदत करू शकते. तुम्हाला टीमशी थेट बोलायचे असल्यास "Request Human Assistance" वापरू शकता.`
          : `I can help with questions about ${business.name}'s services, hours, and fees, or start ${reqNames}. You can also ask to speak with a team member anytime.`;

  return replyWith(fallbackMsg, preservedState, undefined, null, 'fallback');
}

export type CustomerTurnInterpreter = (
  business: BusinessConfig,
  session: ConversationSession,
  customerUtterance: string
) => Promise<SemanticInterpretation>;

export async function processCustomerMessageWithInterpreter(
  session: ConversationSession,
  business: BusinessConfig,
  rawText: string,
  generateReqId: () => string,
  options?: {
    explicitRequestTypeId?: string;
    explicitAction?: 'confirm' | 'cancel';
    existingLinkedRequest?: ServiceRequestRecord | null;
    interpreter?: CustomerTurnInterpreter;
    now?: Date;
  }
): Promise<EngineProcessResult> {
  // Explicit UI actions (Confirm/Cancel/Start Request button) run deterministically
  if (options?.explicitAction || options?.explicitRequestTypeId) {
    return processCustomerMessage(session, business, rawText, generateReqId, {
      explicitRequestTypeId: options.explicitRequestTypeId,
      explicitAction: options.explicitAction,
      existingLinkedRequest: options.existingLinkedRequest,
      now: options.now,
    });
  }

  const interpreterFn: CustomerTurnInterpreter | null =
    options?.interpreter ?? (isSarvamConfigured() ? interpretCustomerTurn : null);

  // Preserve basic no-API-key startup & offline text mode
  if (!interpreterFn) {
    return processCustomerMessage(session, business, rawText, generateReqId, {
      existingLinkedRequest: options?.existingLinkedRequest,
      now: options?.now,
    });
  }

  const text = rawText.trim();
  try {
    const interpretation = await interpreterFn(business, session, text);
    return applySemanticInterpretation(session, business, text, interpretation, generateReqId, {
      existingLinkedRequest: options?.existingLinkedRequest,
      now: options?.now,
    });
  } catch (err) {
    // When Sarvam semantic interpretation fails, times out, or returns invalid output:
    // NEVER silently fall back to brittle keyword matching — preserve conversation state and give a retry path.
    const now = new Date().toISOString();
    const retryLang = session.language;
    const customerMsg: ChatMessage = {
      id: uid('msg'),
      role: 'customer',
      content: text,
      language: retryLang,
      timestamp: now,
    };
    const retryMsg: ChatMessage = {
      id: uid('msg'),
      role: 'assistant',
      content: buildInterpreterRetryReply(retryLang),
      language: retryLang,
      timestamp: new Date().toISOString(),
      metadata: {
        intent: 'interpretation_retry',
        ...(err instanceof SemanticInterpreterError ? { escalationReason: err.code } : {}),
      },
    };

    return {
      session: {
        ...session,
        messages: [...session.messages, customerMsg, retryMsg],
        updatedAt: new Date().toISOString(),
      },
      createdOrUpdatedRequest: null,
    };
  }
}
