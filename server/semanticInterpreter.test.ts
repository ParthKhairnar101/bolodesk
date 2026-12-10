import assert from 'node:assert/strict';
import test from 'node:test';
import { createSampleBusinessConfig } from './db.ts';
import {
  buildInterpreterPromptMessages,
  interpretCustomerTurn,
  SARVAM_CHAT_COMPLETIONS_ENDPOINT,
  SARVAM_INTERPRETER_MODEL,
  SemanticInterpreterError,
  validateSemanticInterpretation,
} from './semanticInterpreter.ts';
import type { BusinessConfig, ConversationSession } from './types.ts';

function makeApplianceBusiness(): BusinessConfig {
  const now = new Date().toISOString();
  return {
    id: 'biz_seva_appliances',
    name: 'Seva Home Appliance Care',
    category: 'Home Repair',
    tagline: 'Trusted doorstep AC & washing machine service',
    description: 'Doorstep appliance diagnostics and repairs across Pune.',
    address: 'Paud Road, Pune',
    phone: '+91 20 2544 1122',
    supportedLanguages: ['en', 'hi', 'hinglish', 'mr'],
    operatingHours: [{ day: 'Monday', open: '09:00', close: '20:00', closed: false }],
    services: [
      {
        id: 'srv_ac_service',
        name: 'AC Deep Cleaning & Gas Check',
        description: 'Complete split or window AC foam jet wash and cooling check.',
        duration: '60 mins',
        price: 'Rs. 699',
        keywords: ['ac', 'cooling', 'service'],
      },
      {
        id: 'srv_washer',
        name: 'Washing Machine Repair',
        description: 'Front-load & top-load drum and drain repair.',
        duration: '45 mins',
        price: 'Rs. 499 inspection',
        keywords: ['washer', 'washing machine'],
      },
    ],
    faqs: [
      {
        id: 'faq_visit',
        question: 'What is the home visit inspection charge?',
        answer: 'Home visit inspection starts at Rs. 299.',
        answerMr: 'घरगुती तपासणी शुल्क 299 रुपयांपासून सुरू होते.',
        keywords: ['visit', 'inspection', 'charge'],
      },
    ],
    requestTypes: [
      {
        id: 'req_home_visit',
        name: 'Technician Home Visit',
        description: 'Schedule a technician visit to your home.',
        keywords: ['technician', 'visit', 'repair'],
        confirmationLabel: 'Home Visit Booking',
        fields: [
          {
            key: 'customer_name',
            label: 'Customer Name',
            type: 'text',
            required: true,
            placeholder: 'Full name',
            options: [],
            promptEn: 'What is your name?',
            promptHi: 'आपका नाम क्या है?',
            promptHinglish: 'Aapka naam kya hai?',
            promptMr: 'तुमचे नाव काय आहे?',
          },
          {
            key: 'mobile_number',
            label: 'Mobile Number',
            type: 'phone',
            required: true,
            placeholder: '10-digit number',
            options: [],
            promptEn: 'Please share your 10-digit mobile number.',
            promptHi: 'कृपया 10 अंकों का मोबाइल नंबर बताएं।',
            promptHinglish: 'Please 10-digit mobile number batayein.',
            promptMr: 'कृपया तुमचा १० अंकी मोबाईल नंबर सांगा.',
          },
          {
            key: 'visit_address',
            label: 'Home Address',
            type: 'address',
            required: true,
            placeholder: 'Flat/House, Building, Locality',
            options: [],
            promptEn: 'Please share your complete home address with flat/house number and landmark.',
            promptHi: 'कृपया अपना पूरा पता बताएं।',
            promptHinglish: 'Please apna poora address batayein.',
            promptMr: 'कृपया तुमचा पूर्ण घरचा पत्ता (फ्लॅट/घर क्रमांक व जवळची खूण) सांगा.',
          },
          {
            key: 'appliance_type',
            label: 'Appliance Service',
            type: 'select',
            required: true,
            placeholder: 'Select service',
            options: ['AC Deep Cleaning & Gas Check', 'Washing Machine Repair'],
            promptEn: 'Which service do you need?',
            promptHi: 'आपको कौन सी सेवा चाहिए?',
            promptHinglish: 'Aapko kaunsi service chahiye?',
            promptMr: 'तुम्हाला कोणती सेवा हवी आहे?',
          },
        ],
      },
    ],
    escalationRules: {
      allowCustomerEscalation: true,
      triggerKeywords: ['manager', 'human'],
      autoEscalateUrgentKeywords: ['short circuit', 'sparking'],
      escalateAfterHours: false,
      callbackSlaText: 'Within 30 minutes',
      escalationMessageEn: 'Connecting you with our dispatch team.',
      escalationMessageHi: 'डिस्पैच टीम को सूचित किया जा रहा है।',
      escalationMessageHinglish: 'Dispatch team ko inform kar diya hai.',
      escalationMessageMr: 'तुमची विनंती आमच्या डिस्पॅच टीमकडे पाठवली आहे.',
    },
    updatedAt: now,
  };
}

function makeSession(businessId: string): ConversationSession {
  const now = new Date().toISOString();
  return {
    id: 'conv_interp_test',
    businessId,
    language: 'en',
    state: 'idle',
    activeRequestTypeId: null,
    collectedData: {},
    fieldStates: {},
    pendingFieldKey: null,
    pendingAddressDetailKey: null,
    askedOptionalKeys: [],
    messages: [],
    linkedRequestId: null,
    createdAt: now,
    updatedAt: now,
  };
}

test('buildInterpreterPromptMessages adapts dynamically to non-dental business config and includes Marathi rules', () => {
  const applianceBiz = makeApplianceBusiness();
  const session = makeSession(applianceBiz.id);

  const messages = buildInterpreterPromptMessages(
    applianceBiz,
    session,
    'मला उद्या AC service करायची आहे'
  );

  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[1].role, 'user');
  assert.match(messages[0].content, /Marathi/);
  assert.match(messages[0].content, /address fields/);

  const payload = JSON.parse(messages[1].content) as {
    business: { name: string; requestTypes: Array<{ id: string; fields: Array<{ key: string; type: string }> }> };
    customerUtterance: string;
  };
  assert.equal(payload.business.name, 'Seva Home Appliance Care');
  assert.equal(payload.business.requestTypes[0].id, 'req_home_visit');
  assert.ok(
    payload.business.requestTypes[0].fields.some(
      (f) => f.key === 'visit_address' && f.type === 'address'
    )
  );
  assert.doesNotMatch(messages[1].content, /Arogya Care Dental/);
  assert.equal(payload.customerUtterance, 'मला उद्या AC service करायची आहे');
});

test('interpretCustomerTurn calls Sarvam /v2/chat/completions with sarvam-105b, strict json_schema, and api-subscription-key', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.SARVAM_API_KEY;
  process.env.SARVAM_API_KEY = 'mock_sarvam_key';

  let capturedUrl = '';
  let capturedHeaders: Record<string, string> = {};
  let capturedBody: Record<string, unknown> = {};

  const sampleBusiness = createSampleBusinessConfig();
  const session = makeSession(sampleBusiness.id);

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = typeof input === 'string' ? input : input.toString();
    capturedHeaders = (init?.headers || {}) as Record<string, string>;
    capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;

    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                intent: 'request_creation',
                detected_language: 'mr',
                matched_faq_id: null,
                matched_service_id: 'srv_consultation',
                matched_request_type_id: 'req_appointment',
                pricing_query: false,
                service_ambiguity: {
                  is_ambiguous: false,
                  candidate_service_ids: [],
                },
                field_updates: [
                  {
                    field_key: 'patient_name',
                    proposed_value: 'Sneha Kulkarni',
                    evidence_text: 'माझं नाव स्नेहा कुलकर्णी आहे',
                    is_correction: false,
                    skip_requested: false,
                  },
                ],
                needs_clarification: false,
                clarification_reason: null,
                escalation_reason: null,
                confidence_note: 'Extracted name and appointment intent in Marathi',
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const result = await interpretCustomerTurn(
      sampleBusiness,
      session,
      'माझं नाव स्नेहा कुलकर्णी आहे आणि मला appointment हवी आहे'
    );

    assert.equal(capturedUrl, SARVAM_CHAT_COMPLETIONS_ENDPOINT);
    assert.equal(capturedHeaders['api-subscription-key'], 'mock_sarvam_key');
    assert.equal(capturedBody.model, SARVAM_INTERPRETER_MODEL);
    const rf = capturedBody.response_format as {
      type?: string;
      json_schema?: { strict?: boolean };
    };
    assert.equal(rf?.type, 'json_schema');
    assert.equal(rf?.json_schema?.strict, true);

    assert.equal(result.intent, 'request_creation');
    assert.equal(result.detected_language, 'mr');
    assert.equal(result.matched_request_type_id, 'req_appointment');
    assert.equal(result.field_updates[0].proposed_value, 'Sneha Kulkarni');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.SARVAM_API_KEY;
    else process.env.SARVAM_API_KEY = originalKey;
  }
});

test('validateSemanticInterpretation rejects invented FAQ IDs, service IDs, candidate IDs, request type IDs, and field keys', () => {
  const business = createSampleBusinessConfig();
  const session = makeSession(business.id);

  const baseValid = {
    intent: 'faq',
    detected_language: 'en',
    matched_faq_id: 'faq_fee',
    matched_service_id: null,
    matched_request_type_id: null,
    pricing_query: true,
    service_ambiguity: { is_ambiguous: false, candidate_service_ids: [] },
    field_updates: [],
    needs_clarification: false,
    clarification_reason: null,
    escalation_reason: null,
    confidence_note: 'ok',
  };

  assert.throws(
    () =>
      validateSemanticInterpretation(
        { ...baseValid, matched_faq_id: 'faq_invented_999' },
        business,
        session
      ),
    (err: unknown) => err instanceof SemanticInterpreterError && err.code === 'INVALID_OUTPUT'
  );

  assert.throws(
    () =>
      validateSemanticInterpretation(
        { ...baseValid, matched_service_id: 'srv_fake' },
        business,
        session
      ),
    (err: unknown) => err instanceof SemanticInterpreterError && err.code === 'INVALID_OUTPUT'
  );

  assert.throws(
    () =>
      validateSemanticInterpretation(
        {
          ...baseValid,
          service_ambiguity: { is_ambiguous: true, candidate_service_ids: ['srv_nonexistent'] },
        },
        business,
        session
      ),
    (err: unknown) => err instanceof SemanticInterpreterError && err.code === 'INVALID_OUTPUT'
  );

  assert.throws(
    () =>
      validateSemanticInterpretation(
        { ...baseValid, matched_request_type_id: 'req_fake' },
        business,
        session
      ),
    (err: unknown) => err instanceof SemanticInterpreterError && err.code === 'INVALID_OUTPUT'
  );

  assert.throws(
    () =>
      validateSemanticInterpretation(
        {
          ...baseValid,
          intent: 'provide_fields',
          matched_request_type_id: 'req_appointment',
          field_updates: [
            {
              field_key: 'hallucinated_field',
              proposed_value: 'abc',
              evidence_text: 'abc',
              is_correction: false,
              skip_requested: false,
            },
          ],
        },
        business,
        session
      ),
    (err: unknown) => err instanceof SemanticInterpreterError && err.code === 'INVALID_OUTPUT'
  );
});

test('interpretCustomerTurn classifies malformed JSON, upstream 500, and timeout cleanly as SemanticInterpreterError', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.SARVAM_API_KEY;
  process.env.SARVAM_API_KEY = 'mock_sarvam_key';

  const business = createSampleBusinessConfig();
  const session = makeSession(business.id);

  try {
    // 1. Malformed JSON completion
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: 'not json at all' } }] }), {
        status: 200,
      })) as typeof fetch;

    await assert.rejects(
      () => interpretCustomerTurn(business, session, 'Hello'),
      (err: unknown) => err instanceof SemanticInterpreterError && err.code === 'INVALID_OUTPUT'
    );

    // 2. Upstream HTTP 500
    globalThis.fetch = (async () =>
      new Response('upstream error', { status: 500 })) as typeof fetch;

    await assert.rejects(
      () => interpretCustomerTurn(business, session, 'Hello'),
      (err: unknown) => err instanceof SemanticInterpreterError && err.code === 'UPSTREAM_ERROR'
    );

    // 3. Timeout error
    globalThis.fetch = (async () => {
      const e = new Error('timed out');
      e.name = 'TimeoutError';
      throw e;
    }) as typeof fetch;

    await assert.rejects(
      () => interpretCustomerTurn(business, session, 'Hello'),
      (err: unknown) => err instanceof SemanticInterpreterError && err.code === 'TIMEOUT'
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.SARVAM_API_KEY;
    else process.env.SARVAM_API_KEY = originalKey;
  }
});
