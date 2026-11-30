import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { closeDb, createSampleBusinessConfig, generateRequestId, getDb, saveBusinessConfig } from './db.ts';
import { createApiApp } from './routes.ts';
import type { BusinessConfig, ConversationSession, ServiceRequestRecord } from './types.ts';

let tempDir = '';
let server: http.Server;
let baseUrl = '';
const originalDbPath = process.env.DATABASE_PATH;
const originalSarvamKey = process.env.SARVAM_API_KEY;

async function apiJson<T>(
  urlPath: string,
  init?: RequestInit
): Promise<{ status: number; data: T & { error?: string } }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
    ...init,
  });
  const data = (await res.json()) as T & { error?: string };
  return { status: res.status, data };
}

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bolodesk-api-test-'));
  process.env.DATABASE_PATH = path.join(tempDir, 'test-bolodesk.db');
  delete process.env.SARVAM_API_KEY;
  closeDb();

  const app = createApiApp();
  server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  closeDb();
  if (originalDbPath !== undefined) {
    process.env.DATABASE_PATH = originalDbPath;
  } else {
    delete process.env.DATABASE_PATH;
  }
  if (originalSarvamKey !== undefined) {
    process.env.SARVAM_API_KEY = originalSarvamKey;
  }
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Health and voice status report healthy SQLite and unconfigured Sarvam state without secrets', async () => {
  const health = await apiJson<{ status: string; database: string }>('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.status, 'ok');
  assert.equal(health.data.database, 'sqlite');

  const voice = await apiJson<{ configured: boolean }>('/api/voice/status');
  assert.equal(voice.status, 200);
  assert.equal(voice.data.configured, false);

  const missingConv = await apiJson('/api/desk/conversations/conv_does_not_exist');
  assert.equal(missingConv.status, 404);

  const unknownEndpoint = await apiJson('/api/does-not-exist');
  assert.equal(unknownEndpoint.status, 404);
});

test('Malformed JSON and invalid payloads return clean 400 JSON errors', async () => {
  const badJsonRes = await fetch(`${baseUrl}/api/desk/conversations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"broken": ',
  });
  assert.equal(badJsonRes.status, 400);
  const badJsonBody = (await badJsonRes.json()) as { error?: string };
  assert.match(badJsonBody.error || '', /Malformed JSON/);

  const conv = await apiJson<{ session: ConversationSession }>('/api/desk/conversations', {
    method: 'POST',
    body: JSON.stringify({ language: 'en' }),
  });
  assert.equal(conv.status, 201);

  const badReqType = await apiJson(`/api/desk/conversations/${conv.data.session.id}/message`, {
    method: 'POST',
    body: JSON.stringify({ message: 'Hello', requestTypeId: 'non_existent_rt' }),
  });
  assert.equal(badReqType.status, 400);

  const badAction = await apiJson(`/api/desk/conversations/${conv.data.session.id}/message`, {
    method: 'POST',
    body: JSON.stringify({ message: 'Hello', action: 'delete_all' }),
  });
  assert.equal(badAction.status, 400);

  const badStatus = await apiJson('/api/requests?status=invalid_filter');
  assert.equal(badStatus.status, 400);
});

test('Business configuration validation accepts sample data and rejects invalid configs with actionable errors', async () => {
  const validSample = createSampleBusinessConfig();
  const validRes = await apiJson<{ business: BusinessConfig }>('/api/business', {
    method: 'PUT',
    body: JSON.stringify(validSample),
  });
  assert.equal(validRes.status, 200);

  const duplicateFieldKey = createSampleBusinessConfig();
  duplicateFieldKey.requestTypes[0].fields[1].key = duplicateFieldKey.requestTypes[0].fields[0].key;
  const dupKeyRes = await apiJson('/api/business', {
    method: 'PUT',
    body: JSON.stringify(duplicateFieldKey),
  });
  assert.equal(dupKeyRes.status, 400);
  assert.match(dupKeyRes.data.error || '', /Duplicate field key/i);

  const emptySelect = createSampleBusinessConfig();
  const selectField = emptySelect.requestTypes[0].fields.find((f) => f.type === 'select');
  assert(selectField);
  selectField.options = [];
  const emptySelectRes = await apiJson('/api/business', {
    method: 'PUT',
    body: JSON.stringify(emptySelect),
  });
  assert.equal(emptySelectRes.status, 400);
  assert.match(emptySelectRes.data.error || '', /at least one option/i);

  const badHours = createSampleBusinessConfig();
  badHours.operatingHours[0].open = '20:00';
  badHours.operatingHours[0].close = '09:00';
  const badHoursRes = await apiJson('/api/business', {
    method: 'PUT',
    body: JSON.stringify(badHours),
  });
  assert.equal(badHoursRes.status, 400);
  assert.match(badHoursRes.data.error || '', /earlier than closing time/i);

  const missingPrompt = createSampleBusinessConfig();
  missingPrompt.requestTypes[0].fields[0].promptHi = '';
  const missingPromptRes = await apiJson('/api/business', {
    method: 'PUT',
    body: JSON.stringify(missingPrompt),
  });
  assert.equal(missingPromptRes.status, 400);
  assert.match(missingPromptRes.data.error || '', /Hindi prompt/i);
});

test('Existing conversation remains bound to its original business even after another business becomes active', async () => {
  const sampleRes = await apiJson<{ business: BusinessConfig }>('/api/business/reset-sample', {
    method: 'POST',
  });
  assert.equal(sampleRes.status, 200);
  const clinicBiz = sampleRes.data.business;

  // Start a conversation while Arogya Care Dental is active
  const convRes = await apiJson<{ session: ConversationSession; business: BusinessConfig }>(
    '/api/desk/conversations',
    {
      method: 'POST',
      body: JSON.stringify({ language: 'en' }),
    }
  );
  assert.equal(convRes.status, 201);
  const clinicConvId = convRes.data.session.id;
  assert.equal(convRes.data.session.businessId, clinicBiz.id);

  // Create and activate a completely different second business (English-only bakery)
  const bakeryPayload: Omit<BusinessConfig, 'id' | 'updatedAt'> = {
    name: 'Namma Bakehouse',
    category: 'Bakery',
    tagline: 'Fresh sourdough and celebration cakes',
    description: 'Artisanal neighbourhood bakery in Jayanagar.',
    address: '4th Block, Jayanagar, Bengaluru',
    phone: '+91 80 2233 4455',
    supportedLanguages: ['en'],
    operatingHours: [{ day: 'Monday', open: '08:00', close: '21:00', closed: false }],
    services: [
      {
        id: 'srv_cake',
        name: 'Custom Cake Order',
        description: 'Eggless celebration cakes.',
        duration: '24 hours notice',
        price: 'Rs. 900',
        keywords: ['cake', 'bakery'],
      },
    ],
    faqs: [
      {
        id: 'faq_eggless',
        question: 'Are cakes eggless?',
        answer: 'Yes, all celebration cakes are 100% eggless.',
        keywords: ['eggless', 'cake'],
      },
    ],
    requestTypes: [
      {
        id: 'req_cake_order',
        name: 'Cake Order',
        description: 'Place a celebration cake pre-order.',
        keywords: ['cake', 'order'],
        confirmationLabel: 'Cake Order',
        fields: [
          {
            key: 'customer_name',
            label: 'Customer Name',
            type: 'text',
            required: true,
            placeholder: 'Full name',
            options: [],
            promptEn: 'What name should we put on the order?',
            promptHi: '',
            promptHinglish: '',
          },
        ],
      },
    ],
    escalationRules: {
      allowCustomerEscalation: true,
      triggerKeywords: ['human', 'owner'],
      autoEscalateUrgentKeywords: ['urgent'],
      escalateAfterHours: false,
      callbackSlaText: 'Within 20 minutes',
      escalationMessageEn: 'Bakery team notified.',
      escalationMessageHi: '',
      escalationMessageHinglish: '',
    },
  };

  const createdBakery = await apiJson<{ business: BusinessConfig }>('/api/businesses', {
    method: 'POST',
    body: JSON.stringify(bakeryPayload),
  });
  assert.equal(createdBakery.status, 201);
  assert.notEqual(createdBakery.data.business.id, clinicBiz.id);

  // Switch clinic conversation language to Hindi (supported by clinic, NOT supported by bakery)
  const langSwitch = await apiJson<{ session: ConversationSession }>(
    `/api/desk/conversations/${clinicConvId}/language`,
    {
      method: 'POST',
      body: JSON.stringify({ language: 'hi' }),
    }
  );
  assert.equal(langSwitch.status, 200);
  assert.equal(langSwitch.data.session.language, 'hi');

  // Clinic conversation still answers dental clinic FAQ and uses clinic request type
  const faqMsg = await apiJson<{ session: ConversationSession }>(
    `/api/desk/conversations/${clinicConvId}/message`,
    {
      method: 'POST',
      body: JSON.stringify({ message: 'What is the consultation fee?' }),
    }
  );
  assert.equal(faqMsg.status, 200);
  const reply = faqMsg.data.session.messages[faqMsg.data.session.messages.length - 1]?.content || '';
  assert.match(reply, /Rs\. 400/);

  // Escalate clinic conversation -> request belongs to clinicBiz, not bakery
  const escRes = await apiJson<{ session: ConversationSession; request: ServiceRequestRecord }>(
    `/api/desk/conversations/${clinicConvId}/escalate`,
    {
      method: 'POST',
      body: JSON.stringify({ reason: 'Need dentist advice' }),
    }
  );
  assert.equal(escRes.status, 200);
  assert.equal(escRes.data.request.businessId, clinicBiz.id);

  // Cleanly re-activate Arogya Care for subsequent tests
  await apiJson(`/api/businesses/${clinicBiz.id}/activate`, { method: 'POST' });
});

test('Conversation /fields edit syncs to awaiting_confirmation, request submits, owner transitions enforce state machine, and data persists across DB reconnect', async () => {
  const convRes = await apiJson<{ session: ConversationSession }>('/api/desk/conversations', {
    method: 'POST',
    body: JSON.stringify({ language: 'en' }),
  });
  assert.equal(convRes.status, 201);
  const convId = convRes.data.session.id;

  // Start appointment workflow
  const startMsg = await apiJson<{ session: ConversationSession }>(
    `/api/desk/conversations/${convId}/message`,
    {
      method: 'POST',
      body: JSON.stringify({ message: 'Book appointment', requestTypeId: 'req_appointment' }),
    }
  );
  assert.equal(startMsg.status, 200);
  assert.equal(startMsg.data.session.state, 'collecting_fields');

  // Fill all required fields via /fields -> skips filled required fields and advances pendingFieldKey to symptoms_notes
  const partialFieldsRes = await apiJson<{ session: ConversationSession }>(
    `/api/desk/conversations/${convId}/fields`,
    {
      method: 'POST',
      body: JSON.stringify({
        fields: {
          patient_name: 'Meera Iyer',
          mobile_number: '9876501234',
          service_name: 'General Dental Consultation',
          preferred_date: 'Tomorrow',
          preferred_slot: 'Morning (9:30 AM - 1:00 PM)',
        },
      }),
    }
  );
  assert.equal(partialFieldsRes.status, 200);
  assert.equal(partialFieldsRes.data.session.state, 'collecting_fields');
  assert.equal(partialFieldsRes.data.session.pendingFieldKey, 'symptoms_notes');

  // Fill remaining optional fields via /fields -> automatically advances to awaiting_confirmation
  const fieldsRes = await apiJson<{ session: ConversationSession }>(
    `/api/desk/conversations/${convId}/fields`,
    {
      method: 'POST',
      body: JSON.stringify({
        fields: {
          symptoms_notes: 'Routine checkup',
          first_visit: 'Yes',
        },
      }),
    }
  );
  assert.equal(fieldsRes.status, 200);
  assert.equal(fieldsRes.data.session.state, 'awaiting_confirmation');
  assert.equal(fieldsRes.data.session.pendingFieldKey, null);

  // Confirm and submit
  const submitRes = await apiJson<{ session: ConversationSession; request: ServiceRequestRecord }>(
    `/api/desk/conversations/${convId}/message`,
    {
      method: 'POST',
      body: JSON.stringify({ message: 'Confirm', action: 'confirm' }),
    }
  );
  assert.equal(submitRes.status, 200);
  assert.equal(submitRes.data.session.state, 'submitted');
  assert(submitRes.data.request);
  const reqId = submitRes.data.request.id;

  // Editing fields on a submitted session is rejected
  const blockedEdit = await apiJson(`/api/desk/conversations/${convId}/fields`, {
    method: 'POST',
    body: JSON.stringify({ fields: { patient_name: 'Changed' } }),
  });
  assert.equal(blockedEdit.status, 400);

  // Owner request_info requires note
  const emptyInfoRes = await apiJson(`/api/requests/${reqId}/action`, {
    method: 'POST',
    body: JSON.stringify({ action: 'request_info', note: '   ' }),
  });
  assert.equal(emptyInfoRes.status, 400);

  // Owner request_info records internal note clearly (no automatic customer message claim)
  const infoRes = await apiJson<{ request: ServiceRequestRecord }>(`/api/requests/${reqId}/action`, {
    method: 'POST',
    body: JSON.stringify({ action: 'request_info', note: 'Call to confirm exact 10 AM vs 11 AM slot.' }),
  });
  assert.equal(infoRes.status, 200);
  assert.equal(infoRes.data.request.status, 'needs_info');
  assert.match(
    infoRes.data.request.timeline[infoRes.data.request.timeline.length - 1].note,
    /Internal follow-up needed.*contact customer manually/i
  );

  // Approve request -> terminal state
  const approveRes = await apiJson<{ request: ServiceRequestRecord }>(`/api/requests/${reqId}/action`, {
    method: 'POST',
    body: JSON.stringify({ action: 'approve', note: 'Booked at 10:30 AM.' }),
  });
  assert.equal(approveRes.status, 200);
  assert.equal(approveRes.data.request.status, 'approved');
  assert.equal(approveRes.data.request.ownerNote, 'Booked at 10:30 AM.');

  // Repeated transition on finalized approved request returns 409 Conflict
  const rejectFinalized = await apiJson(`/api/requests/${reqId}/action`, {
    method: 'POST',
    body: JSON.stringify({ action: 'reject' }),
  });
  assert.equal(rejectFinalized.status, 409);

  // Mark for callback on another pending request, then disallow duplicate mark_callback
  const conv2 = await apiJson<{ session: ConversationSession }>('/api/desk/conversations', {
    method: 'POST',
    body: JSON.stringify({ language: 'en' }),
  });
  const esc2 = await apiJson<{ request: ServiceRequestRecord }>(
    `/api/desk/conversations/${conv2.data.session.id}/escalate`,
    { method: 'POST', body: JSON.stringify({ reason: 'Callback test' }) }
  );
  assert.equal(esc2.status, 200);
  const dupCallback = await apiJson(`/api/requests/${esc2.data.request.id}/action`, {
    method: 'POST',
    body: JSON.stringify({ action: 'mark_callback' }),
  });
  assert.equal(dupCallback.status, 409);

  // Verify persistence across DB close + reopen
  closeDb();
  getDb();
  const persistedList = await apiJson<{ requests: ServiceRequestRecord[] }>('/api/requests');
  assert.equal(persistedList.status, 200);
  const found = persistedList.data.requests.find((r) => r.id === reqId);
  assert(found);
  assert.equal(found.status, 'approved');
  assert.equal(found.ownerNote, 'Booked at 10:30 AM.');

  // Verify generateRequestId() never collides even when rows are deleted
  const db = getDb();
  db.prepare('DELETE FROM service_requests WHERE id = ?').run('REQ-1041');
  const nextId = generateRequestId();
  assert.equal(
    persistedList.data.requests.some((r) => r.id === nextId),
    false
  );
  // Save a custom business directly check helper sanity
  const bizCheck = saveBusinessConfig(createSampleBusinessConfig());
  assert.equal(bizCheck.id, 'biz_arogya_dental');
});

test('Non-destructive DB migration adds Hindi fee keywords and missing localized answers without overwriting custom edits', async () => {
  const db = getDb();
  const legacySample = createSampleBusinessConfig();

  // Simulate an older saved SQLite Arogya business missing answerHi/answerHinglish and Devanagari keywords on faq_fee,
  // while preserving a custom owner-edited answerHi on faq_parking and a custom FAQ.
  legacySample.faqs = [
    {
      id: 'faq_fee',
      question: 'What is the consultation fee?',
      answer: 'A general dental consultation is Rs. 400.',
      keywords: ['fee', 'fees', 'price', 'cost', 'charge', 'charges', 'kitna', 'paisa', 'kharcha', 'rupees'],
    },
    {
      id: 'faq_parking',
      question: 'Is parking available near the clinic?',
      answer: 'Yes, parking is available.',
      answerHi: 'कस्टम पार्किंग उत्तर सुरक्षित रहना चाहिए।',
      keywords: ['parking'],
    },
    {
      id: 'faq_custom_owner',
      question: 'Do you have wheelchair access?',
      answer: 'Yes, ground floor entrance.',
      keywords: ['wheelchair'],
    },
  ];

  db.prepare('UPDATE businesses SET config_json = ? WHERE id = ?').run(
    JSON.stringify(legacySample),
    'biz_arogya_dental'
  );

  // Reopen DB so migration runs
  closeDb();
  getDb();

  const bizRes = await apiJson<{ business: BusinessConfig }>('/api/business');
  assert.equal(bizRes.status, 200);
  const feeFaq = bizRes.data.business.faqs.find((f) => f.id === 'faq_fee');
  const parkingFaq = bizRes.data.business.faqs.find((f) => f.id === 'faq_parking');
  const customFaq = bizRes.data.business.faqs.find((f) => f.id === 'faq_custom_owner');

  assert(feeFaq);
  assert.match(feeFaq.answerHi || '', /400 रुपये/);
  assert.match(feeFaq.answerHinglish || '', /Rs\. 400/);
  assert.ok(feeFaq.keywords.includes('परामर्श'));
  assert.ok(feeFaq.keywords.includes('शुल्क'));
  assert.ok(feeFaq.keywords.includes('fee'));

  // Custom owner edits and custom FAQs remain completely untouched
  assert.equal(parkingFaq?.answerHi, 'कस्टम पार्किंग उत्तर सुरक्षित रहना चाहिए।');
  assert.equal(customFaq?.question, 'Do you have wheelchair access?');

  // End-to-end API query for the exact live-voice Hindi input
  const convRes = await apiJson<{ session: ConversationSession }>('/api/desk/conversations', {
    method: 'POST',
    body: JSON.stringify({ language: 'en' }),
  });
  assert.equal(convRes.status, 201);

  const msgRes = await apiJson<{ session: ConversationSession }>(
    `/api/desk/conversations/${convRes.data.session.id}/message`,
    {
      method: 'POST',
      body: JSON.stringify({ message: 'और मुझे परामर्श शुल्क कितना है?' }),
    }
  );
  assert.equal(msgRes.status, 200);
  const lastMsg = msgRes.data.session.messages[msgRes.data.session.messages.length - 1];
  assert.equal(msgRes.data.session.language, 'hi');
  assert.equal(lastMsg?.metadata?.intent, 'faq');
  assert.match(lastMsg?.content || '', /सामान्य डेंटल कंसल्टेशन शुल्क 400 रुपये है/);
});
