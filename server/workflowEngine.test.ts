import assert from 'node:assert/strict';
import test from 'node:test';
import { createSampleBusinessConfig } from './db.ts';
import type { ConversationSession, SupportedLanguage } from './types.ts';
import {
  createInitialGreeting,
  createLanguageSwitchMessage,
  escalateConversationSession,
  extractPhone,
  normalizePatientName,
  processCustomerMessage,
} from './workflowEngine.ts';

function makeSession(language: SupportedLanguage): ConversationSession {
  const now = new Date().toISOString();
  return {
    id: `conv_test_${language}`,
    businessId: 'biz_arogya_dental',
    language,
    state: 'idle',
    activeRequestTypeId: null,
    collectedData: {},
    pendingFieldKey: null,
    askedOptionalKeys: [],
    messages: [],
    linkedRequestId: null,
    createdAt: now,
    updatedAt: now,
  };
}

function makeSessionAtField(
  language: SupportedLanguage,
  pendingFieldKey: string,
  collectedData: Record<string, string> = {},
  askedOptionalKeys: string[] = []
): ConversationSession {
  return {
    ...makeSession(language),
    state: 'collecting_fields',
    activeRequestTypeId: 'req_appointment',
    collectedData,
    pendingFieldKey,
    askedOptionalKeys,
  };
}

let reqCounter = 2000;
function nextReqId(): string {
  reqCounter += 1;
  return `REQ-${reqCounter}`;
}

test('1. Hindi initial greeting uses feminine assistant self-references', () => {
  const business = createSampleBusinessConfig();
  const greeting = createInitialGreeting(business, 'hi');

  assert.match(greeting, /जवाब दे सकती हूँ/);
  assert.match(greeting, /मदद कर सकती हूँ/);
  assert.doesNotMatch(greeting, /सकता हूँ/);
});

test('2. Hindi language-switch response uses feminine assistant self-references', () => {
  const business = createSampleBusinessConfig();
  const msg = createLanguageSwitchMessage(business, 'hi', makeSession('en'));

  assert.match(msg, /मदद कर सकती हूँ/);
  assert.doesNotMatch(msg, /सकता हूँ/);
});

test('3. Hindi FAQ follow-up uses feminine assistant self-references', () => {
  const business = createSampleBusinessConfig();
  business.faqs = business.faqs.map((faq) =>
    faq.id === 'faq_fee' ? { ...faq, keywords: [...faq.keywords, 'फीस', 'शुल्क'] } : faq
  );

  const res = processCustomerMessage(
    makeSession('hi'),
    business,
    'आपकी कंसल्टेशन फीस क्या है?',
    nextReqId
  );

  const lastMsg = res.session.messages[res.session.messages.length - 1];
  assert.equal(lastMsg?.metadata?.intent, 'faq');
  assert.equal(lastMsg?.language, 'hi');
  assert.match(lastMsg?.content || '', /दर्ज कर सकती हूँ/);
  assert.doesNotMatch(lastMsg?.content || '', /सकता हूँ/);
});

test('4. Hindi request-initiation response uses feminine assistant self-references', () => {
  const business = createSampleBusinessConfig();
  const res = processCustomerMessage(
    makeSession('hi'),
    business,
    'मुझे अपॉइंटमेंट बुक करना है',
    nextReqId
  );

  assert.equal(res.session.state, 'collecting_fields');
  const reply = res.session.messages[res.session.messages.length - 1]?.content || '';
  assert.match(reply, /मदद करूँगी/);
  assert.doesNotMatch(reply, /करूँगा/);
});

test('5. Hindi fallback response uses feminine assistant self-references and keeps customer-directed forms', () => {
  const business = createSampleBusinessConfig();
  const res = processCustomerMessage(
    makeSession('hi'),
    business,
    'मेरे पास एक अलग विषय है',
    nextReqId
  );

  const reply = res.session.messages[res.session.messages.length - 1]?.content || '';
  assert.match(reply, /मदद कर सकती हूँ/);
  assert.doesNotMatch(reply, /सकता हूँ/);
  assert.match(reply, /चाहते हैं/);
});

test('6. Hinglish language-switch response uses feminine assistant self-references', () => {
  const business = createSampleBusinessConfig();
  const msg = createLanguageSwitchMessage(business, 'hinglish', makeSession('en'));

  assert.match(msg, /help kar sakti hoon/);
  assert.doesNotMatch(msg, /sakta hoon/);
});

test('7. Hinglish FAQ follow-up uses feminine assistant self-references', () => {
  const business = createSampleBusinessConfig();
  const res = processCustomerMessage(
    makeSession('hinglish'),
    business,
    'Consultation fee kitna hai?',
    nextReqId
  );

  const reply = res.session.messages[res.session.messages.length - 1]?.content || '';
  assert.match(reply, /book kar sakti hoon/);
  assert.doesNotMatch(reply, /sakta hoon/);
});

test('8. Hinglish request-initiation response uses feminine assistant self-references', () => {
  const business = createSampleBusinessConfig();
  const res = processCustomerMessage(
    makeSession('hinglish'),
    business,
    'Mujhe appointment book karni hai',
    nextReqId
  );

  assert.equal(res.session.state, 'collecting_fields');
  const reply = res.session.messages[res.session.messages.length - 1]?.content || '';
  assert.match(reply, /start kar rahi hoon/);
  assert.doesNotMatch(reply, /kar raha hoon/);
});

test('Customer-directed Hindi/Hinglish prompts remain untouched', () => {
  const business = createSampleBusinessConfig();
  let session = makeSession('hi');

  session = processCustomerMessage(session, business, 'मुझे अपॉइंटमेंट बुक करना है', nextReqId).session;
  session = processCustomerMessage(session, business, 'रोहन शर्मा', nextReqId).session;
  session = processCustomerMessage(session, business, '9876543210', nextReqId).session;

  const servicePrompt = session.messages[session.messages.length - 1]?.content || '';
  assert.match(servicePrompt, /बुक करना चाहते हैं/);
});

test('English initial greeting uses natural grammar across configured request types', () => {
  const business = createSampleBusinessConfig();
  const greeting = createInitialGreeting(business, 'en');

  assert.doesNotMatch(greeting, /\ba appointment\b/i);
  assert.match(greeting, /submit a request such as Appointment Booking/i);

  const customBusiness = {
    ...business,
    requestTypes: [
      { ...business.requestTypes[0], name: 'Order Inquiry' },
    ],
  };
  const customGreeting = createInitialGreeting(customBusiness, 'en');
  assert.doesNotMatch(customGreeting, /\ba order\b/i);
  assert.match(customGreeting, /submit a request such as Order Inquiry/i);
});

test('First Visit select field handles "No", "Nahi", "Nahi hai", and "नहीं" without cancelling', () => {
  const business = createSampleBusinessConfig();
  const baseCollected = {
    patient_name: 'Parth Khairnar',
    mobile_number: '9876543210',
    service_name: 'Teeth Cleaning & Polishing',
    preferred_date: 'Tomorrow',
    preferred_slot: 'Morning (9:30 AM - 1:00 PM)',
  };

  for (const answer of ['No', 'Nahi', 'Nahi hai', 'नहीं']) {
    const startSession = makeSessionAtField('en', 'first_visit', baseCollected, ['symptoms_notes', 'first_visit']);
    const res = processCustomerMessage(startSession, business, answer, nextReqId);

    assert.equal(res.session.state, 'awaiting_confirmation', `Answer "${answer}" should reach confirmation`);
    assert.equal(res.session.collectedData.first_visit, 'No', `Answer "${answer}" should store "No"`);
  }
});

test('Optional Symptoms or Notes field skips cleanly for negative answers without cancelling or triggering walk-in FAQ', () => {
  const business = createSampleBusinessConfig();
  const baseCollected = {
    patient_name: 'Parth Khairnar',
    mobile_number: '9876543210',
    service_name: 'Teeth Cleaning & Polishing',
    preferred_date: 'Tomorrow',
    preferred_slot: 'Morning (9:30 AM - 1:00 PM)',
  };

  const skipPhrases = [
    'No',
    'None',
    'No symptoms',
    'Nahi',
    'Koi nahi',
    'नहीं',
    'नहीं बस teeth cleaning का appointment करना है',
    'नहीं बस teeth cleaning का ही appointment करना है',
  ];

  for (const phrase of skipPhrases) {
    const startSession = makeSessionAtField('hinglish', 'symptoms_notes', baseCollected, ['symptoms_notes']);
    const res = processCustomerMessage(startSession, business, phrase, nextReqId);

    assert.equal(res.session.state, 'collecting_fields', `Phrase "${phrase}" should keep collecting`);
    assert.equal(res.session.pendingFieldKey, 'first_visit', `Phrase "${phrase}" should advance to first_visit`);
    assert.equal(res.session.collectedData.symptoms_notes, undefined);
    assert.equal(res.session.collectedData.service_name, 'Teeth Cleaning & Polishing');

    const lastMsg = res.session.messages[res.session.messages.length - 1];
    assert.notEqual(lastMsg?.metadata?.intent, 'faq');
    assert.doesNotMatch(lastMsg?.content || '', /walk-in/i);
  }
});

test('Genuine clinic timings question answers FAQ mid-collection and preserves pending field and collected data', () => {
  const business = createSampleBusinessConfig();
  const collected = {
    patient_name: 'Parth Khairnar',
    mobile_number: '9876543210',
    service_name: 'Teeth Cleaning & Polishing',
    preferred_date: 'Tomorrow',
    preferred_slot: 'Morning (9:30 AM - 1:00 PM)',
  };
  const session = makeSessionAtField('hinglish', 'symptoms_notes', collected, ['symptoms_notes']);

  const res = processCustomerMessage(session, business, 'Clinic ke timings kya hain?', nextReqId);
  const lastMsg = res.session.messages[res.session.messages.length - 1];

  assert.equal(res.session.state, 'collecting_fields');
  assert.equal(res.session.pendingFieldKey, 'symptoms_notes');
  assert.deepEqual(res.session.collectedData, collected);
  assert.equal(lastMsg?.metadata?.intent, 'operating_hours');
  assert.match(lastMsg?.content || '', /09:30/);
  assert.match(lastMsg?.content || '', /specific problem ya note/i);
});

test('Explicit cancellation phrases still cancel active draft, and "No" cancels in confirmation state', () => {
  const business = createSampleBusinessConfig();
  const collected = {
    patient_name: 'Parth Khairnar',
    mobile_number: '9876543210',
  };

  for (const phrase of ['Cancel request', 'Cancel booking', 'Stop', 'Abort', 'Never mind']) {
    const session = makeSessionAtField('en', 'service_name', collected);
    const res = processCustomerMessage(session, business, phrase, nextReqId);

    assert.equal(res.session.state, 'idle', `"${phrase}" should cancel active collection`);
    assert.deepEqual(res.session.collectedData, {});
    assert.equal(res.session.activeRequestTypeId, null);
  }

  const confirmSession: ConversationSession = {
    ...makeSession('en'),
    state: 'awaiting_confirmation',
    activeRequestTypeId: 'req_appointment',
    collectedData: {
      patient_name: 'Parth Khairnar',
      mobile_number: '9876543210',
      service_name: 'Teeth Cleaning & Polishing',
      preferred_date: 'Tomorrow',
      preferred_slot: 'Morning (9:30 AM - 1:00 PM)',
    },
  };
  const confirmCancel = processCustomerMessage(confirmSession, business, 'No', nextReqId);
  assert.equal(confirmCancel.session.state, 'idle');
  assert.deepEqual(confirmCancel.session.collectedData, {});
});

test('Strict Indian mobile number validation accepts valid formats and rejects invalid numbers without truncation', () => {
  assert.equal(extractPhone('9876543210'), '9876543210');
  assert.equal(extractPhone('+91 9876543210'), '9876543210');
  assert.equal(extractPhone('919876543210'), '9876543210');
  assert.equal(extractPhone('Call me at +91 98765 43210 tomorrow'), '9876543210');

  // Rejected cases
  assert.equal(extractPhone('98765432001'), null);
  assert.equal(extractPhone('9198765432101'), null);
  assert.equal(extractPhone('5876543210'), null);
  assert.equal(extractPhone('+91 5876543210'), null);
  assert.equal(extractPhone('915876543210'), null);
  assert.equal(extractPhone('09876543210'), null);
  assert.equal(extractPhone('Age 25 pin 560038 code 1234'), null);

  const business = createSampleBusinessConfig();
  // Initial utterance with invalid 11-digit number leaves mobile_number uncollected
  const initRes = processCustomerMessage(
    makeSession('en'),
    business,
    'Book teeth cleaning for tomorrow morning, my number is 98765432001',
    nextReqId
  );
  assert.equal(initRes.session.collectedData.mobile_number, undefined);

  // Pending phone field rejects 11-digit number and shows validation prompt
  const phoneSession = makeSessionAtField('en', 'mobile_number', { patient_name: 'Parth Khairnar' });
  const badPhoneRes = processCustomerMessage(phoneSession, business, '98765432001', nextReqId);
  assert.equal(badPhoneRes.session.collectedData.mobile_number, undefined);
  assert.equal(badPhoneRes.session.pendingFieldKey, 'mobile_number');
  const reply = badPhoneRes.session.messages[badPhoneRes.session.messages.length - 1]?.content || '';
  assert.match(reply, /valid 10-digit mobile number/i);
});

test('Patient-name introductions are normalized without altering actual names or non-name text fields', () => {
  assert.equal(normalizePatientName('My name is Parth Khairnar.'), 'Parth Khairnar');
  assert.equal(normalizePatientName('I am Parth Khairnar'), 'Parth Khairnar');
  assert.equal(normalizePatientName("I'm Parth Khairnar"), 'Parth Khairnar');
  assert.equal(normalizePatientName('This is Parth Khairnar'), 'Parth Khairnar');
  assert.equal(normalizePatientName('Mera naam Parth Khairnar hai.'), 'Parth Khairnar');
  assert.equal(normalizePatientName('मेरा नाम रोहन शर्मा है।'), 'रोहन शर्मा');
  assert.equal(normalizePatientName('मैं पार्थ खैरनार हूँ'), 'पार्थ खैरनार');
  assert.equal(normalizePatientName('ਮੇਰਾ ਨਾਮ Parth Khairnar ਹੈ'), 'Parth Khairnar');
  assert.equal(normalizePatientName('ਮੈਂ Parth Khairnar'), 'Parth Khairnar');
  assert.equal(normalizePatientName('So main Parth Khairnar'), 'Parth Khairnar');
  assert.equal(normalizePatientName('ਸੋ ਮੈਂ Parth Khairnar.'), 'Parth Khairnar');
  assert.equal(normalizePatientName('Parth Khairnar'), 'Parth Khairnar');

  const business = createSampleBusinessConfig();
  const nameSession = makeSessionAtField('en', 'patient_name');
  const nameRes = processCustomerMessage(nameSession, business, 'ਸੋ ਮੈਂ Parth Khairnar.', nextReqId);
  assert.equal(nameRes.session.collectedData.patient_name, 'Parth Khairnar');

  // Must NOT strip prefixes from arbitrary text fields like symptoms_notes
  const notesSession = makeSessionAtField('en', 'symptoms_notes', {
    patient_name: 'Parth Khairnar',
    mobile_number: '9876543210',
    service_name: 'Teeth Cleaning & Polishing',
    preferred_date: 'Tomorrow',
    preferred_slot: 'Morning (9:30 AM - 1:00 PM)',
  });
  const notesRes = processCustomerMessage(notesSession, business, 'I am having mild sensitivity', nextReqId);
  assert.equal(notesRes.session.collectedData.symptoms_notes, 'I am having mild sensitivity');
});

test('Post-submitted and post-escalated FAQ or thank-you turns preserve terminal session state', () => {
  const business = createSampleBusinessConfig();

  const submittedSession: ConversationSession = {
    ...makeSession('en'),
    state: 'submitted',
    activeRequestTypeId: 'req_appointment',
    linkedRequestId: 'REQ-1099',
  };
  const faqAfterSubmit = processCustomerMessage(submittedSession, business, 'Is parking available?', nextReqId);
  assert.equal(faqAfterSubmit.session.state, 'submitted');
  assert.equal(faqAfterSubmit.session.linkedRequestId, 'REQ-1099');

  const thanksAfterSubmit = processCustomerMessage(submittedSession, business, 'Thank you very much!', nextReqId);
  assert.equal(thanksAfterSubmit.session.state, 'submitted');
  assert.equal(thanksAfterSubmit.session.linkedRequestId, 'REQ-1099');

  const escalatedSession: ConversationSession = {
    ...makeSession('en'),
    state: 'escalated',
    linkedRequestId: 'REQ-1098',
  };
  const faqAfterEscalate = processCustomerMessage(escalatedSession, business, 'What are your hours?', nextReqId);
  assert.equal(faqAfterEscalate.session.state, 'escalated');
  assert.equal(faqAfterEscalate.session.linkedRequestId, 'REQ-1098');
});

test('Escalating a submitted session allocates a new escalation request ID without overwriting the submitted request', () => {
  const business = createSampleBusinessConfig();
  const submittedSession: ConversationSession = {
    ...makeSession('en'),
    state: 'submitted',
    activeRequestTypeId: 'req_appointment',
    linkedRequestId: 'REQ-1042',
    collectedData: {
      patient_name: 'Asha Menon',
      mobile_number: '9845011223',
    },
  };

  const esc = escalateConversationSession(
    submittedSession,
    business,
    'Customer needs urgent follow-up',
    nextReqId,
    'Please call me at 9845011223'
  );
  assert.equal(esc.session.state, 'escalated');
  assert.notEqual(esc.createdOrUpdatedRequest?.id, 'REQ-1042');
  assert.equal(esc.createdOrUpdatedRequest?.status, 'escalated');
  assert.equal(esc.createdOrUpdatedRequest?.customerName, 'Asha Menon');
  assert.equal(esc.createdOrUpdatedRequest?.customerPhone, '9845011223');
});

test('Time field prefill and ASCII keyword word boundaries prevent false matches', () => {
  const business = createSampleBusinessConfig();
  business.requestTypes = [
    {
      id: 'req_custom',
      name: 'Custom Order',
      description: 'Order inquiry',
      keywords: ['order'],
      confirmationLabel: 'Order Summary',
      fields: [
        {
          key: 'customer_name',
          label: 'Full Name',
          type: 'text',
          required: true,
          placeholder: '',
          options: [],
          promptEn: 'Full name?',
          promptHi: 'नाम?',
          promptHinglish: 'Naam?',
        },
        {
          key: 'pickup_time',
          label: 'Pickup Time',
          type: 'time',
          required: true,
          placeholder: '',
          options: [],
          promptEn: 'Pickup time?',
          promptHi: 'समय?',
          promptHinglish: 'Time?',
        },
      ],
    },
  ];

  // "border" must NOT trigger keyword "order"
  const nonMatch = processCustomerMessage(makeSession('en'), business, 'Near the border road', nextReqId);
  assert.equal(nonMatch.session.state, 'idle');

  // "order" with time pre-fills pickup_time
  const orderMatch = processCustomerMessage(
    makeSession('en'),
    business,
    'I want to place an order for 5:30 pm',
    nextReqId
  );
  assert.equal(orderMatch.session.state, 'collecting_fields');
  assert.equal(orderMatch.session.collectedData.pickup_time, '5:30 PM');
});
