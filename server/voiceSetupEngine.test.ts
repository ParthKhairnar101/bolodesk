import assert from 'node:assert/strict';
import test from 'node:test';
import { createBlankDemoBusinessDraft } from './db.ts';
import { SARVAM_CHAT_COMPLETIONS_ENDPOINT } from './semanticInterpreter.ts';
import type { DemoWorkspace } from './types.ts';
import {
  acceptSuggestedFaqInWorkspace,
  acceptSuggestedFieldInWorkspace,
  applyVoiceSetupPatch,
  computeMissingSetupFields,
  createInitialVoiceSetupGreeting,
  dismissSuggestedFaqInWorkspace,
  dismissSuggestedFieldInWorkspace,
  interpretVoiceSetupWithSarvam,
  processVoiceSetupTurn,
  validateDemoWorkspaceForLaunch,
  VoiceSetupError,
} from './voiceSetupEngine.ts';
import { buildQrSvgPath, generateQrMatrix } from '../src/utils/qrSvg.ts';

function makeBlankWorkspace(lang: 'en' | 'hi' | 'hinglish' | 'mr' = 'en'): DemoWorkspace {
  const now = '2026-03-01T10:00:00.000Z';
  const draftBusiness = createBlankDemoBusinessDraft('demobiz_test_1', lang);
  return {
    id: 'demows_test_1',
    token: 'test_token_123456',
    status: 'draft',
    origin: null,
    setupLanguage: lang,
    draftBusiness,
    setupMessages: [
      {
        id: 'vsm_init_1',
        role: 'assistant',
        content: createInitialVoiceSetupGreeting(lang),
        language: lang,
        timestamp: now,
      },
    ],
    missingFields: computeMissingSetupFields(draftBusiness),
    pendingSuggestions: { faqs: [], fields: [] },
    confirmedBusiness: null,
    activeConversationId: null,
    createdAt: now,
    updatedAt: now,
    endedAt: null,
    expiresAt: null,
    lastActivityAt: now,
  };
}

function makeSarvamCompletionResponse(payload: Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({
      choices: [
        {
          message: {
            content: JSON.stringify(payload),
          },
        },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

test('processVoiceSetupTurn throws VoiceSetupError UNCONFIGURED without silent regex fallback when SARVAM_API_KEY is missing', async () => {
  const prevKey = process.env.SARVAM_API_KEY;
  delete process.env.SARVAM_API_KEY;

  try {
    const ws = makeBlankWorkspace('en');
    await assert.rejects(
      () =>
        processVoiceSetupTurn(
          ws,
          'My business is Glow Studio in Koregaon Park. Haircut costs 500 rupees and shaving costs 200.'
        ),
      (err: unknown) => {
        assert.ok(err instanceof VoiceSetupError);
        assert.equal(err.code, 'UNCONFIGURED');
        assert.equal(err.statusCode, 503);
        return true;
      }
    );
    // Original workspace remains untouched
    assert.equal(ws.draftBusiness.name, '');
    assert.equal(ws.draftBusiness.services.length, 0);
    assert.equal(ws.setupMessages.length, 1);
  } finally {
    if (prevKey !== undefined) {
      process.env.SARVAM_API_KEY = prevKey;
    }
  }
});

test('interpretVoiceSetupWithSarvam surfaces explicit VoiceSetupError on HTTP 500, timeout, empty completion, and malformed JSON', async () => {
  const realFetch = globalThis.fetch;
  const prevKey = process.env.SARVAM_API_KEY;
  process.env.SARVAM_API_KEY = 'mock_sarvam_setup_key';

  let mode: 'http500' | 'timeout' | 'empty' | 'malformed' | 'bad_schema' = 'http500';
  globalThis.fetch = (async (): Promise<Response> => {
    if (mode === 'http500') {
      return new Response('upstream failure', { status: 500 });
    }
    if (mode === 'timeout') {
      const err = new Error('timed out');
      err.name = 'TimeoutError';
      throw err;
    }
    if (mode === 'empty') {
      return new Response(JSON.stringify({ choices: [{ message: { content: '   ' } }] }), {
        status: 200,
      });
    }
    if (mode === 'malformed') {
      return new Response(JSON.stringify({ choices: [{ message: { content: 'not json {' } }] }), {
        status: 200,
      });
    }
    return makeSarvamCompletionResponse({ invalid: true });
  }) as typeof fetch;

  try {
    const ws = makeBlankWorkspace('en');

    mode = 'http500';
    await assert.rejects(
      () => interpretVoiceSetupWithSarvam(ws, 'My business is Glow Studio'),
      (err: unknown) => err instanceof VoiceSetupError && err.code === 'UPSTREAM_ERROR' && err.statusCode === 502
    );

    mode = 'timeout';
    await assert.rejects(
      () => interpretVoiceSetupWithSarvam(ws, 'My business is Glow Studio'),
      (err: unknown) => err instanceof VoiceSetupError && err.code === 'TIMEOUT' && err.statusCode === 504
    );

    mode = 'empty';
    await assert.rejects(
      () => interpretVoiceSetupWithSarvam(ws, 'My business is Glow Studio'),
      (err: unknown) => err instanceof VoiceSetupError && err.code === 'INVALID_OUTPUT'
    );

    mode = 'malformed';
    await assert.rejects(
      () => interpretVoiceSetupWithSarvam(ws, 'My business is Glow Studio'),
      (err: unknown) => err instanceof VoiceSetupError && err.code === 'INVALID_OUTPUT'
    );

    mode = 'bad_schema';
    await assert.rejects(
      () => interpretVoiceSetupWithSarvam(ws, 'My business is Glow Studio'),
      (err: unknown) => err instanceof VoiceSetupError && err.code === 'INVALID_OUTPUT'
    );
  } finally {
    globalThis.fetch = realFetch;
    if (prevKey !== undefined) {
      process.env.SARVAM_API_KEY = prevKey;
    } else {
      delete process.env.SARVAM_API_KEY;
    }
  }
});

test('Glow Studio regression: Sarvam 105B fills salon identity, synthesized description, services/prices, and continues naturally without re-asking saved fields', async () => {
  const realFetch = globalThis.fetch;
  const prevKey = process.env.SARVAM_API_KEY;
  process.env.SARVAM_API_KEY = 'mock_sarvam_setup_key';

  const capturedRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
  let turnIndex = 0;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    capturedRequests.push({ url, body });

    turnIndex += 1;
    if (turnIndex === 1) {
      return makeSarvamCompletionResponse({
        intent: 'provide_details',
        detected_language: 'en',
        business_patch: {
          name: 'Glow Studio',
          category: 'Salon & Wellness',
          tagline: 'Haircuts & grooming in Koregaon Park',
          description: 'Salon in Koregaon Park offering haircuts and shaving.',
          address: 'Koregaon Park',
          phone: null,
          supported_languages: ['en', 'hi', 'hinglish', 'mr'],
          operating_hours_summary: null,
          services_upsert: [
            {
              name: 'Haircut',
              description: 'Styled haircut session',
              duration: '',
              price: '500 rupees',
              keywords: ['haircut', 'hair', 'cut'],
            },
            {
              name: 'Shaving',
              description: 'Clean shave and grooming',
              duration: '',
              price: '200',
              keywords: ['shaving', 'shave', 'beard'],
            },
          ],
          services_remove_names: [],
          faqs_upsert: [],
          faqs_remove_questions: [],
          request_types_upsert: [],
          callback_sla_text: null,
        },
        suggested_faqs: [],
        suggested_fields: [],
        assistant_reply:
          'Got it! I have added Glow Studio in Koregaon Park with Haircut (Rs. 500) and Shaving (Rs. 200). What details should customers share when booking an appointment, and what are your hours?',
      });
    }

    if (turnIndex === 2) {
      return makeSarvamCompletionResponse({
        intent: 'correction',
        detected_language: 'en',
        business_patch: {
          name: null,
          category: null,
          tagline: null,
          description: null,
          address: null,
          phone: null,
          supported_languages: null,
          operating_hours_summary: [
            { day: 'Monday', open: '10:00', close: '21:00', closed: false },
            { day: 'Tuesday', open: '10:00', close: '21:00', closed: false },
          ],
          services_upsert: [
            {
              name: 'Haircut',
              price: '₹600',
            },
          ],
          services_remove_names: [],
          faqs_upsert: [],
          faqs_remove_questions: [],
          request_types_upsert: [
            {
              name: 'Salon Appointment',
              description: 'Book a haircut or shaving slot',
              keywords: ['book', 'appointment', 'slot'],
              fields: [
                { key: 'customer_name', label: 'Customer Name', type: 'text', required: true },
                { key: 'mobile_number', label: 'Mobile Number', type: 'phone', required: true },
                { key: 'service_name', label: 'Service', type: 'select', required: true },
              ],
            },
          ],
          callback_sla_text: null,
        },
        suggested_faqs: [
          {
            question: 'Do you accept walk-ins?',
            answer: 'Yes, walk-ins are welcome based on stylist availability.',
            answerHi: 'हाँ, उपलब्धता के अनुसार वॉक-इन सेवा भी उपलब्ध है।',
            keywords: ['walk-in', 'appointment'],
          },
        ],
        suggested_fields: [
          {
            workflow_name: 'Salon Appointment',
            key: 'preferred_time',
            label: 'Preferred Time',
            type: 'time',
            required: false,
          },
        ],
        assistant_reply:
          'Updated Haircut to Rs. 600 and set up your Salon Appointment workflow. I also added two optional suggestions you can review above before launching.',
      });
    }

    return makeSarvamCompletionResponse({
      intent: 'question_or_advice',
      detected_language: 'en',
      business_patch: {
        name: null,
        category: null,
        tagline: null,
        description: null,
        address: null,
        phone: null,
        supported_languages: null,
        operating_hours_summary: null,
        services_upsert: [],
        services_remove_names: [],
        faqs_upsert: [],
        faqs_remove_questions: [],
        request_types_upsert: [],
        callback_sla_text: null,
      },
      suggested_faqs: [],
      suggested_fields: [],
      assistant_reply:
        'You already have Glow Studio, services, and your Salon Appointment workflow configured — you are ready to review and launch your demo anytime!',
    });
  }) as typeof fetch;

  try {
    let ws = makeBlankWorkspace('en');
    const glowUtterance =
      'My business is Glow Studio in Koregaon Park. Haircut costs 500 rupees and shaving costs 200.';

    ws = await processVoiceSetupTurn(ws, glowUtterance);

    assert.equal(capturedRequests[0].url, SARVAM_CHAT_COMPLETIONS_ENDPOINT);
    assert.equal(capturedRequests[0].body.model, 'sarvam-105b');
    assert.equal(capturedRequests[0].body.temperature, 0.2);

    assert.equal(ws.draftBusiness.name, 'Glow Studio');
    assert.equal(ws.draftBusiness.category, 'Salon & Wellness');
    assert.equal(ws.draftBusiness.address, 'Koregaon Park');
    assert.equal(
      ws.draftBusiness.description,
      'Salon in Koregaon Park offering haircuts and shaving.'
    );
    assert.notEqual(ws.draftBusiness.description, glowUtterance);
    assert.equal(ws.draftBusiness.phone, '');
    assert.doesNotMatch(JSON.stringify(ws.draftBusiness), /Arogya|Dental|Root Canal/i);

    const haircut = ws.draftBusiness.services.find((s) => s.name === 'Haircut');
    const shaving = ws.draftBusiness.services.find((s) => s.name === 'Shaving');
    assert.equal(haircut?.price, 'Rs. 500');
    assert.equal(shaving?.price, 'Rs. 200');

    const reply1 = ws.setupMessages[ws.setupMessages.length - 1].content;
    assert.match(reply1, /Glow Studio/);
    assert.doesNotMatch(reply1, /share:\s*Business Name/i);
    assert.doesNotMatch(reply1, /share:.*At least one Service/i);

    // Turn 2: correction + workflow + suggestions
    ws = await processVoiceSetupTurn(
      ws,
      'Actually haircut is 600, open 10 to 9 Mon-Tue, collect name, mobile number, and service.'
    );

    // Full history should be included in turn 2 messages
    const turn2Messages = capturedRequests[1].body.messages as Array<{ role: string; content: string }>;
    assert.ok(turn2Messages.some((m) => m.role === 'user' && m.content === glowUtterance));

    const haircuts = ws.draftBusiness.services.filter((s) => /haircut/i.test(s.name));
    assert.equal(haircuts.length, 1);
    assert.equal(haircuts[0].price, 'Rs. 600');

    // Phone prompt rule
    const mobileField = ws.draftBusiness.requestTypes[0]?.fields.find((f) => f.type === 'phone');
    assert.ok(mobileField);
    assert.doesNotMatch(mobileField.promptEn, /10-digit/i);

    // Pending suggestions queued for owner approval without silently mutating draft
    assert.equal(ws.pendingSuggestions.faqs.length, 1);
    assert.equal(ws.pendingSuggestions.fields.length, 1);
    assert.equal(ws.draftBusiness.faqs.length, 0);

    // Ready for launch now that required fields exist
    assert.equal(validateDemoWorkspaceForLaunch(ws.draftBusiness).ok, true);

    // Turn 3: general question leaves draft & suggestions intact
    const snapshotDraftBeforeQuestion = { ...ws.draftBusiness, updatedAt: '' };
    ws = await processVoiceSetupTurn(ws, 'Am I ready to launch?');
    assert.deepEqual({ ...ws.draftBusiness, updatedAt: '' }, snapshotDraftBeforeQuestion);
    assert.match(ws.setupMessages[ws.setupMessages.length - 1].content, /ready to review and launch/i);

    // Accept FAQ suggestion (with edit override) and verify it merges into draft
    const faqSugId = ws.pendingSuggestions.faqs[0].id;
    ws = acceptSuggestedFaqInWorkspace(ws, faqSugId, {
      answer: 'Yes, walk-ins are welcome daily.',
    });
    assert.equal(ws.pendingSuggestions.faqs.length, 0);
    assert.equal(ws.draftBusiness.faqs.length, 1);
    assert.equal(ws.draftBusiness.faqs[0].answer, 'Yes, walk-ins are welcome daily.');
    // Localized answerHi from suggestion should still be preserved
    assert.equal(ws.draftBusiness.faqs[0].answerHi, 'हाँ, उपलब्धता के अनुसार वॉक-इन सेवा भी उपलब्ध है।');

    // Dismiss field suggestion without adding to requestTypes
    const fieldSugId = ws.pendingSuggestions.fields[0].id;
    const fieldCountBeforeDismiss = ws.draftBusiness.requestTypes[0].fields.length;
    ws = dismissSuggestedFieldInWorkspace(ws, fieldSugId);
    assert.equal(ws.pendingSuggestions.fields.length, 0);
    assert.equal(ws.draftBusiness.requestTypes[0].fields.length, fieldCountBeforeDismiss);
  } finally {
    globalThis.fetch = realFetch;
    if (prevKey !== undefined) {
      process.env.SARVAM_API_KEY = prevKey;
    } else {
      delete process.env.SARVAM_API_KEY;
    }
  }
});

test('applyVoiceSetupPatch preserves existing FAQ localizations and supports field/FAQ removal', () => {
  let ws = makeBlankWorkspace('en');
  let draft = applyVoiceSetupPatch(ws.draftBusiness, {
    name: 'Chai & Crumb',
    description: 'Artisanal cafe',
    services_upsert: [
      { name: 'Masala Chai', price: '₹80' },
      { name: 'Bun Maska', price: '120' },
    ],
    faqs_upsert: [
      {
        question: 'Is parking available?',
        answer: 'Yes, two-wheeler parking is available outside.',
        answerHi: 'हाँ, बाहर टू-व्हीलर पार्किंग उपलब्ध है।',
        answerMr: 'होय, बाहेर दुचाकी पार्किंग उपलब्ध आहे.',
      },
    ],
    request_types_upsert: [
      {
        name: 'Table Reservation',
        fields: [
          { key: 'customer_name', label: 'Name', type: 'text', required: true },
          { key: 'guests', label: 'Guests', type: 'text', required: true },
        ],
      },
    ],
  });

  // Update English FAQ answer without wiping Hindi/Marathi translations
  draft = applyVoiceSetupPatch(draft, {
    faqs_upsert: [
      {
        question: 'Is parking available?',
        answer: 'Yes, free two-wheeler and street car parking is available.',
      },
    ],
    services_remove_names: ['Bun Maska'],
    request_types_upsert: [
      {
        name: 'Table Reservation',
        remove_field_keys: ['guests'],
      },
    ],
  });

  assert.equal(draft.services.length, 1);
  assert.equal(draft.services[0].name, 'Masala Chai');
  assert.equal(draft.services[0].price, 'Rs. 80');
  assert.equal(draft.faqs[0].answerHi, 'हाँ, बाहर टू-व्हीलर पार्किंग उपलब्ध है।');
  assert.equal(draft.faqs[0].answerMr, 'होय, बाहेर दुचाकी पार्किंग उपलब्ध आहे.');
  assert.deepEqual(
    draft.requestTypes[0].fields.map((f) => f.key),
    ['customer_name']
  );

  // Also cover dismissSuggestedFaqInWorkspace & acceptSuggestedFieldInWorkspace
  ws = {
    ...ws,
    draftBusiness: draft,
    pendingSuggestions: {
      faqs: [{ id: 'sfaq_1', question: 'Do you deliver?', answer: 'Yes within 5 km.', keywords: [] }],
      fields: [
        {
          id: 'sfld_1',
          workflowName: 'Table Reservation',
          key: 'mobile_number',
          label: 'Mobile Number',
          type: 'phone',
          required: true,
          options: [],
        },
      ],
    },
  };

  ws = dismissSuggestedFaqInWorkspace(ws, 'sfaq_1');
  assert.equal(ws.pendingSuggestions.faqs.length, 0);

  ws = acceptSuggestedFieldInWorkspace(ws, 'sfld_1');
  assert.equal(ws.pendingSuggestions.fields.length, 0);
  assert.ok(ws.draftBusiness.requestTypes[0].fields.some((f) => f.key === 'mobile_number'));
});

test('QR generator builds valid ISO 18004 matrix with finder patterns, dark module, and SVG path', () => {
  const url = 'https://bolodesk.example.com/?demo=AbC123_xyz&mode=customer&ck=secret123';
  const { size, modules } = generateQrMatrix(url);
  assert.ok(size >= 21 && (size - 17) % 4 === 0);
  assert.equal(modules.length, size * size);

  // Top-left finder corners dark & center dark
  assert.equal(modules[0], 1);
  assert.equal(modules[6], 1);
  assert.equal(modules[3 * size + 3], 1);
  // Dark module at (4*version + 9, 8) = (size - 8, 8)
  assert.equal(modules[(size - 8) * size + 8], 1);

  const svg = buildQrSvgPath(url, 2);
  assert.equal(svg.viewBoxSize, size + 4);
  assert.ok(svg.pathData.startsWith('M'));
  assert.ok(svg.pathData.length > 200);
});
