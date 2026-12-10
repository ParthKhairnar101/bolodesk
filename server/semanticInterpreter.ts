import { getSarvamApiKey } from './sarvamVoice.ts';
import type {
  BusinessConfig,
  ConversationSession,
  SupportedLanguage,
} from './types.ts';

export const SARVAM_CHAT_COMPLETIONS_ENDPOINT = 'https://api.sarvam.ai/v2/chat/completions';
export const SARVAM_INTERPRETER_MODEL = 'sarvam-105b';
const INTERPRETER_TIMEOUT_MS = 25_000;

export type SemanticIntent =
  | 'greeting'
  | 'faq'
  | 'service_detail'
  | 'services_list'
  | 'operating_hours'
  | 'contact_info'
  | 'request_creation'
  | 'provide_fields'
  | 'field_correction'
  | 'confirmation'
  | 'cancellation'
  | 'skip_optional'
  | 'escalation'
  | 'request_status'
  | 'clarification_needed'
  | 'unclear';

export interface InterpretedFieldUpdate {
  field_key: string;
  proposed_value: string;
  evidence_text: string;
  is_correction: boolean;
  skip_requested: boolean;
}

export interface SemanticInterpretation {
  intent: SemanticIntent;
  detected_language: SupportedLanguage;
  matched_faq_id: string | null;
  matched_service_id: string | null;
  matched_request_type_id: string | null;
  pricing_query: boolean;
  service_ambiguity: {
    is_ambiguous: boolean;
    candidate_service_ids: string[];
  };
  field_updates: InterpretedFieldUpdate[];
  needs_clarification: boolean;
  clarification_reason: string | null;
  escalation_reason: string | null;
  confidence_note: string;
}

export type SemanticInterpreterErrorCode =
  | 'UNCONFIGURED'
  | 'TIMEOUT'
  | 'UPSTREAM_ERROR'
  | 'INVALID_OUTPUT';

export class SemanticInterpreterError extends Error {
  public readonly code: SemanticInterpreterErrorCode;
  public readonly statusCode: number;

  constructor(message: string, code: SemanticInterpreterErrorCode, statusCode = 502) {
    super(message);
    this.name = 'SemanticInterpreterError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

const VALID_INTENTS = new Set<SemanticIntent>([
  'greeting',
  'faq',
  'service_detail',
  'services_list',
  'operating_hours',
  'contact_info',
  'request_creation',
  'provide_fields',
  'field_correction',
  'confirmation',
  'cancellation',
  'skip_optional',
  'escalation',
  'request_status',
  'clarification_needed',
  'unclear',
]);

const VALID_DETECTED_LANGS = new Set<SupportedLanguage>(['en', 'hi', 'hinglish', 'mr']);

export const SEMANTIC_RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'intent',
    'detected_language',
    'matched_faq_id',
    'matched_service_id',
    'matched_request_type_id',
    'pricing_query',
    'service_ambiguity',
    'field_updates',
    'needs_clarification',
    'clarification_reason',
    'escalation_reason',
    'confidence_note',
  ],
  properties: {
    intent: {
      type: 'string',
      enum: Array.from(VALID_INTENTS),
    },
    detected_language: {
      type: 'string',
      enum: ['en', 'hi', 'hinglish', 'mr'],
    },
    matched_faq_id: {
      type: ['string', 'null'],
    },
    matched_service_id: {
      type: ['string', 'null'],
    },
    matched_request_type_id: {
      type: ['string', 'null'],
    },
    pricing_query: {
      type: 'boolean',
    },
    service_ambiguity: {
      type: 'object',
      additionalProperties: false,
      required: ['is_ambiguous', 'candidate_service_ids'],
      properties: {
        is_ambiguous: { type: 'boolean' },
        candidate_service_ids: {
          type: 'array',
          items: { type: 'string' },
        },
      },
    },
    field_updates: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'field_key',
          'proposed_value',
          'evidence_text',
          'is_correction',
          'skip_requested',
        ],
        properties: {
          field_key: { type: 'string' },
          proposed_value: { type: 'string' },
          evidence_text: { type: 'string' },
          is_correction: { type: 'boolean' },
          skip_requested: { type: 'boolean' },
        },
      },
    },
    needs_clarification: {
      type: 'boolean',
    },
    clarification_reason: {
      type: ['string', 'null'],
    },
    escalation_reason: {
      type: ['string', 'null'],
    },
    confidence_note: {
      type: 'string',
    },
  },
} as const;

export function buildInterpreterPromptMessages(
  business: BusinessConfig,
  session: ConversationSession,
  customerUtterance: string
): Array<{ role: 'system' | 'user'; content: string }> {
  const businessSnapshot = {
    name: business.name,
    category: business.category,
    description: business.description,
    address: business.address,
    phone: business.phone,
    supportedLanguages: business.supportedLanguages,
    services: business.services.map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      duration: s.duration,
      price: s.price,
    })),
    faqs: business.faqs.map((f) => ({
      id: f.id,
      question: f.question,
    })),
    requestTypes: business.requestTypes.map((rt) => ({
      id: rt.id,
      name: rt.name,
      description: rt.description,
      fields: rt.fields.map((field) => ({
        key: field.key,
        label: field.label,
        type: field.type,
        required: field.required,
        options: field.options,
      })),
    })),
    escalationRules: {
      allowCustomerEscalation: business.escalationRules.allowCustomerEscalation,
      triggerKeywords: business.escalationRules.triggerKeywords,
      autoEscalateUrgentKeywords: business.escalationRules.autoEscalateUrgentKeywords,
    },
  };

  const recentHistory = session.messages.slice(-6).map((m) => ({
    role: m.role,
    language: m.language,
    content: m.content,
    intent: m.metadata?.intent || null,
    serviceName: m.metadata?.serviceName || null,
  }));

  const sessionSnapshot = {
    currentLanguage: session.language,
    workflowState: session.state,
    activeRequestTypeId: session.activeRequestTypeId,
    pendingFieldKey: session.pendingFieldKey,
    pendingAddressDetailKey: session.pendingAddressDetailKey || null,
    collectedData: session.collectedData,
    fieldStates: session.fieldStates || {},
    recentHistory,
  };

  const systemPrompt = [
    'You are the semantic interpretation layer for BoloDesk, a multi-business Indian front-desk assistant.',
    'Analyze the latest customer utterance using ONLY the configured business profile and session state provided.',
    'Return ONLY valid JSON matching the strict schema.',
    'Rules:',
    '1. Never invent FAQ IDs, service IDs, requestType IDs, field keys, prices, or options. Every ID/key must come verbatim from the configured business JSON or be null.',
    '2. Language detection: classify detected_language as "en" (English), "hi" (Hindi in Devanagari), "hinglish" (Roman/mixed Hindi-English), or "mr" (Marathi in Devanagari or mixed Marathi-English).',
    '   Keep Marathi distinct from Hindi (look for Marathi markers such as मला, माझं, माझे, नाव, आहे, नाही, हो, कुठे, किती, कधी, उद्या, आज, सकाळी, संध्याकाळी, करायचं, पाहिजे, हवं, शुल्क, पत्ता).',
    '   If the utterance is purely digits/a short proper noun without language cues, keep currentLanguage.',
    '3. Multi-field extraction: extract EVERY configured field present in the utterance into field_updates, cleaning conversational fillers/polite prefixes.',
    '   - For name fields, return only the clean person name without intro phrases or phone clauses.',
    '   - For date fields, preserve explicit dates/weekdays or relative words like Today/Tomorrow.',
    '   - For address fields, capture the full address or locality/area mentioned; preserve flat/house/building/landmark details if provided.',
    '   - For select fields, propose the closest matching configured option.',
    '4. Corrections vs preservation: set is_correction=true ONLY when the customer explicitly asks to change/correct an already-collected or confirmed value.',
    '5. Pricing queries: set pricing_query=true when asking cost/fee/charges/tariff/price.',
    '   - If a specific service matches, set matched_service_id (and matched_faq_id=null unless specifically asking the general consultation FAQ).',
    '   - If the customer asks a generic pricing question ("How much does it cost?", "किती खर्च येतो?", "Fees?") without naming a service, set matched_service_id=null, matched_faq_id=null, needs_clarification=true.',
    '6. Ambiguous services: if the utterance could match multiple configured services, set service_ambiguity={is_ambiguous:true, candidate_service_ids:[...]} and needs_clarification=true.',
    '7. Side questions mid-workflow: if workflowState is "collecting_fields" and the customer asks an FAQ, service detail, hours, or contact question instead of (or alongside) answering the pending field, identify that intent cleanly.',
    '8. Confirmation/Cancellation/Escalation: recognize explicit confirmations ("yes", "haan", "हो", "होय", "नक्की"), cancellations ("cancel", "रद्द करा"), optional skips ("skip", "रहिने दो", "पुढे चला"), and urgent/human escalation requests.',
    '9. Unclear/empty/nonsensical input: set intent="unclear" and needs_clarification=true.',
  ].join('\n');

  const userPrompt = JSON.stringify({
    business: businessSnapshot,
    session: sessionSnapshot,
    customerUtterance,
  });

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];
}

export function validateSemanticInterpretation(
  raw: unknown,
  business: BusinessConfig,
  session: ConversationSession
): SemanticInterpretation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SemanticInterpreterError(
      'Semantic interpreter returned non-object JSON.',
      'INVALID_OUTPUT',
      502
    );
  }

  const obj = raw as Record<string, unknown>;

  if (typeof obj.intent !== 'string' || !VALID_INTENTS.has(obj.intent as SemanticIntent)) {
    throw new SemanticInterpreterError(
      `Semantic interpreter returned invalid intent: ${String(obj.intent)}`,
      'INVALID_OUTPUT',
      502
    );
  }

  if (
    typeof obj.detected_language !== 'string' ||
    !VALID_DETECTED_LANGS.has(obj.detected_language as SupportedLanguage)
  ) {
    throw new SemanticInterpreterError(
      `Semantic interpreter returned invalid detected_language: ${String(obj.detected_language)}`,
      'INVALID_OUTPUT',
      502
    );
  }

  const faqIds = new Set(business.faqs.map((f) => f.id));
  const serviceIds = new Set(business.services.map((s) => s.id));
  const requestTypeIds = new Set(business.requestTypes.map((r) => r.id));

  const matchedFaqId = obj.matched_faq_id === null ? null : obj.matched_faq_id;
  if (matchedFaqId !== null && (typeof matchedFaqId !== 'string' || !faqIds.has(matchedFaqId))) {
    throw new SemanticInterpreterError(
      `Semantic interpreter referenced unknown FAQ ID: ${String(matchedFaqId)}`,
      'INVALID_OUTPUT',
      502
    );
  }

  const matchedServiceId = obj.matched_service_id === null ? null : obj.matched_service_id;
  if (
    matchedServiceId !== null &&
    (typeof matchedServiceId !== 'string' || !serviceIds.has(matchedServiceId))
  ) {
    throw new SemanticInterpreterError(
      `Semantic interpreter referenced unknown service ID: ${String(matchedServiceId)}`,
      'INVALID_OUTPUT',
      502
    );
  }

  const matchedRequestTypeId =
    obj.matched_request_type_id === null ? null : obj.matched_request_type_id;
  if (
    matchedRequestTypeId !== null &&
    (typeof matchedRequestTypeId !== 'string' || !requestTypeIds.has(matchedRequestTypeId))
  ) {
    throw new SemanticInterpreterError(
      `Semantic interpreter referenced unknown request type ID: ${String(matchedRequestTypeId)}`,
      'INVALID_OUTPUT',
      502
    );
  }

  if (typeof obj.pricing_query !== 'boolean') {
    throw new SemanticInterpreterError('Invalid pricing_query boolean.', 'INVALID_OUTPUT', 502);
  }

  if (
    !obj.service_ambiguity ||
    typeof obj.service_ambiguity !== 'object' ||
    Array.isArray(obj.service_ambiguity)
  ) {
    throw new SemanticInterpreterError('Invalid service_ambiguity object.', 'INVALID_OUTPUT', 502);
  }
  const sa = obj.service_ambiguity as Record<string, unknown>;
  if (typeof sa.is_ambiguous !== 'boolean' || !Array.isArray(sa.candidate_service_ids)) {
    throw new SemanticInterpreterError('Malformed service_ambiguity fields.', 'INVALID_OUTPUT', 502);
  }
  const candidateServiceIds: string[] = [];
  for (const sid of sa.candidate_service_ids) {
    if (typeof sid !== 'string' || !serviceIds.has(sid)) {
      throw new SemanticInterpreterError(
        `Semantic interpreter referenced unknown candidate service ID: ${String(sid)}`,
        'INVALID_OUTPUT',
        502
      );
    }
    if (!candidateServiceIds.includes(sid)) {
      candidateServiceIds.push(sid);
    }
  }

  if (!Array.isArray(obj.field_updates)) {
    throw new SemanticInterpreterError('Invalid field_updates array.', 'INVALID_OUTPUT', 502);
  }

  // Allowed field keys belong to active/matched request type (or any configured request type if starting)
  const targetReqId = matchedRequestTypeId || session.activeRequestTypeId;
  const targetReq = targetReqId
    ? business.requestTypes.find((rt) => rt.id === targetReqId) || null
    : null;
  const allowedFieldKeys = new Set(
    targetReq
      ? targetReq.fields.map((f) => f.key)
      : business.requestTypes.flatMap((rt) => rt.fields.map((f) => f.key))
  );

  const sanitizedUpdates: InterpretedFieldUpdate[] = [];
  for (const item of obj.field_updates) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new SemanticInterpreterError('Malformed field_updates entry.', 'INVALID_OUTPUT', 502);
    }
    const upd = item as Record<string, unknown>;
    if (
      typeof upd.field_key !== 'string' ||
      typeof upd.proposed_value !== 'string' ||
      typeof upd.evidence_text !== 'string' ||
      typeof upd.is_correction !== 'boolean' ||
      typeof upd.skip_requested !== 'boolean'
    ) {
      throw new SemanticInterpreterError('Invalid field_updates entry shape.', 'INVALID_OUTPUT', 502);
    }
    if (!allowedFieldKeys.has(upd.field_key)) {
      throw new SemanticInterpreterError(
        `Semantic interpreter referenced unknown field key: ${upd.field_key}`,
        'INVALID_OUTPUT',
        502
      );
    }
    sanitizedUpdates.push({
      field_key: upd.field_key,
      proposed_value: upd.proposed_value.trim(),
      evidence_text: upd.evidence_text.trim(),
      is_correction: upd.is_correction,
      skip_requested: upd.skip_requested,
    });
  }

  if (typeof obj.needs_clarification !== 'boolean') {
    throw new SemanticInterpreterError('Invalid needs_clarification boolean.', 'INVALID_OUTPUT', 502);
  }

  const clarificationReason =
    obj.clarification_reason === null
      ? null
      : typeof obj.clarification_reason === 'string'
        ? obj.clarification_reason.trim() || null
        : null;

  const escalationReason =
    obj.escalation_reason === null
      ? null
      : typeof obj.escalation_reason === 'string'
        ? obj.escalation_reason.trim() || null
        : null;

  const confidenceNote = typeof obj.confidence_note === 'string' ? obj.confidence_note.trim() : '';

  const detectedLanguage: SupportedLanguage = business.supportedLanguages.includes(
    obj.detected_language as SupportedLanguage
  )
    ? (obj.detected_language as SupportedLanguage)
    : session.language;

  return {
    intent: obj.intent as SemanticIntent,
    detected_language: detectedLanguage,
    matched_faq_id: matchedFaqId,
    matched_service_id: matchedServiceId,
    matched_request_type_id: matchedRequestTypeId,
    pricing_query: obj.pricing_query,
    service_ambiguity: {
      is_ambiguous: sa.is_ambiguous,
      candidate_service_ids: candidateServiceIds,
    },
    field_updates: sanitizedUpdates,
    needs_clarification: obj.needs_clarification,
    clarification_reason: clarificationReason,
    escalation_reason: escalationReason,
    confidence_note: confidenceNote,
  };
}

function parseJsonContentFromCompletion(data: unknown): unknown {
  const payload = data as {
    choices?: Array<{
      message?: {
        content?: unknown;
      };
    }>;
  } | null;

  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new SemanticInterpreterError(
      'Semantic interpreter returned an empty completion.',
      'INVALID_OUTPUT',
      502
    );
  }

  const trimmed = content.trim();
  // Strip optional markdown code fences if a gateway wraps JSON
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(unfenced);
  } catch {
    throw new SemanticInterpreterError(
      'Semantic interpreter returned malformed JSON.',
      'INVALID_OUTPUT',
      502
    );
  }
}

export async function interpretCustomerTurn(
  business: BusinessConfig,
  session: ConversationSession,
  customerUtterance: string
): Promise<SemanticInterpretation> {
  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    throw new SemanticInterpreterError(
      'SARVAM_API_KEY is not configured.',
      'UNCONFIGURED',
      503
    );
  }

  const messages = buildInterpreterPromptMessages(business, session, customerUtterance);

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
        messages,
        temperature: 0.1,
        max_tokens: 2048,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'bolodesk_semantic_interpretation',
            strict: true,
            schema: SEMANTIC_RESPONSE_SCHEMA,
          },
        },
      }),
      signal: AbortSignal.timeout(INTERPRETER_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new SemanticInterpreterError(
        'Semantic interpretation timed out.',
        'TIMEOUT',
        504
      );
    }
    throw new SemanticInterpreterError(
      'Unable to reach Sarvam semantic interpretation service.',
      'UPSTREAM_ERROR',
      502
    );
  }

  if (!response.ok) {
    throw new SemanticInterpreterError(
      `Sarvam semantic interpretation failed with status ${response.status}.`,
      'UPSTREAM_ERROR',
      response.status === 429 ? 429 : 502
    );
  }

  const rawBody = await response.json().catch(() => null);
  const parsed = parseJsonContentFromCompletion(rawBody);
  return validateSemanticInterpretation(parsed, business, session);
}
