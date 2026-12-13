import assert from 'node:assert/strict';
import test from 'node:test';
import { createSampleBusinessConfig } from './db.ts';
import {
  SemanticInterpreterError,
  validateSemanticInterpretation,
  type SemanticInterpretation,
} from './semanticInterpreter.ts';
import type { BusinessConfig, ConversationSession, ServiceRequestRecord, SupportedLanguage } from './types.ts';
import {
  applySemanticInterpretation,
  buildConfirmationText,
  createInitialGreeting,
  createLanguageSwitchMessage,
  escalateConversationSession,
  extractPhone,
  formatPhoneDigitsForReadback,
  getIndiaCalendarDate,
  hasHouseOrLandmarkDetail,
  mergeAddressWithDetail,
  normalizeDateAnswer,
  normalizePatientName,
  processCustomerMessage,
  processCustomerMessageWithInterpreter,
  resolveRelativeDateToIso,
  syncFieldStates,
  validateAndNormalizeDateValue,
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

test('1. Affirmative reply after service_detail offer starts Appointment Booking with prepopulated service without auto-submitting', () => {
  const business = createSampleBusinessConfig();

  // English reproduction flow
  let session = makeSession('en');
  session = processCustomerMessage(
    session,
    business,
    'Hi, I wanted to get a general consultation with the dentist.',
    nextReqId
  ).session;

  const detailMsg = session.messages[session.messages.length - 1];
  assert.equal(detailMsg?.metadata?.intent, 'service_detail');
  assert.equal(detailMsg?.metadata?.serviceName, 'General Dental Consultation');
  assert.match(detailMsg?.content || '', /Would you like to submit a request for this service\?/i);

  const afterYes = processCustomerMessage(session, business, 'Yes', nextReqId);
  assert.equal(afterYes.createdOrUpdatedRequest, null);
  assert.equal(afterYes.session.state, 'collecting_fields');
  assert.equal(afterYes.session.activeRequestTypeId, 'req_appointment');
  assert.equal(afterYes.session.collectedData.service_name, 'General Dental Consultation');
  assert.equal(afterYes.session.pendingFieldKey, 'patient_name');

  // Hinglish ("Haan") and Hindi ("हाँ") affirmative replies also start the offered booking
  const afterHaan = processCustomerMessage(session, business, 'Haan', nextReqId);
  assert.equal(afterHaan.session.state, 'collecting_fields');
  assert.equal(afterHaan.session.language, 'hinglish');
  assert.equal(afterHaan.session.collectedData.service_name, 'General Dental Consultation');
  assert.equal(afterHaan.session.pendingFieldKey, 'patient_name');

  const afterHi = processCustomerMessage(session, business, 'हाँ', nextReqId);
  assert.equal(afterHi.session.state, 'collecting_fields');
  assert.equal(afterHi.session.language, 'hi');
  assert.equal(afterHi.session.collectedData.service_name, 'General Dental Consultation');
  assert.equal(afterHi.session.pendingFieldKey, 'patient_name');

  // Negative check: unrelated "Yes" after a greeting or FAQ must NOT start a booking
  const greetingSession: ConversationSession = {
    ...makeSession('en'),
    messages: [
      {
        id: 'msg_greet',
        role: 'assistant',
        content: createInitialGreeting(business, 'en'),
        language: 'en',
        timestamp: new Date().toISOString(),
        metadata: { intent: 'greeting' },
      },
    ],
  };
  const unrelatedYes = processCustomerMessage(greetingSession, business, 'Yes', nextReqId);
  assert.equal(unrelatedYes.session.state, 'idle');
  assert.equal(unrelatedYes.session.activeRequestTypeId, null);

  const faqSession = processCustomerMessage(makeSession('en'), business, 'What is the consultation fee?', nextReqId).session;
  const yesAfterFaq = processCustomerMessage(faqSession, business, 'Yes', nextReqId);
  assert.equal(yesAfterFaq.session.state, 'idle');
  assert.equal(yesAfterFaq.session.activeRequestTypeId, null);
});

test('2. Post-submission status questions clarify submitted/pending clinic review without claiming appointment is booked', () => {
  const business = createSampleBusinessConfig();
  const confirmSession: ConversationSession = {
    ...makeSession('hinglish'),
    state: 'awaiting_confirmation',
    activeRequestTypeId: 'req_appointment',
    collectedData: {
      patient_name: 'Rohan Sharma',
      mobile_number: '9876543210',
      service_name: 'General Dental Consultation',
      preferred_date: 'Tomorrow',
      preferred_slot: 'Evening (4:30 PM - 8:00 PM)',
    },
  };

  const submitRes = processCustomerMessage(confirmSession, business, 'Haan', nextReqId);
  assert.equal(submitRes.session.state, 'submitted');
  assert.ok(submitRes.createdOrUpdatedRequest);
  const linkedReq: ServiceRequestRecord = submitRes.createdOrUpdatedRequest;
  const reqId = linkedReq.id;

  // Hinglish reproduction: "Mera appointment book ho gaya?"
  const hinglishStatus = processCustomerMessage(
    submitRes.session,
    business,
    'Mera appointment book ho gaya?',
    nextReqId,
    { existingLinkedRequest: linkedReq }
  );
  const hMsg = hinglishStatus.session.messages[hinglishStatus.session.messages.length - 1];
  assert.equal(hinglishStatus.session.state, 'submitted');
  assert.equal(hinglishStatus.session.linkedRequestId, reqId);
  assert.equal(hMsg?.language, 'hinglish');
  assert.equal(hMsg?.metadata?.intent, 'request_status');
  assert.match(hMsg?.content || '', new RegExp(reqId));
  assert.match(hMsg?.content || '', /submit ho chuka hai/i);
  assert.match(hMsg?.content || '', /confirm ya book nahi hua/i);
  assert.doesNotMatch(hMsg?.content || '', /walk-in/i);

  // English status check
  const enStatus = processCustomerMessage(
    submitRes.session,
    business,
    'Is my appointment booked yet?',
    nextReqId,
    { existingLinkedRequest: linkedReq }
  );
  const eMsg = enStatus.session.messages[enStatus.session.messages.length - 1];
  assert.equal(enStatus.session.state, 'submitted');
  assert.equal(enStatus.session.linkedRequestId, reqId);
  assert.equal(eMsg?.language, 'en');
  assert.match(eMsg?.content || '', new RegExp(reqId));
  assert.match(eMsg?.content || '', /submitted/i);
  assert.match(eMsg?.content || '', /not confirmed or booked yet/i);

  // Hindi status check
  const hiStatus = processCustomerMessage(
    submitRes.session,
    business,
    'क्या मेरा अपॉइंटमेंट बुक हो गया?',
    nextReqId,
    { existingLinkedRequest: linkedReq }
  );
  const hiMsg = hiStatus.session.messages[hiStatus.session.messages.length - 1];
  assert.equal(hiStatus.session.state, 'submitted');
  assert.equal(hiStatus.session.linkedRequestId, reqId);
  assert.equal(hiMsg?.language, 'hi');
  assert.match(hiMsg?.content || '', new RegExp(reqId));
  assert.match(hiMsg?.content || '', /सबमिट हो चुका है/);
  assert.match(hiMsg?.content || '', /कन्फर्म या बुक नहीं हुआ/);

  // Normal clinic policy / walk-in question must still answer the walk-in FAQ
  const walkinRes = processCustomerMessage(
    enStatus.session,
    business,
    'Do you accept walk-in patients or only appointments?',
    nextReqId,
    { existingLinkedRequest: linkedReq }
  );
  const wMsg = walkinRes.session.messages[walkinRes.session.messages.length - 1];
  assert.equal(walkinRes.session.state, 'submitted');
  assert.equal(wMsg?.metadata?.intent, 'faq');
  assert.match(wMsg?.content || '', /walk-ins are accommodated/i);
});

test('3. preferred_slot is never silently prefilled by name, phone, service, or date-only inputs, while valid slot words still prefill', () => {
  const business = createSampleBusinessConfig();
  let session = makeSession('en');

  session = processCustomerMessage(session, business, 'Book an appointment', nextReqId).session;
  assert.equal(session.pendingFieldKey, 'patient_name');
  assert.equal(session.collectedData.preferred_slot, undefined);

  session = processCustomerMessage(session, business, 'I am Rohan Sharma', nextReqId).session;
  assert.equal(session.collectedData.patient_name, 'Rohan Sharma');
  assert.equal(session.collectedData.preferred_slot, undefined);
  assert.equal(session.pendingFieldKey, 'mobile_number');

  session = processCustomerMessage(session, business, '9876543210', nextReqId).session;
  assert.equal(session.collectedData.mobile_number, '9876543210');
  assert.equal(session.collectedData.preferred_slot, undefined);
  assert.equal(session.pendingFieldKey, 'service_name');

  session = processCustomerMessage(session, business, 'Teeth Cleaning & Polishing', nextReqId).session;
  assert.equal(session.collectedData.service_name, 'Teeth Cleaning & Polishing');
  assert.equal(session.collectedData.preferred_slot, undefined);
  assert.equal(session.pendingFieldKey, 'preferred_date');

  // Entering weekday or relative date must NOT prefill preferred_slot; it must explicitly prompt preferred_slot
  const wednesdayRes = processCustomerMessage(session, business, 'Wednesday', nextReqId);
  assert.equal(wednesdayRes.session.collectedData.preferred_date, 'Wednesday');
  assert.equal(wednesdayRes.session.collectedData.preferred_slot, undefined);
  assert.equal(wednesdayRes.session.pendingFieldKey, 'preferred_slot');
  assert.match(
    wednesdayRes.session.messages[wednesdayRes.session.messages.length - 1]?.content || '',
    /time window/i
  );

  const kalRes = processCustomerMessage(session, business, 'kal', nextReqId);
  assert.equal(kalRes.session.collectedData.preferred_date, 'Tomorrow');
  assert.equal(kalRes.session.collectedData.preferred_slot, undefined);
  assert.equal(kalRes.session.pendingFieldKey, 'preferred_slot');

  // Explicit slot words ("morning", "subah", "evening", "shaam") still match properly
  for (const [input, expected] of [
    ['morning', 'Morning (9:30 AM - 1:00 PM)'],
    ['subah', 'Morning (9:30 AM - 1:00 PM)'],
    ['evening', 'Evening (4:30 PM - 8:00 PM)'],
    ['shaam', 'Evening (4:30 PM - 8:00 PM)'],
  ] as const) {
    const slotRes = processCustomerMessage(
      makeSession('en'),
      business,
      `Book teeth cleaning for ${input}`,
      nextReqId
    );
    assert.equal(slotRes.session.collectedData.preferred_slot, expected, `Input "${input}" should match "${expected}"`);
  }
});

test('4. Seeded FAQs return Hindi/Hinglish answers when available and legacy English-only FAQs do not append mismatched follow-ups', () => {
  const business = createSampleBusinessConfig();

  // Seeded Arogya Care FAQs have localized answers
  const hiParking = processCustomerMessage(makeSession('hi'), business, 'क्या पार्किंग उपलब्ध है?', nextReqId);
  const hiFaqBusiness = {
    ...business,
    faqs: business.faqs.map((f) =>
      f.id === 'faq_parking' ? { ...f, keywords: [...f.keywords, 'पार्किंग'] } : f
    ),
  };
  const hiRes = processCustomerMessage(makeSession('hi'), hiFaqBusiness, 'क्या पार्किंग उपलब्ध है?', nextReqId);
  const hiReply = hiRes.session.messages[hiRes.session.messages.length - 1]?.content || '';
  assert.equal(hiParking.session.state, 'idle');
  assert.match(hiReply, /दोपहिया वाहन पार्किंग/);
  assert.doesNotMatch(hiReply, /two-wheeler parking is available/i);

  const hinglishRes = processCustomerMessage(makeSession('hinglish'), business, 'Parking kahan hai?', nextReqId);
  const hinglishReply = hinglishRes.session.messages[hinglishRes.session.messages.length - 1]?.content || '';
  assert.match(hinglishReply, /two-wheeler parking available hai/i);
  assert.doesNotMatch(hinglishReply, /Yes, two-wheeler parking is available right outside/i);

  // Backward compatibility: custom/legacy FAQ without answerHi or answerHinglish falls back cleanly to English without appending Hindi/Hinglish sentence
  const legacyBusiness = {
    ...business,
    faqs: [
      {
        id: 'faq_legacy',
        question: 'Do you accept credit cards?',
        answer: 'Yes, all major credit and debit cards are accepted at the reception.',
        keywords: ['credit', 'cards', 'payment'],
      },
    ],
  };

  const legacyHi = processCustomerMessage(
    makeSession('hi'),
    {
      ...legacyBusiness,
      faqs: [{ ...legacyBusiness.faqs[0], keywords: ['credit', 'कार्ड'] }],
    },
    'क्या आप क्रेडिट कार्ड स्वीकार करते हैं?',
    nextReqId
  );
  assert.equal(
    legacyHi.session.messages[legacyHi.session.messages.length - 1]?.content,
    'Yes, all major credit and debit cards are accepted at the reception.'
  );

  const legacyHinglish = processCustomerMessage(makeSession('hinglish'), legacyBusiness, 'Credit cards chalta hai kya?', nextReqId);
  assert.equal(
    legacyHinglish.session.messages[legacyHinglish.session.messages.length - 1]?.content,
    'Yes, all major credit and debit cards are accepted at the reception.'
  );
});

test('5. Direct pending date field normalizes relative dates (kal/कल/tomorrow -> Tomorrow, aaj/आज/today -> Today) while preserving specific dates and weekdays', () => {
  const business = createSampleBusinessConfig();
  const baseCollected = {
    patient_name: 'Rohan Sharma',
    mobile_number: '9876543210',
    service_name: 'Teeth Cleaning & Polishing',
  };

  assert.equal(normalizeDateAnswer('kal'), 'Tomorrow');
  assert.equal(normalizeDateAnswer('कल'), 'Tomorrow');
  assert.equal(normalizeDateAnswer('tomorrow'), 'Tomorrow');
  assert.equal(normalizeDateAnswer('aaj'), 'Today');
  assert.equal(normalizeDateAnswer('आज'), 'Today');
  assert.equal(normalizeDateAnswer('today'), 'Today');
  assert.equal(normalizeDateAnswer('15 Dec'), '15 Dec');
  assert.equal(normalizeDateAnswer('30/11/2026'), '30/11/2026');
  assert.equal(normalizeDateAnswer('Wednesday'), 'Wednesday');

  const fixedNovNow = new Date('2026-11-25T06:00:00.000Z');
  for (const [input, expected] of [
    ['kal', 'Tomorrow'],
    ['कल', 'Tomorrow'],
    ['tomorrow', 'Tomorrow'],
    ['aaj', 'Today'],
    ['आज', 'Today'],
    ['today', 'Today'],
    ['15 Dec', '15 Dec'],
    ['30/11/2026', '30/11/2026'],
    ['Wednesday', 'Wednesday'],
  ] as const) {
    const dateSession = makeSessionAtField('en', 'preferred_date', baseCollected);
    const res = processCustomerMessage(dateSession, business, input, nextReqId, { now: fixedNovNow });
    assert.equal(res.session.collectedData.preferred_date, expected, `Pending date "${input}" should store "${expected}"`);
    assert.equal(res.session.pendingFieldKey, 'preferred_slot');
  }
});

test('Live-voice 1: Combined patient name and phone utterances extract clean name and phone without re-asking phone', () => {
  const business = createSampleBusinessConfig();

  assert.equal(
    normalizePatientName('My name is Ravi Verma and my mobile number is 9587643210.'),
    'Ravi Verma'
  );
  assert.equal(
    normalizePatientName('Ravi Verma, my phone number is 9587643210'),
    'Ravi Verma'
  );
  assert.equal(
    normalizePatientName('Mera naam Ravi Verma hai aur mera mobile number 9587643210 hai'),
    'Ravi Verma'
  );
  assert.equal(
    normalizePatientName('मेरा नाम रवि वर्मा है और मेरा मोबाइल नंबर 9587643210 है।'),
    'रवि वर्मा'
  );
  // Legitimate names without contact clauses stay completely intact
  assert.equal(normalizePatientName('Dr. R. K. Nair'), 'Dr. R. K. Nair');
  assert.equal(normalizePatientName('Ananya Deshmukh'), 'Ananya Deshmukh');

  // Full workflow test: English combined name + phone
  const enStart = makeSessionAtField('en', 'patient_name');
  const enRes = processCustomerMessage(
    enStart,
    business,
    'My name is Ravi Verma and my mobile number is 9587643210.',
    nextReqId
  );
  assert.equal(enRes.session.collectedData.patient_name, 'Ravi Verma');
  assert.equal(enRes.session.collectedData.mobile_number, '9587643210');
  assert.equal(enRes.session.pendingFieldKey, 'service_name');

  // Full workflow test: Hinglish combined name + phone
  const hiStart = makeSessionAtField('hinglish', 'patient_name');
  const hiRes = processCustomerMessage(
    hiStart,
    business,
    'Mera naam Ravi Verma hai aur mera number 9587643210 hai',
    nextReqId
  );
  assert.equal(hiRes.session.collectedData.patient_name, 'Ravi Verma');
  assert.equal(hiRes.session.collectedData.mobile_number, '9587643210');
  assert.equal(hiRes.session.pendingFieldKey, 'service_name');
});

test('Live-voice 2: Natural relative date utterances normalize to Tomorrow/Today while preserving independent time slot and avoiding negated dates', () => {
  const business = createSampleBusinessConfig();

  assert.equal(normalizeDateAnswer('For tomorrow evening, please.'), 'Tomorrow');
  assert.equal(normalizeDateAnswer('for tomorrow'), 'Tomorrow');
  assert.equal(normalizeDateAnswer('tomorrow please'), 'Tomorrow');
  assert.equal(normalizeDateAnswer('kal shaam'), 'Tomorrow');
  assert.equal(normalizeDateAnswer('आज सुबह'), 'Today');
  assert.equal(normalizeDateAnswer('not tomorrow'), 'not tomorrow');
  assert.equal(normalizeDateAnswer('kal nahi'), 'kal nahi');
  assert.equal(normalizeDateAnswer('day after tomorrow'), 'day after tomorrow');
  assert.equal(normalizeDateAnswer('15 Dec'), '15 Dec');
  assert.equal(normalizeDateAnswer('Wednesday'), 'Wednesday');

  // Exact observed live-voice utterance when preferred_date is pending
  const dateSession = makeSessionAtField('en', 'preferred_date', {
    patient_name: 'Ravi Verma',
    mobile_number: '9587643210',
    service_name: 'Root Canal Assessment',
  });
  const res = processCustomerMessage(dateSession, business, 'For tomorrow evening, please.', nextReqId);
  assert.equal(res.session.collectedData.preferred_date, 'Tomorrow');
  assert.equal(res.session.collectedData.preferred_slot, 'Evening (4:30 PM - 8:00 PM)');
  assert.equal(res.session.pendingFieldKey, 'symptoms_notes');

  // Hinglish "kal shaam" populates Tomorrow + Evening independently
  const kalShaamRes = processCustomerMessage(dateSession, business, 'kal shaam', nextReqId);
  assert.equal(kalShaamRes.session.collectedData.preferred_date, 'Tomorrow');
  assert.equal(kalShaamRes.session.collectedData.preferred_slot, 'Evening (4:30 PM - 8:00 PM)');

  // Negated relative date does NOT normalize to Tomorrow
  const negRes = processCustomerMessage(dateSession, business, 'not tomorrow, Wednesday', nextReqId);
  assert.equal(negRes.session.collectedData.preferred_date, 'not tomorrow, Wednesday');
});

test('Live-voice 3: Optional skip punctuation variants omit fields consistently, required fields cannot be skipped, and boolean No is preserved', () => {
  const business = createSampleBusinessConfig();
  const baseCollected = {
    patient_name: 'Ravi Verma',
    mobile_number: '9587643210',
    service_name: 'Teeth Cleaning & Polishing',
    preferred_date: 'Tomorrow',
    preferred_slot: 'Evening (4:30 PM - 8:00 PM)',
  };

  // Punctuation and phrasing variants on optional text field (symptoms_notes)
  for (const phrase of ['Skip', 'Skip.', 'skip!', 'please skip', 'none', 'no symptoms', 'rehne do', 'छोड़ो।']) {
    const start = makeSessionAtField('en', 'symptoms_notes', baseCollected, ['symptoms_notes']);
    const res = processCustomerMessage(start, business, phrase, nextReqId);
    assert.equal(res.session.collectedData.symptoms_notes, undefined, `"${phrase}" must omit symptoms_notes`);
    assert.equal(res.session.pendingFieldKey, 'first_visit', `"${phrase}" should advance to first_visit`);
  }

  // Skipping optional select field (first_visit) with "Skip." omits it from confirmation & submitted request
  const firstVisitSkipStart = makeSessionAtField('en', 'first_visit', baseCollected, ['symptoms_notes', 'first_visit']);
  const firstVisitSkip = processCustomerMessage(firstVisitSkipStart, business, 'Skip.', nextReqId);
  assert.equal(firstVisitSkip.session.state, 'awaiting_confirmation');
  assert.equal(firstVisitSkip.session.collectedData.first_visit, undefined);
  assert.equal(firstVisitSkip.session.collectedData.symptoms_notes, undefined);
  const confirmText = firstVisitSkip.session.messages[firstVisitSkip.session.messages.length - 1]?.content || '';
  assert.doesNotMatch(confirmText, /Symptoms or Notes/i);
  assert.doesNotMatch(confirmText, /First Visit/i);

  const submitted = processCustomerMessage(firstVisitSkip.session, business, 'Yes', nextReqId);
  assert.equal(submitted.session.state, 'submitted');
  assert.equal(submitted.createdOrUpdatedRequest?.fields.symptoms_notes, undefined);
  assert.equal(submitted.createdOrUpdatedRequest?.fields.first_visit, undefined);

  // Boolean "No" and "नहीं" on first_visit must still store "No"
  for (const noAnswer of ['No', 'No.', 'नहीं']) {
    const start = makeSessionAtField('en', 'first_visit', baseCollected, ['symptoms_notes', 'first_visit']);
    const res = processCustomerMessage(start, business, noAnswer, nextReqId);
    assert.equal(res.session.state, 'awaiting_confirmation');
    assert.equal(res.session.collectedData.first_visit, 'No');
  }

  // Required fields cannot be bypassed with Skip
  for (const [reqKey, collected] of [
    ['patient_name', {}],
    ['service_name', { patient_name: 'Ravi Verma', mobile_number: '9587643210' }],
  ] as const) {
    const reqStart = makeSessionAtField('en', reqKey, { ...collected });
    const reqRes = processCustomerMessage(reqStart, business, 'Skip.', nextReqId);
    assert.equal(reqRes.session.state, 'collecting_fields');
    assert.equal(reqRes.session.pendingFieldKey, reqKey, `Required field "${reqKey}" must remain pending`);
    assert.equal(reqRes.session.collectedData[reqKey], undefined);
  }
});

test('Live-voice 4: Service-specific pricing queries take priority over generic consultation fee FAQ and handle missing prices', () => {
  const business = createSampleBusinessConfig();

  for (const [query, expectedName, expectedPrice] of [
    ['Root canal charges?', 'Root Canal Assessment', 'Rs. 4,500 onwards'],
    ['How much does a root canal cost?', 'Root Canal Assessment', 'Rs. 4,500 onwards'],
    ['What is the price of RCT?', 'Root Canal Assessment', 'Rs. 4,500 onwards'],
    ['Root Canal के charges कितने हैं?', 'Root Canal Assessment', 'Rs. 4,500 onwards'],
    ['Teeth cleaning fees?', 'Teeth Cleaning & Polishing', 'Rs. 1,200'],
  ] as const) {
    const res = processCustomerMessage(makeSession('en'), business, query, nextReqId);
    const reply = res.session.messages[res.session.messages.length - 1]?.content || '';
    assert.ok(reply.includes(expectedName), `Query "${query}" should mention ${expectedName}`);
    assert.ok(reply.includes(expectedPrice), `Query "${query}" should include ${expectedPrice}`);
    assert.doesNotMatch(reply, /Rs\. 400/);
  }

  // Generic consultation fee question still returns the consultation-fee FAQ
  const genericFeeRes = processCustomerMessage(
    makeSession('en'),
    business,
    'What is the consultation fee?',
    nextReqId
  );
  const genericReply = genericFeeRes.session.messages[genericFeeRes.session.messages.length - 1]?.content || '';
  assert.match(genericReply, /Rs\. 400/);
  assert.match(genericReply, /Rs\. 350/);

  // Service with unconfigured price must NOT substitute generic Rs. 400 fee; offers human assistance
  const missingPriceBusiness = {
    ...business,
    services: business.services.map((s) =>
      s.id === 'srv_root_canal' ? { ...s, price: '' } : s
    ),
  };
  const missingRes = processCustomerMessage(
    makeSession('en'),
    missingPriceBusiness,
    'Root canal charges?',
    nextReqId
  );
  const missingMsg = missingRes.session.messages[missingRes.session.messages.length - 1];
  assert.equal(missingMsg?.metadata?.intent, 'service_price_unavailable');
  assert.doesNotMatch(missingMsg?.content || '', /Rs\. 400/);
  assert.match(missingMsg?.content || '', /not currently listed/i);
  assert.match(missingMsg?.content || '', /Human Assistance|team member/i);
});

test('Live-voice 5: Hindi consultation-fee query matches localized FAQ even with legacy English-only saved keywords', () => {
  const sampleBusiness = createSampleBusinessConfig();

  // Works on fresh seeded business config
  const freshRes = processCustomerMessage(
    makeSession('en'),
    sampleBusiness,
    'और मुझे परामर्श शुल्क कितना है?',
    nextReqId
  );
  const freshMsg = freshRes.session.messages[freshRes.session.messages.length - 1];
  assert.equal(freshRes.session.language, 'hi');
  assert.equal(freshMsg?.metadata?.intent, 'faq');
  assert.match(freshMsg?.content || '', /सामान्य डेंटल कंसल्टेशन शुल्क 400 रुपये है/);

  // Works on previously saved SQLite-style business config whose faq_fee still has English-only keywords
  const savedLegacyKeywordsBusiness = {
    ...sampleBusiness,
    faqs: sampleBusiness.faqs.map((faq) =>
      faq.id === 'faq_fee'
        ? {
            ...faq,
            keywords: ['fee', 'fees', 'price', 'cost', 'charge', 'charges', 'kitna', 'paisa', 'kharcha', 'rupees'],
          }
        : faq
    ),
  };
  const legacyRes = processCustomerMessage(
    makeSession('en'),
    savedLegacyKeywordsBusiness,
    'और मुझे परामर्श शुल्क कितना है?',
    nextReqId
  );
  const legacyMsg = legacyRes.session.messages[legacyRes.session.messages.length - 1];
  assert.equal(legacyRes.session.language, 'hi');
  assert.equal(legacyMsg?.metadata?.intent, 'faq');
  assert.match(legacyMsg?.content || '', /सामान्य डेंटल कंसल्टेशन शुल्क 400 रुपये है/);

  // Doctor fee Hindi query also matches
  const doctorFeeRes = processCustomerMessage(
    makeSession('en'),
    savedLegacyKeywordsBusiness,
    'डॉक्टर फीस कितनी है?',
    nextReqId
  );
  assert.match(
    doctorFeeRes.session.messages[doctorFeeRes.session.messages.length - 1]?.content || '',
    /सामान्य डेंटल कंसल्टेशन शुल्क 400 रुपये है/
  );

  // Hinglish fee question continues to return answerHinglish
  const hinglishRes = processCustomerMessage(
    makeSession('hinglish'),
    savedLegacyKeywordsBusiness,
    'Consultation fee kitna hai?',
    nextReqId
  );
  assert.match(
    hinglishRes.session.messages[hinglishRes.session.messages.length - 1]?.content || '',
    /General dental consultation fee Rs\. 400 hai/
  );
});

function makeInterpretation(overrides: Partial<SemanticInterpretation> = {}): SemanticInterpretation {
  return {
    intent: 'unclear',
    detected_language: 'en',
    matched_faq_id: null,
    matched_service_id: null,
    matched_request_type_id: null,
    pricing_query: false,
    service_ambiguity: {
      is_ambiguous: false,
      candidate_service_ids: [],
    },
    field_updates: [],
    needs_clarification: false,
    clarification_reason: null,
    escalation_reason: null,
    confidence_note: 'test',
    ...overrides,
  };
}

function makeHomeVisitBusiness(): BusinessConfig {
  const base = createSampleBusinessConfig();
  return {
    ...base,
    requestTypes: [
      ...base.requestTypes,
      {
        id: 'req_home_visit',
        name: 'Home Dental Visit',
        description: 'Request a home checkup visit for senior citizens.',
        keywords: ['home visit', 'house visit', 'address'],
        confirmationLabel: 'Home Dental Visit',
        fields: [
          {
            key: 'patient_name',
            label: 'Patient Full Name',
            type: 'text',
            required: true,
            placeholder: 'Full name',
            options: [],
            promptEn: 'Could you share the patient name?',
            promptHi: 'कृपया मरीज़ का नाम बताएं।',
            promptHinglish: 'Patient ka naam bata dijiye.',
            promptMr: 'कृपया रुग्णाचे नाव सांगा.',
          },
          {
            key: 'mobile_number',
            label: 'Mobile Number',
            type: 'phone',
            required: true,
            placeholder: '10-digit mobile number',
            options: [],
            promptEn: 'What 10-digit mobile number should we call?',
            promptHi: 'कृपया 10 अंकों का मोबाइल नंबर बताएं।',
            promptHinglish: '10-digit mobile number share kar dijiye.',
            promptMr: 'कृपया १० अंकी मोबाईल नंबर सांगा.',
          },
          {
            key: 'visit_address',
            label: 'Visit Address',
            type: 'address',
            required: true,
            placeholder: 'Flat/house no, building, locality, landmark',
            options: [],
            promptEn: 'Please share the full visit address (flat/house number, building, area, landmark).',
            promptHi: 'कृपया पूरा पता बताएं (फ्लैट/मकान नंबर, बिल्डिंग, इलाका, लैंडमार्क)।',
            promptHinglish: 'Please poora address batayein (flat/house number, building, area, landmark).',
            promptMr: 'कृपया भेटीचा पूर्ण पत्ता सांगा (फ्लॅट/घर क्रमांक, इमारत, परिसर, खूण).',
          },
        ],
      },
    ],
  };
}

test('Semantic 1: Single and multi-field extraction with fillers, phone validation, and service selection', () => {
  const business = createSampleBusinessConfig();
  const start = makeSession('en');

  // Single utterance provides request_creation + multiple fields with filler phrases
  const multiRes = applySemanticInterpretation(
    start,
    business,
    'Actually my name is Priya Nair, please book Teeth Cleaning & Polishing for tomorrow morning, my number is +91 98765 43210',
    makeInterpretation({
      intent: 'request_creation',
      detected_language: 'en',
      matched_request_type_id: 'req_appointment',
      matched_service_id: 'srv_scaling',
      field_updates: [
        {
          field_key: 'patient_name',
          proposed_value: 'Actually my name is Priya Nair, please',
          evidence_text: 'Actually my name is Priya Nair',
          is_correction: false,
          skip_requested: false,
        },
        {
          field_key: 'mobile_number',
          proposed_value: '+91 98765 43210',
          evidence_text: 'my number is +91 98765 43210',
          is_correction: false,
          skip_requested: false,
        },
        {
          field_key: 'service_name',
          proposed_value: 'Teeth Cleaning & Polishing',
          evidence_text: 'Teeth Cleaning & Polishing',
          is_correction: false,
          skip_requested: false,
        },
        {
          field_key: 'preferred_date',
          proposed_value: 'for tomorrow',
          evidence_text: 'for tomorrow',
          is_correction: false,
          skip_requested: false,
        },
        {
          field_key: 'preferred_slot',
          proposed_value: 'morning',
          evidence_text: 'morning',
          is_correction: false,
          skip_requested: false,
        },
      ],
    }),
    nextReqId
  );

  assert.equal(multiRes.createdOrUpdatedRequest, null);
  assert.equal(multiRes.session.state, 'collecting_fields');
  assert.equal(multiRes.session.activeRequestTypeId, 'req_appointment');
  assert.equal(multiRes.session.collectedData.patient_name, 'Priya Nair');
  assert.equal(multiRes.session.collectedData.mobile_number, '9876543210');
  assert.equal(multiRes.session.collectedData.service_name, 'Teeth Cleaning & Polishing');
  assert.equal(multiRes.session.collectedData.preferred_date, 'Tomorrow');
  assert.equal(multiRes.session.collectedData.preferred_slot, 'Morning (9:30 AM - 1:00 PM)');
  assert.equal(multiRes.session.pendingFieldKey, 'symptoms_notes');
  assert.equal(multiRes.session.fieldStates?.patient_name, 'validated');
  assert.equal(multiRes.session.fieldStates?.mobile_number, 'validated');
  assert.equal(multiRes.session.fieldStates?.service_name, 'validated');
  assert.equal(multiRes.session.fieldStates?.symptoms_notes, 'missing');

  // Invalid phone value during collection is rejected and triggers phone validation prompt
  const phoneStart = makeSessionAtField('en', 'mobile_number', { patient_name: 'Priya Nair' });
  const badPhoneRes = applySemanticInterpretation(
    phoneStart,
    business,
    'My number is 98765432',
    makeInterpretation({
      intent: 'provide_fields',
      detected_language: 'en',
      field_updates: [
        {
          field_key: 'mobile_number',
          proposed_value: '98765432',
          evidence_text: '98765432',
          is_correction: false,
          skip_requested: false,
        },
      ],
    }),
    nextReqId
  );
  assert.equal(badPhoneRes.session.collectedData.mobile_number, undefined);
  assert.equal(badPhoneRes.session.pendingFieldKey, 'mobile_number');
  assert.equal(badPhoneRes.session.fieldStates?.mobile_number, 'missing');
  assert.match(
    badPhoneRes.session.messages[badPhoneRes.session.messages.length - 1]?.content || '',
    /valid 10-digit mobile number/i
  );

  // Invalid select option triggers select validation prompt
  const slotStart = makeSessionAtField('en', 'preferred_slot', {
    patient_name: 'Priya Nair',
    mobile_number: '9876543210',
    service_name: 'Teeth Cleaning & Polishing',
    preferred_date: 'Tomorrow',
  });
  const badSlotRes = applySemanticInterpretation(
    slotStart,
    business,
    'Midnight works',
    makeInterpretation({
      intent: 'provide_fields',
      detected_language: 'en',
      field_updates: [
        {
          field_key: 'preferred_slot',
          proposed_value: 'Midnight',
          evidence_text: 'Midnight',
          is_correction: false,
          skip_requested: false,
        },
      ],
    }),
    nextReqId
  );
  assert.equal(badSlotRes.session.collectedData.preferred_slot, undefined);
  assert.match(
    badSlotRes.session.messages[badSlotRes.session.messages.length - 1]?.content || '',
    /available options/i
  );
});

test('Semantic 2: Schema validator rejects unknown IDs/field keys, and application safely ignores non-configured IDs/keys', () => {
  const business = createSampleBusinessConfig();
  const session = makeSession('en');

  // validateSemanticInterpretation throws INVALID_OUTPUT on unknown FAQ, service, requestType, candidate service, and field_key
  assert.throws(
    () =>
      validateSemanticInterpretation(
        makeInterpretation({ intent: 'faq', matched_faq_id: 'faq_invented' }),
        business,
        session
      ),
    (err: unknown) => err instanceof SemanticInterpreterError && err.code === 'INVALID_OUTPUT'
  );
  assert.throws(
    () =>
      validateSemanticInterpretation(
        makeInterpretation({ intent: 'service_detail', matched_service_id: 'srv_invented' }),
        business,
        session
      ),
    (err: unknown) => err instanceof SemanticInterpreterError && err.code === 'INVALID_OUTPUT'
  );
  assert.throws(
    () =>
      validateSemanticInterpretation(
        makeInterpretation({ intent: 'request_creation', matched_request_type_id: 'req_invented' }),
        business,
        session
      ),
    (err: unknown) => err instanceof SemanticInterpreterError && err.code === 'INVALID_OUTPUT'
  );
  assert.throws(
    () =>
      validateSemanticInterpretation(
        makeInterpretation({
          intent: 'clarification_needed',
          service_ambiguity: { is_ambiguous: true, candidate_service_ids: ['srv_consultation', 'srv_ghost'] },
        }),
        business,
        session
      ),
    (err: unknown) => err instanceof SemanticInterpreterError && err.code === 'INVALID_OUTPUT'
  );
  assert.throws(
    () =>
      validateSemanticInterpretation(
        makeInterpretation({
          intent: 'provide_fields',
          matched_request_type_id: 'req_appointment',
          field_updates: [
            {
              field_key: 'invented_key',
              proposed_value: 'abc',
              evidence_text: 'abc',
              is_correction: false,
              skip_requested: false,
            },
          ],
        }),
        business,
        session
      ),
    (err: unknown) => err instanceof SemanticInterpreterError && err.code === 'INVALID_OUTPUT'
  );

  // Defense-in-depth in applySemanticInterpretation: even if unknown IDs/keys reach applySemanticInterpretation, nothing is invented or stored
  const collecting = makeSessionAtField('en', 'mobile_number', { patient_name: 'Priya Nair' });
  const defensive = applySemanticInterpretation(
    collecting,
    business,
    'Unknown test',
    makeInterpretation({
      intent: 'provide_fields',
      matched_faq_id: 'faq_invented',
      matched_service_id: 'srv_invented',
      field_updates: [
        {
          field_key: 'invented_key',
          proposed_value: 'secret',
          evidence_text: 'secret',
          is_correction: false,
          skip_requested: false,
        },
      ],
    }),
    nextReqId
  );
  assert.equal(defensive.session.collectedData.invented_key, undefined);
  assert.equal(defensive.session.pendingFieldKey, 'mobile_number');
});

test('Semantic 3: Field lifecycle (missing -> proposed -> validated -> confirmed -> committed), preservation vs correction, and explicit confirmation gate', () => {
  const business = makeHomeVisitBusiness();
  const homeReq = business.requestTypes.find((r) => r.id === 'req_home_visit')!;

  // Start with missing states
  let session: ConversationSession = {
    ...makeSession('en'),
    state: 'collecting_fields',
    activeRequestTypeId: 'req_home_visit',
    pendingFieldKey: 'patient_name',
    fieldStates: syncFieldStates(homeReq, {}, undefined, null, false),
  };
  assert.deepEqual(session.fieldStates, {
    patient_name: 'missing',
    mobile_number: 'missing',
    visit_address: 'missing',
  });

  // Provide name + phone + locality-only address -> name/phone validated, address proposed
  let res = applySemanticInterpretation(
    session,
    business,
    'Priya Nair, 9876543210, Kothrud, Pune',
    makeInterpretation({
      intent: 'provide_fields',
      field_updates: [
        { field_key: 'patient_name', proposed_value: 'Priya Nair', evidence_text: 'Priya Nair', is_correction: false, skip_requested: false },
        { field_key: 'mobile_number', proposed_value: '9876543210', evidence_text: '9876543210', is_correction: false, skip_requested: false },
        { field_key: 'visit_address', proposed_value: 'Kothrud, Pune', evidence_text: 'Kothrud, Pune', is_correction: false, skip_requested: false },
      ],
    }),
    nextReqId
  );
  session = res.session;
  assert.equal(res.createdOrUpdatedRequest, null);
  assert.equal(session.state, 'collecting_fields');
  assert.equal(session.pendingAddressDetailKey, 'visit_address');
  assert.equal(session.fieldStates?.patient_name, 'validated');
  assert.equal(session.fieldStates?.mobile_number, 'validated');
  assert.equal(session.fieldStates?.visit_address, 'proposed');

  // Complete address detail -> all validated, moves to awaiting_confirmation (NOT committed yet)
  res = applySemanticInterpretation(
    session,
    business,
    'Flat 402, Lotus Apt, Kothrud',
    makeInterpretation({
      intent: 'provide_fields',
      field_updates: [
        {
          field_key: 'visit_address',
          proposed_value: 'Flat 402, Lotus Apt, Kothrud',
          evidence_text: 'Flat 402, Lotus Apt, Kothrud',
          is_correction: false,
          skip_requested: false,
        },
      ],
    }),
    nextReqId
  );
  session = res.session;
  assert.equal(res.createdOrUpdatedRequest, null);
  assert.equal(session.state, 'awaiting_confirmation');
  assert.equal(session.fieldStates?.visit_address, 'validated');
  assert.equal(session.collectedData.visit_address, 'Flat 402, Lotus Apt, Kothrud, Pune');

  // Simulate customer having confirmed fields before a correction turn ('confirmed' -> 'validated' on corrected field)
  session = {
    ...session,
    fieldStates: {
      patient_name: 'confirmed',
      mobile_number: 'confirmed',
      visit_address: 'confirmed',
    },
  };

  // Non-correction (is_correction: false) must preserve confirmed/validated values
  const nonCorr = applySemanticInterpretation(
    session,
    business,
    'Actually maybe someone else named Fake Name',
    makeInterpretation({
      intent: 'provide_fields',
      field_updates: [
        {
          field_key: 'patient_name',
          proposed_value: 'Fake Name',
          evidence_text: 'Fake Name',
          is_correction: false,
          skip_requested: false,
        },
      ],
    }),
    nextReqId
  );
  assert.equal(nonCorr.createdOrUpdatedRequest, null);
  assert.equal(nonCorr.session.collectedData.patient_name, 'Priya Nair');
  assert.equal(nonCorr.session.fieldStates?.patient_name, 'confirmed');

  // Explicit correction (is_correction: true) updates value and resets 'confirmed' -> 'validated'
  const corrRes = applySemanticInterpretation(
    session,
    business,
    'Change my phone number to 9123456789',
    makeInterpretation({
      intent: 'field_correction',
      field_updates: [
        {
          field_key: 'mobile_number',
          proposed_value: '9123456789',
          evidence_text: '9123456789',
          is_correction: true,
          skip_requested: false,
        },
      ],
    }),
    nextReqId
  );
  session = corrRes.session;
  assert.equal(corrRes.createdOrUpdatedRequest, null);
  assert.equal(session.state, 'awaiting_confirmation');
  assert.equal(session.collectedData.mobile_number, '9123456789');
  assert.equal(session.fieldStates?.mobile_number, 'validated');
  assert.equal(session.fieldStates?.patient_name, 'confirmed');
  const confirmPrompt = session.messages[session.messages.length - 1]?.content || '';
  assert.match(confirmPrompt, /9 1 2 3 4 5 6 7 8 9/);

  // Explicit final confirmation transitions all fieldStates -> 'committed' and persists ServiceRequestRecord
  const finalRes = applySemanticInterpretation(
    session,
    business,
    'Yes, submit it',
    makeInterpretation({ intent: 'confirmation' }),
    nextReqId
  );
  assert.equal(finalRes.session.state, 'submitted');
  assert.ok(finalRes.createdOrUpdatedRequest);
  assert.equal(finalRes.createdOrUpdatedRequest.customerPhone, '9123456789');
  assert.deepEqual(finalRes.session.fieldStates, {
    patient_name: 'committed',
    mobile_number: 'committed',
    visit_address: 'committed',
  });
});

test('Semantic 4: Ambiguous services, generic vs specific pricing, side FAQ mid-request, service switching, cancel, and escalation', () => {
  const business = createSampleBusinessConfig();

  // Ambiguous service in idle state returns candidateServices metadata
  const idleAmb = applySemanticInterpretation(
    makeSession('en'),
    business,
    'Do you do checkup or root canal?',
    makeInterpretation({
      intent: 'clarification_needed',
      service_ambiguity: {
        is_ambiguous: true,
        candidate_service_ids: ['srv_consultation', 'srv_root_canal'],
      },
      needs_clarification: true,
    }),
    nextReqId
  );
  const idleAmbMsg = idleAmb.session.messages[idleAmb.session.messages.length - 1];
  assert.equal(idleAmbMsg?.metadata?.intent, 'clarification_needed');
  assert.deepEqual(idleAmbMsg?.metadata?.candidateServices, [
    'General Dental Consultation',
    'Root Canal Assessment',
  ]);

  // Ambiguous pricing mid-collection preserves collectedData and re-prompts pending field
  const collectingSession = makeSessionAtField('en', 'preferred_date', {
    patient_name: 'Rohan Sharma',
    mobile_number: '9876543210',
    service_name: 'General Dental Consultation',
  });
  const midAmb = applySemanticInterpretation(
    collectingSession,
    business,
    'Wait, how much is root canal or X-ray?',
    makeInterpretation({
      intent: 'clarification_needed',
      pricing_query: true,
      service_ambiguity: {
        is_ambiguous: true,
        candidate_service_ids: ['srv_root_canal', 'srv_xray'],
      },
      needs_clarification: true,
    }),
    nextReqId
  );
  assert.equal(midAmb.session.state, 'collecting_fields');
  assert.equal(midAmb.session.pendingFieldKey, 'preferred_date');
  assert.deepEqual(midAmb.session.collectedData, collectingSession.collectedData);
  const midAmbMsg = midAmb.session.messages[midAmb.session.messages.length - 1];
  assert.deepEqual(midAmbMsg?.metadata?.candidateServices, [
    'Root Canal Assessment',
    'Digital Dental X-Ray (RVG)',
  ]);
  assert.match(midAmbMsg?.content || '', /Rs\. 4,500 onwards/);

  // Generic pricing question without identified service asks for clarification instead of guessing Rs. 400
  const genericPrice = applySemanticInterpretation(
    makeSession('en'),
    business,
    'How much does it cost?',
    makeInterpretation({
      intent: 'clarification_needed',
      pricing_query: true,
      matched_service_id: null,
      matched_faq_id: null,
      needs_clarification: true,
    }),
    nextReqId
  );
  const genericPriceReply = genericPrice.session.messages[genericPrice.session.messages.length - 1]?.content || '';
  assert.match(genericPriceReply, /which service you would like pricing for/i);
  assert.doesNotMatch(genericPriceReply, /Rs\. 400/);

  // Service-specific pricing (Root Canal vs General Consultation)
  const rctPrice = applySemanticInterpretation(
    makeSession('en'),
    business,
    'Root canal assessment charges?',
    makeInterpretation({
      intent: 'service_detail',
      pricing_query: true,
      matched_service_id: 'srv_root_canal',
      matched_faq_id: 'faq_fee', // Even if FAQ ID was also present, pricing_query + service takes precedence
    }),
    nextReqId
  );
  const rctReply = rctPrice.session.messages[rctPrice.session.messages.length - 1]?.content || '';
  assert.match(rctReply, /Root Canal Assessment.*Rs\. 4,500 onwards/);
  assert.doesNotMatch(rctReply, /Rs\. 400/);

  const consultFaq = applySemanticInterpretation(
    makeSession('en'),
    business,
    'What is the general consultation fee?',
    makeInterpretation({
      intent: 'faq',
      pricing_query: true,
      matched_faq_id: 'faq_fee',
      matched_service_id: null,
    }),
    nextReqId
  );
  assert.match(consultFaq.session.messages[consultFaq.session.messages.length - 1]?.content || '', /Rs\. 400/);

  // Side FAQ mid-collection preserves pendingFieldKey and collectedData
  const sideFaq = applySemanticInterpretation(
    collectingSession,
    business,
    'By the way, is parking available?',
    makeInterpretation({
      intent: 'faq',
      matched_faq_id: 'faq_parking',
    }),
    nextReqId
  );
  assert.equal(sideFaq.session.state, 'collecting_fields');
  assert.equal(sideFaq.session.pendingFieldKey, 'preferred_date');
  assert.deepEqual(sideFaq.session.collectedData, collectingSession.collectedData);
  const sideFaqContent = sideFaq.session.messages[sideFaq.session.messages.length - 1]?.content || '';
  assert.match(sideFaqContent, /two-wheeler parking/i);
  assert.match(sideFaqContent, /Which date works best/i);

  // Customer changing requested service mid-collection does NOT emit "Would you like to submit a request for this service?"
  const switchService = applySemanticInterpretation(
    collectingSession,
    business,
    'Actually change the service to Root Canal Assessment',
    makeInterpretation({
      intent: 'field_correction',
      matched_service_id: 'srv_root_canal',
      field_updates: [
        {
          field_key: 'service_name',
          proposed_value: 'Root Canal Assessment',
          evidence_text: 'Root Canal Assessment',
          is_correction: true,
          skip_requested: false,
        },
      ],
    }),
    nextReqId
  );
  assert.equal(switchService.session.collectedData.service_name, 'Root Canal Assessment');
  assert.equal(switchService.session.pendingFieldKey, 'preferred_date');
  assert.doesNotMatch(
    switchService.session.messages[switchService.session.messages.length - 1]?.content || '',
    /Would you like to submit a request/i
  );

  // Cancellation clears active draft
  const cancelled = applySemanticInterpretation(
    collectingSession,
    business,
    'Cancel my request',
    makeInterpretation({ intent: 'cancellation' }),
    nextReqId
  );
  assert.equal(cancelled.session.state, 'idle');
  assert.equal(cancelled.session.activeRequestTypeId, null);
  assert.deepEqual(cancelled.session.collectedData, {});

  // Semantic escalation creates escalated request
  const escalated = applySemanticInterpretation(
    collectingSession,
    business,
    'Let me talk to a real person',
    makeInterpretation({
      intent: 'escalation',
      escalation_reason: 'Customer requested human staff',
    }),
    nextReqId
  );
  assert.equal(escalated.session.state, 'escalated');
  assert.equal(escalated.createdOrUpdatedRequest?.status, 'escalated');
  assert.equal(escalated.createdOrUpdatedRequest?.customerName, 'Rohan Sharma');
});

test('Semantic 5: Interpreter failures (UPSTREAM_ERROR, TIMEOUT, INVALID_OUTPUT) return interpretation_retry and keep session state intact', async () => {
  const business = createSampleBusinessConfig();
  const baseSession: ConversationSession = {
    ...makeSessionAtField('en', 'visit_address', {
      patient_name: 'Meera Iyer',
      mobile_number: '9876543210',
      visit_address: 'Kothrud, Pune',
    }),
    activeRequestTypeId: 'req_home_visit',
    pendingAddressDetailKey: 'visit_address',
    fieldStates: {
      patient_name: 'validated',
      mobile_number: 'validated',
      visit_address: 'proposed',
    },
  };

  for (const [code, msg] of [
    ['UPSTREAM_ERROR', 'HTTP 500 from Sarvam'],
    ['TIMEOUT', 'Timed out'],
    ['INVALID_OUTPUT', 'Malformed JSON'],
  ] as const) {
    const res = await processCustomerMessageWithInterpreter(
      baseSession,
      business,
      'Flat 402 near Karve Statue',
      nextReqId,
      {
        interpreter: async () => {
          throw new SemanticInterpreterError(msg, code, code === 'TIMEOUT' ? 504 : 502);
        },
      }
    );

    assert.equal(res.createdOrUpdatedRequest, null);
    assert.equal(res.session.state, 'collecting_fields');
    assert.equal(res.session.activeRequestTypeId, 'req_home_visit');
    assert.equal(res.session.pendingFieldKey, 'visit_address');
    assert.equal(res.session.pendingAddressDetailKey, 'visit_address');
    assert.deepEqual(res.session.collectedData, baseSession.collectedData);
    assert.deepEqual(res.session.fieldStates, baseSession.fieldStates);

    const lastMsg = res.session.messages[res.session.messages.length - 1];
    assert.equal(lastMsg?.metadata?.intent, 'interpretation_retry');
    assert.equal(lastMsg?.metadata?.escalationReason, code);
    assert.match(lastMsg?.content || '', /progress so far is preserved/i);
  }
});

test('Address collection: one-utterance full address, partial locality -> proposed -> merged follow-up without duplicates, correction, and non-address isolation', () => {
  const business = makeHomeVisitBusiness();

  // Direct merge helper checks (avoids duplicating overlapping segments or punctuation variants)
  assert.equal(
    mergeAddressWithDetail('Kothrud, Pune', 'Flat 402, Lotus Apt, Kothrud'),
    'Flat 402, Lotus Apt, Kothrud, Pune'
  );
  assert.equal(
    mergeAddressWithDetail('Indiranagar, Bengaluru', '12th Main, Indiranagar Bengaluru'),
    '12th Main, Indiranagar Bengaluru'
  );
  assert.equal(hasHouseOrLandmarkDetail('Kothrud, Pune'), false);
  assert.equal(hasHouseOrLandmarkDetail('Flat 402, Lotus Apt, Kothrud, Pune'), true);

  // 1. Address provided completely in one utterance -> validated immediately without pendingAddressDetailKey
  const completeRes = applySemanticInterpretation(
    makeSession('en'),
    business,
    'Book a home visit for Asha Rao 9876543210 at Flat 12, Green Park Society, Baner, Pune',
    makeInterpretation({
      intent: 'request_creation',
      matched_request_type_id: 'req_home_visit',
      field_updates: [
        { field_key: 'patient_name', proposed_value: 'Asha Rao', evidence_text: 'Asha Rao', is_correction: false, skip_requested: false },
        { field_key: 'mobile_number', proposed_value: '9876543210', evidence_text: '9876543210', is_correction: false, skip_requested: false },
        { field_key: 'visit_address', proposed_value: 'Flat 12, Green Park Society, Baner, Pune', evidence_text: 'Flat 12, Green Park Society, Baner, Pune', is_correction: false, skip_requested: false },
      ],
    }),
    nextReqId
  );
  assert.equal(completeRes.session.state, 'awaiting_confirmation');
  assert.equal(completeRes.session.pendingAddressDetailKey, null);
  assert.equal(completeRes.session.fieldStates?.visit_address, 'validated');
  assert.equal(
    completeRes.session.collectedData.visit_address,
    'Flat 12, Green Park Society, Baner, Pune'
  );

  // 2. Partial locality only -> proposed + pendingAddressDetailKey -> merged follow-up
  const partialRes = applySemanticInterpretation(
    makeSession('en'),
    business,
    'Home visit for Asha Rao 9876543210 in Kothrud, Pune',
    makeInterpretation({
      intent: 'request_creation',
      matched_request_type_id: 'req_home_visit',
      field_updates: [
        { field_key: 'patient_name', proposed_value: 'Asha Rao', evidence_text: 'Asha Rao', is_correction: false, skip_requested: false },
        { field_key: 'mobile_number', proposed_value: '9876543210', evidence_text: '9876543210', is_correction: false, skip_requested: false },
        { field_key: 'visit_address', proposed_value: 'Kothrud, Pune', evidence_text: 'Kothrud, Pune', is_correction: false, skip_requested: false },
      ],
    }),
    nextReqId
  );
  assert.equal(partialRes.session.state, 'collecting_fields');
  assert.equal(partialRes.session.pendingAddressDetailKey, 'visit_address');
  assert.equal(partialRes.session.fieldStates?.visit_address, 'proposed');
  assert.match(
    partialRes.session.messages[partialRes.session.messages.length - 1]?.content || '',
    /flat\/house number, building name, or a nearby landmark/i
  );

  const followUpRes = applySemanticInterpretation(
    partialRes.session,
    business,
    'Flat 402, Lotus Apt, Kothrud',
    makeInterpretation({
      intent: 'provide_fields',
      field_updates: [
        {
          field_key: 'visit_address',
          proposed_value: 'Flat 402, Lotus Apt, Kothrud',
          evidence_text: 'Flat 402, Lotus Apt, Kothrud',
          is_correction: false,
          skip_requested: false,
        },
      ],
    }),
    nextReqId
  );
  assert.equal(followUpRes.session.state, 'awaiting_confirmation');
  assert.equal(followUpRes.session.pendingAddressDetailKey, null);
  assert.equal(followUpRes.session.fieldStates?.visit_address, 'validated');
  assert.equal(
    followUpRes.session.collectedData.visit_address,
    'Flat 402, Lotus Apt, Kothrud, Pune'
  );

  // 3. Address correction with incomplete new locality re-opens pendingAddressDetailKey; complete new address updates cleanly
  const incompleteCorr = applySemanticInterpretation(
    followUpRes.session,
    business,
    'Change address to Baner, Pune',
    makeInterpretation({
      intent: 'field_correction',
      field_updates: [
        {
          field_key: 'visit_address',
          proposed_value: 'Baner, Pune',
          evidence_text: 'Baner, Pune',
          is_correction: true,
          skip_requested: false,
        },
      ],
    }),
    nextReqId
  );
  assert.equal(incompleteCorr.session.state, 'collecting_fields');
  assert.equal(incompleteCorr.session.pendingAddressDetailKey, 'visit_address');
  assert.equal(incompleteCorr.session.fieldStates?.visit_address, 'proposed');
  assert.equal(incompleteCorr.session.collectedData.visit_address, 'Baner, Pune');

  const completeCorr = applySemanticInterpretation(
    followUpRes.session,
    business,
    'Change address to Bungalow 7, Near Pancard Club, Baner, Pune',
    makeInterpretation({
      intent: 'field_correction',
      field_updates: [
        {
          field_key: 'visit_address',
          proposed_value: 'Bungalow 7, Near Pancard Club, Baner, Pune',
          evidence_text: 'Bungalow 7, Near Pancard Club, Baner, Pune',
          is_correction: true,
          skip_requested: false,
        },
      ],
    }),
    nextReqId
  );
  assert.equal(completeCorr.session.state, 'awaiting_confirmation');
  assert.equal(completeCorr.session.pendingAddressDetailKey, null);
  assert.equal(
    completeCorr.session.collectedData.visit_address,
    'Bungalow 7, Near Pancard Club, Baner, Pune'
  );

  // 4. Request types without an address field (req_appointment) never trigger address collection
  const stdAppt = applySemanticInterpretation(
    makeSession('en'),
    business,
    'Book appointment for Asha Rao 9876543210, General Dental Consultation, Tomorrow Morning',
    makeInterpretation({
      intent: 'request_creation',
      matched_request_type_id: 'req_appointment',
      field_updates: [
        { field_key: 'patient_name', proposed_value: 'Asha Rao', evidence_text: 'Asha Rao', is_correction: false, skip_requested: false },
        { field_key: 'mobile_number', proposed_value: '9876543210', evidence_text: '9876543210', is_correction: false, skip_requested: false },
        { field_key: 'service_name', proposed_value: 'General Dental Consultation', evidence_text: 'General Dental Consultation', is_correction: false, skip_requested: false },
        { field_key: 'preferred_date', proposed_value: 'Tomorrow', evidence_text: 'Tomorrow', is_correction: false, skip_requested: false },
        { field_key: 'preferred_slot', proposed_value: 'Morning (9:30 AM - 1:00 PM)', evidence_text: 'Morning', is_correction: false, skip_requested: false },
      ],
    }),
    nextReqId
  );
  assert.equal(stdAppt.session.pendingAddressDetailKey, null);
  assert.equal(stdAppt.session.collectedData.visit_address, undefined);
});

test('Confirmation & phone readback: spaced digits and full field summary without silent submission of invalid edits', () => {
  const business = makeHomeVisitBusiness();
  assert.equal(formatPhoneDigitsForReadback('9876543210'), '9 8 7 6 5 4 3 2 1 0');

  const apptReq = business.requestTypes.find((r) => r.id === 'req_appointment')!;
  const apptConfirm = buildConfirmationText(
    apptReq,
    {
      patient_name: 'Suresh Kulkarni',
      mobile_number: '9876543210',
      service_name: 'Teeth Cleaning & Polishing',
      preferred_date: 'Tomorrow',
      preferred_slot: 'Morning (9:30 AM - 1:00 PM)',
    },
    'en'
  );
  assert.match(apptConfirm, /Patient Full Name: Suresh Kulkarni/);
  assert.match(apptConfirm, /Mobile Number: 9 8 7 6 5 4 3 2 1 0/);
  assert.match(apptConfirm, /Service Needed: Teeth Cleaning & Polishing/);
  assert.match(apptConfirm, /Preferred Date: Tomorrow/);
  assert.match(apptConfirm, /Preferred Time Slot: Morning \(9:30 AM - 1:00 PM\)/);

  const homeReq = business.requestTypes.find((r) => r.id === 'req_home_visit')!;
  const homeConfirm = buildConfirmationText(
    homeReq,
    {
      patient_name: 'Suresh Kulkarni',
      mobile_number: '9876543210',
      visit_address: 'Flat 402, Lotus Apt, Kothrud, Pune',
    },
    'en'
  );
  assert.match(homeConfirm, /Visit Address: Flat 402, Lotus Apt, Kothrud, Pune/);
  assert.match(homeConfirm, /Mobile Number: 9 8 7 6 5 4 3 2 1 0/);

  // Invalid phone edit during awaiting_confirmation is rejected and does not submit or overwrite
  const confirmSession: ConversationSession = {
    ...makeSession('en'),
    state: 'awaiting_confirmation',
    activeRequestTypeId: 'req_appointment',
    collectedData: {
      patient_name: 'Suresh Kulkarni',
      mobile_number: '9876543210',
      service_name: 'Teeth Cleaning & Polishing',
      preferred_date: 'Tomorrow',
      preferred_slot: 'Morning (9:30 AM - 1:00 PM)',
    },
    fieldStates: {
      patient_name: 'validated',
      mobile_number: 'validated',
      service_name: 'validated',
      preferred_date: 'validated',
      preferred_slot: 'validated',
    },
  };

  const invalidEditRes = applySemanticInterpretation(
    confirmSession,
    business,
    'Change mobile number to 12345',
    makeInterpretation({
      intent: 'field_correction',
      field_updates: [
        {
          field_key: 'mobile_number',
          proposed_value: '12345',
          evidence_text: '12345',
          is_correction: true,
          skip_requested: false,
        },
      ],
    }),
    nextReqId
  );
  assert.equal(invalidEditRes.createdOrUpdatedRequest, null);
  assert.equal(invalidEditRes.session.state, 'awaiting_confirmation');
  assert.equal(invalidEditRes.session.collectedData.mobile_number, '9876543210');
  assert.match(
    invalidEditRes.session.messages[invalidEditRes.session.messages.length - 1]?.content || '',
    /valid 10-digit mobile number/i
  );
});

test('Marathi conversation workflow with mocked semantic interpreter: greeting, request, FAQ, clarification, address, correction, retry, and confirmation', async () => {
  const business = makeHomeVisitBusiness();

  // 1. Marathi initial greeting
  const greeting = createInitialGreeting(business, 'mr');
  assert.match(greeting, /नमस्कार!/);
  assert.match(greeting, /देऊ शकते/);
  assert.match(greeting, /मदत करू शकते/);

  // 2. Marathi clarification (generic pricing & candidate service ambiguity)
  const mrGenericPrice = applySemanticInterpretation(
    makeSession('mr'),
    business,
    'किती खर्च येतो?',
    makeInterpretation({
      intent: 'clarification_needed',
      detected_language: 'mr',
      pricing_query: true,
      needs_clarification: true,
    }),
    nextReqId
  );
  assert.match(
    mrGenericPrice.session.messages[mrGenericPrice.session.messages.length - 1]?.content || '',
    /प्रत्येक सेवेचे शुल्क वेगळे असते/
  );

  const mrAmbiguous = applySemanticInterpretation(
    makeSession('mr'),
    business,
    'तपासणी की रूट कॅनाल?',
    makeInterpretation({
      intent: 'clarification_needed',
      detected_language: 'mr',
      service_ambiguity: {
        is_ambiguous: true,
        candidate_service_ids: ['srv_consultation', 'srv_root_canal'],
      },
      needs_clarification: true,
    }),
    nextReqId
  );
  assert.match(
    mrAmbiguous.session.messages[mrAmbiguous.session.messages.length - 1]?.content || '',
    /कृपया स्पष्ट करा की तुम्हाला यापैकी कोणत्या सेवेबद्दल माहिती हवी आहे/
  );

  // 3. Start Home Dental Visit request in Marathi
  let session = makeSession('mr');
  let res = await processCustomerMessageWithInterpreter(
    session,
    business,
    'मला घरगुती तपासणीसाठी अपॉइंटमेंट बुक करायची आहे',
    nextReqId,
    {
      interpreter: async () =>
        makeInterpretation({
          intent: 'request_creation',
          detected_language: 'mr',
          matched_request_type_id: 'req_home_visit',
        }),
    }
  );
  session = res.session;
  assert.equal(session.language, 'mr');
  assert.equal(session.state, 'collecting_fields');
  assert.equal(session.pendingFieldKey, 'patient_name');
  assert.match(session.messages[session.messages.length - 1]?.content || '', /नक्कीच, मी तुमची "Home Dental Visit" विनंती नोंदवण्यात मदत करते/);
  assert.match(session.messages[session.messages.length - 1]?.content || '', /रुग्णाचे नाव सांगा/);

  // 4. Provide Marathi name + numeric phone (numeric input preserves 'mr')
  res = await processCustomerMessageWithInterpreter(
    session,
    business,
    'माझं नाव स्नेहा जोशी आहे आणि माझा नंबर 9876543210 आहे',
    nextReqId,
    {
      interpreter: async () =>
        makeInterpretation({
          intent: 'provide_fields',
          detected_language: 'mr',
          field_updates: [
            { field_key: 'patient_name', proposed_value: 'माझं नाव स्नेहा जोशी आहे', evidence_text: 'स्नेहा जोशी', is_correction: false, skip_requested: false },
            { field_key: 'mobile_number', proposed_value: '9876543210', evidence_text: '9876543210', is_correction: false, skip_requested: false },
          ],
        }),
    }
  );
  session = res.session;
  assert.equal(session.language, 'mr');
  assert.equal(session.collectedData.patient_name, 'स्नेहा जोशी');
  assert.equal(session.collectedData.mobile_number, '9876543210');
  assert.equal(session.pendingFieldKey, 'visit_address');

  // 5. Mid-workflow Marathi FAQ preserves collected fields & pendingFieldKey
  res = await processCustomerMessageWithInterpreter(
    session,
    business,
    'तपासणी शुल्क किती आहे?',
    nextReqId,
    {
      interpreter: async () =>
        makeInterpretation({
          intent: 'faq',
          detected_language: 'mr',
          pricing_query: true,
          matched_faq_id: 'faq_fee',
        }),
    }
  );
  session = res.session;
  assert.equal(session.pendingFieldKey, 'visit_address');
  assert.equal(session.collectedData.patient_name, 'स्नेहा जोशी');
  const faqReply = session.messages[session.messages.length - 1]?.content || '';
  assert.match(faqReply, /सामान्य डेंटल तपासणी \(कन्सल्टेशन\) शुल्क ४०० रुपये आहे/);
  assert.match(faqReply, /भेटीचा पूर्ण पत्ता सांगा/);

  // 6. Marathi interpreter failure returns feminine Marathi retry reply and preserves state
  const mrRetry = await processCustomerMessageWithInterpreter(
    session,
    business,
    'कोथरूड, पुणे',
    nextReqId,
    {
      interpreter: async () => {
        throw new SemanticInterpreterError('Timeout', 'TIMEOUT', 504);
      },
    }
  );
  const retryReply = mrRetry.session.messages[mrRetry.session.messages.length - 1]?.content || '';
  assert.match(retryReply, /नीट समजू शकले नाही/);
  assert.doesNotMatch(retryReply, /शकलो नाही/);
  assert.equal(mrRetry.session.pendingFieldKey, 'visit_address');

  // 7. Locality-only Marathi address -> Marathi address detail prompt -> detail merge
  res = await processCustomerMessageWithInterpreter(
    session,
    business,
    'कोथरूड, पुणे',
    nextReqId,
    {
      interpreter: async () =>
        makeInterpretation({
          intent: 'provide_fields',
          detected_language: 'mr',
          field_updates: [
            { field_key: 'visit_address', proposed_value: 'कोथरूड, पुणे', evidence_text: 'कोथरूड, पुणे', is_correction: false, skip_requested: false },
          ],
        }),
    }
  );
  session = res.session;
  assert.equal(session.pendingAddressDetailKey, 'visit_address');
  assert.equal(session.fieldStates?.visit_address, 'proposed');
  assert.match(
    session.messages[session.messages.length - 1]?.content || '',
    /फ्लॅट\/घर क्रमांक, इमारतीचे नाव किंवा जवळची खूण/
  );

  res = await processCustomerMessageWithInterpreter(
    session,
    business,
    'फ्लॅट ३०२, कमल इमारत, कोथरूड',
    nextReqId,
    {
      interpreter: async () =>
        makeInterpretation({
          intent: 'provide_fields',
          detected_language: 'mr',
          field_updates: [
            {
              field_key: 'visit_address',
              proposed_value: 'फ्लॅट ३०२, कमल इमारत, कोथरूड',
              evidence_text: 'फ्लॅट ३०२, कमल इमारत, कोथरूड',
              is_correction: false,
              skip_requested: false,
            },
          ],
        }),
    }
  );
  session = res.session;
  assert.equal(session.state, 'awaiting_confirmation');
  assert.equal(session.collectedData.visit_address, 'फ्लॅट ३०२, कमल इमारत, कोथरूड, पुणे');
  const confirmContent = session.messages[session.messages.length - 1]?.content || '';
  assert.match(confirmContent, /कृपया तुमच्या "Home Dental Visit" विनंतीचा तपशील तपासा/);
  assert.match(confirmContent, /9 8 7 6 5 4 3 2 1 0/);

  // 8. Marathi correction updates phone and re-prompts confirmation
  res = await processCustomerMessageWithInterpreter(
    session,
    business,
    'माझा नंबर 9765432109 करा',
    nextReqId,
    {
      interpreter: async () =>
        makeInterpretation({
          intent: 'field_correction',
          detected_language: 'mr',
          field_updates: [
            {
              field_key: 'mobile_number',
              proposed_value: '9765432109',
              evidence_text: '9765432109',
              is_correction: true,
              skip_requested: false,
            },
          ],
        }),
    }
  );
  session = res.session;
  assert.equal(session.state, 'awaiting_confirmation');
  assert.equal(session.collectedData.mobile_number, '9765432109');
  assert.match(session.messages[session.messages.length - 1]?.content || '', /9 7 6 5 4 3 2 1 0 9/);

  // 9. Marathi final confirmation submits with language 'mr' and committed fieldStates
  res = await processCustomerMessageWithInterpreter(
    session,
    business,
    'होय, नक्की सबमिट करा',
    nextReqId,
    {
      interpreter: async () =>
        makeInterpretation({
          intent: 'confirmation',
          detected_language: 'mr',
        }),
    }
  );
  assert.equal(res.session.state, 'submitted');
  assert.equal(res.session.language, 'mr');
  assert.ok(res.createdOrUpdatedRequest);
  assert.equal(res.createdOrUpdatedRequest.language, 'mr');
  assert.equal(res.createdOrUpdatedRequest.customerName, 'स्नेहा जोशी');
  assert.equal(res.createdOrUpdatedRequest.customerPhone, '9765432109');
  assert.equal(res.createdOrUpdatedRequest.fields.visit_address, 'फ्लॅट ३०२, कमल इमारत, कोथरूड, पुणे');
  assert.equal(res.session.fieldStates?.visit_address, 'committed');
  assert.match(
    res.session.messages[res.session.messages.length - 1]?.content || '',
    /यशस्वीरित्या नोंदवली गेली आहे/
  );
});

test('Regression Bug 1: Correction during awaiting_confirmation overrides confirmation intent, blocks premature/duplicate submit, and clarifies empty corrections', () => {
  const business = createSampleBusinessConfig();
  const baseConfirmSession: ConversationSession = {
    ...makeSession('en'),
    state: 'awaiting_confirmation',
    activeRequestTypeId: 'req_appointment',
    collectedData: {
      patient_name: 'Rohan Kulkarni',
      mobile_number: '9876543211',
      service_name: 'Teeth Cleaning & Polishing',
      preferred_date: 'Tomorrow',
      preferred_slot: 'Evening (4:30 PM - 8:00 PM)',
    },
    fieldStates: {
      patient_name: 'confirmed',
      mobile_number: 'confirmed',
      service_name: 'confirmed',
      preferred_date: 'confirmed',
      preferred_slot: 'confirmed',
    },
  };

  // 1a. Semantic interpreter mislabels a correction + "Everything else is right" as intent: 'confirmation' and is_correction: false
  const corrRes = applySemanticInterpretation(
    baseConfirmSession,
    business,
    'Actually, please correct my mobile number. The correct number is 9876543210. Everything else is right.',
    makeInterpretation({
      intent: 'confirmation',
      detected_language: 'en',
      field_updates: [
        {
          field_key: 'mobile_number',
          proposed_value: '9876543210',
          evidence_text: '9876543210',
          is_correction: false,
          skip_requested: false,
        },
      ],
    }),
    nextReqId
  );
  assert.equal(corrRes.createdOrUpdatedRequest, null);
  assert.equal(corrRes.session.state, 'awaiting_confirmation');
  assert.equal(corrRes.session.collectedData.mobile_number, '9876543210');
  assert.equal(corrRes.session.fieldStates?.mobile_number, 'validated');
  assert.match(
    corrRes.session.messages[corrRes.session.messages.length - 1]?.content || '',
    /9 8 7 6 5 4 3 2 1 0/
  );

  // 1b. "Everything else is right." alone must NOT submit even if LLM returns intent: 'confirmation'
  const nonConfirm = applySemanticInterpretation(
    corrRes.session,
    business,
    'Everything else is right.',
    makeInterpretation({ intent: 'confirmation', detected_language: 'en' }),
    nextReqId
  );
  assert.equal(nonConfirm.createdOrUpdatedRequest, null);
  assert.equal(nonConfirm.session.state, 'awaiting_confirmation');

  // 1c. Correction cue with no usable field_updates asks clarification and preserves draft
  const emptyCorr = applySemanticInterpretation(
    corrRes.session,
    business,
    'Please change my mobile number',
    makeInterpretation({ intent: 'confirmation', detected_language: 'en', field_updates: [] }),
    nextReqId
  );
  assert.equal(emptyCorr.createdOrUpdatedRequest, null);
  assert.equal(emptyCorr.session.state, 'awaiting_confirmation');
  assert.equal(
    emptyCorr.session.messages[emptyCorr.session.messages.length - 1]?.metadata?.intent,
    'clarification_needed'
  );

  // 1d. FAQ during awaiting_confirmation answers FAQ without submitting even if LLM says confirmation
  const faqDuringConfirm = applySemanticInterpretation(
    corrRes.session,
    business,
    'By the way, is parking available?',
    makeInterpretation({ intent: 'faq', matched_faq_id: 'faq_parking' }),
    nextReqId
  );
  assert.equal(faqDuringConfirm.createdOrUpdatedRequest, null);
  assert.equal(faqDuringConfirm.session.state, 'awaiting_confirmation');
  assert.match(
    faqDuringConfirm.session.messages[faqDuringConfirm.session.messages.length - 1]?.content || '',
    /parking/i
  );

  // 1e. Separate explicit confirmation submits once with corrected phone, and re-confirming submitted state cannot duplicate
  const submitted = applySemanticInterpretation(
    corrRes.session,
    business,
    'Yes, please submit the request',
    makeInterpretation({ intent: 'confirmation', detected_language: 'en' }),
    nextReqId
  );
  assert.equal(submitted.session.state, 'submitted');
  assert.ok(submitted.createdOrUpdatedRequest);
  assert.equal(submitted.createdOrUpdatedRequest.customerPhone, '9876543210');

  const dupGuard = applySemanticInterpretation(
    submitted.session,
    business,
    'Yes, confirm again',
    makeInterpretation({ intent: 'confirmation', detected_language: 'en' }),
    nextReqId,
    { existingLinkedRequest: submitted.createdOrUpdatedRequest }
  );
  assert.equal(dupGuard.createdOrUpdatedRequest, null);
  assert.equal(dupGuard.session.state, 'submitted');

  // 1f. Deterministic path also applies correction instead of submitting on "Actually, please correct my mobile number..."
  const detCorr = processCustomerMessage(
    baseConfirmSession,
    business,
    'Actually, please correct my mobile number. The correct number is 9876543210. Everything else is right.',
    nextReqId
  );
  assert.equal(detCorr.createdOrUpdatedRequest, null);
  assert.equal(detCorr.session.state, 'awaiting_confirmation');
  assert.equal(detCorr.session.collectedData.mobile_number, '9876543210');
});

test('Regression Bug 2: matched_service_id maps to configured service field dynamically (including non-dental business) while preserving ambiguity and validated fields', () => {
  const dentalBiz = createSampleBusinessConfig();

  // 2a. matched_service_id populates service_name even when field_updates omits service_name
  const started = applySemanticInterpretation(
    makeSession('en'),
    dentalBiz,
    'I want to book teeth cleaning for Rohan Kulkarni 9876543210',
    makeInterpretation({
      intent: 'request_creation',
      matched_request_type_id: 'req_appointment',
      matched_service_id: 'srv_scaling',
      field_updates: [
        { field_key: 'patient_name', proposed_value: 'Rohan Kulkarni', evidence_text: 'Rohan Kulkarni', is_correction: false, skip_requested: false },
        { field_key: 'mobile_number', proposed_value: '9876543210', evidence_text: '9876543210', is_correction: false, skip_requested: false },
      ],
    }),
    nextReqId
  );
  assert.equal(started.session.state, 'collecting_fields');
  assert.equal(started.session.collectedData.service_name, 'Teeth Cleaning & Polishing');
  assert.equal(started.session.fieldStates?.service_name, 'validated');
  assert.equal(started.session.pendingFieldKey, 'preferred_date');

  // 2b. Service ambiguity asks for clarification instead of guessing
  const ambiguous = applySemanticInterpretation(
    makeSession('en'),
    dentalBiz,
    'I want to book checkup or root canal',
    makeInterpretation({
      intent: 'clarification_needed',
      service_ambiguity: {
        is_ambiguous: true,
        candidate_service_ids: ['srv_consultation', 'srv_root_canal'],
      },
      needs_clarification: true,
    }),
    nextReqId
  );
  assert.equal(ambiguous.session.collectedData.service_name, undefined);
  assert.deepEqual(
    ambiguous.session.messages[ambiguous.session.messages.length - 1]?.metadata?.candidateServices,
    ['General Dental Consultation', 'Root Canal Assessment']
  );

  // 2c. Completely different non-dental business configuration works dynamically
  const acBusiness: BusinessConfig = {
    id: 'biz_coolbreeze',
    name: 'CoolBreeze AC Care',
    category: 'Home Appliance Service',
    tagline: 'Split & window AC repair',
    description: 'Home AC servicing and gas refilling.',
    address: 'Baner, Pune',
    phone: '+91 98220 11223',
    supportedLanguages: ['en'],
    operatingHours: [{ day: 'Monday', open: '09:00', close: '20:00', closed: false }],
    services: [
      {
        id: 'srv_ac_wash',
        name: 'Foam Jet AC Service',
        description: 'Deep foam jet indoor and outdoor coil wash.',
        duration: '45 mins',
        price: 'Rs. 599',
        keywords: ['foam', 'wash', 'service'],
      },
      {
        id: 'srv_ac_gas',
        name: 'AC Gas Refill',
        description: 'Complete refrigerant top-up and leak check.',
        duration: '60 mins',
        price: 'Rs. 2,200',
        keywords: ['gas', 'refill', 'cooling'],
      },
    ],
    faqs: [],
    requestTypes: [
      {
        id: 'req_ac_booking',
        name: 'Technician Visit',
        description: 'Schedule an AC technician visit.',
        keywords: ['technician', 'ac', 'repair', 'book'],
        confirmationLabel: 'Technician Visit',
        fields: [
          {
            key: 'customer_name',
            label: 'Customer Name',
            type: 'text',
            required: true,
            placeholder: 'Full name',
            options: [],
            promptEn: 'Please tell me your name.',
            promptHi: '',
            promptHinglish: '',
          },
          {
            key: 'chosen_service',
            label: 'AC Service Needed',
            type: 'select',
            required: true,
            placeholder: 'Select service',
            options: ['Foam Jet AC Service', 'AC Gas Refill'],
            promptEn: 'Which AC service do you need?',
            promptHi: '',
            promptHinglish: '',
          },
        ],
      },
    ],
    escalationRules: {
      allowCustomerEscalation: true,
      triggerKeywords: ['human', 'manager'],
      autoEscalateUrgentKeywords: ['spark', 'fire'],
      escalateAfterHours: false,
      callbackSlaText: 'Within 30 minutes',
      escalationMessageEn: 'Team notified.',
      escalationMessageHi: '',
      escalationMessageHinglish: '',
    },
    updatedAt: new Date().toISOString(),
  };

  const acRes = applySemanticInterpretation(
    makeSession('en'),
    acBusiness,
    'Book AC gas refill',
    makeInterpretation({
      intent: 'request_creation',
      matched_request_type_id: 'req_ac_booking',
      matched_service_id: 'srv_ac_gas',
      field_updates: [],
    }),
    nextReqId
  );
  assert.equal(acRes.session.activeRequestTypeId, 'req_ac_booking');
  assert.equal(acRes.session.collectedData.chosen_service, 'AC Gas Refill');
  assert.equal(acRes.session.pendingFieldKey, 'customer_name');
});

test('Regression Bug 3: Pending select field deterministic fallback handles spoken ASR variants (including Marathi) and rejects invalid options without consuming FAQs', () => {
  const business = createSampleBusinessConfig();
  const baseSlotSession = makeSessionAtField('en', 'preferred_slot', {
    patient_name: 'Rohan Kulkarni',
    mobile_number: '9876543210',
    service_name: 'Teeth Cleaning & Polishing',
    preferred_date: 'Tomorrow',
  });

  // Spoken/ASR variants when interpreter returns empty field_updates
  for (const [utterance, lang] of [
    ['Evening.', 'en'],
    ['in the evening', 'en'],
    ['Shaam', 'hinglish'],
    ['संध्याकाळी', 'mr'],
  ] as const) {
    const res = applySemanticInterpretation(
      { ...baseSlotSession, language: lang },
      business,
      utterance,
      makeInterpretation({ intent: 'provide_fields', detected_language: lang, field_updates: [] }),
      nextReqId
    );
    assert.equal(
      res.session.collectedData.preferred_slot,
      'Evening (4:30 PM - 8:00 PM)',
      `Pending preferred_slot "${utterance}" should normalize cleanly`
    );
    assert.equal(res.session.pendingFieldKey, 'symptoms_notes');
  }

  // Pending first_visit Yes/No variants
  const baseFirstVisitSession = makeSessionAtField(
    'en',
    'first_visit',
    {
      patient_name: 'Rohan Kulkarni',
      mobile_number: '9876543210',
      service_name: 'Teeth Cleaning & Polishing',
      preferred_date: 'Tomorrow',
      preferred_slot: 'Evening (4:30 PM - 8:00 PM)',
    },
    ['symptoms_notes']
  );

  for (const [utterance, expected] of [
    ['No.', 'No'],
    ['Yes.', 'Yes'],
  ] as const) {
    const res = applySemanticInterpretation(
      baseFirstVisitSession,
      business,
      utterance,
      makeInterpretation({ intent: 'provide_fields', detected_language: 'en', field_updates: [] }),
      nextReqId
    );
    assert.equal(res.session.collectedData.first_visit, expected);
    assert.equal(res.session.state, 'awaiting_confirmation');
  }

  // Invalid select option gives helpful option error
  const invalidSlot = applySemanticInterpretation(
    baseSlotSession,
    business,
    'Midnight',
    makeInterpretation({ intent: 'provide_fields', detected_language: 'en', field_updates: [] }),
    nextReqId
  );
  assert.equal(invalidSlot.session.collectedData.preferred_slot, undefined);
  assert.equal(invalidSlot.session.pendingFieldKey, 'preferred_slot');
  assert.match(
    invalidSlot.session.messages[invalidSlot.session.messages.length - 1]?.content || '',
    /available options/i
  );

  // Side FAQ is NOT consumed as a pending select answer
  const faqSlot = applySemanticInterpretation(
    baseSlotSession,
    business,
    'Is parking available?',
    makeInterpretation({ intent: 'faq', matched_faq_id: 'faq_parking' }),
    nextReqId
  );
  assert.equal(faqSlot.session.collectedData.preferred_slot, undefined);
  assert.equal(faqSlot.session.pendingFieldKey, 'preferred_slot');
  assert.match(
    faqSlot.session.messages[faqSlot.session.messages.length - 1]?.content || '',
    /parking/i
  );
});

test('Regression Bug 4: Grounding guards reject LLM-hallucinated optional/other fields not present in utterance', () => {
  const business = createSampleBusinessConfig();
  const fixedNow = new Date('2026-12-13T06:00:00.000Z');

  // Exact scenario: LLM hallucinates first_visit: "No" with evidence_text: "No" on "My name is Rohan Kulkarni..."
  const res = applySemanticInterpretation(
    makeSession('en'),
    business,
    'My name is Rohan Kulkarni, mobile 9876543210, appointment for Teeth Cleaning tomorrow evening',
    makeInterpretation({
      intent: 'request_creation',
      matched_request_type_id: 'req_appointment',
      matched_service_id: 'srv_scaling',
      field_updates: [
        { field_key: 'patient_name', proposed_value: 'Rohan Kulkarni', evidence_text: 'Rohan Kulkarni', is_correction: false, skip_requested: false },
        { field_key: 'mobile_number', proposed_value: '9876543210', evidence_text: '9876543210', is_correction: false, skip_requested: false },
        { field_key: 'service_name', proposed_value: 'Teeth Cleaning & Polishing', evidence_text: 'Teeth Cleaning', is_correction: false, skip_requested: false },
        { field_key: 'preferred_date', proposed_value: 'Tomorrow', evidence_text: 'tomorrow', is_correction: false, skip_requested: false },
        { field_key: 'preferred_slot', proposed_value: 'Evening (4:30 PM - 8:00 PM)', evidence_text: 'evening', is_correction: false, skip_requested: false },
        { field_key: 'first_visit', proposed_value: 'No', evidence_text: 'No', is_correction: false, skip_requested: false },
      ],
    }),
    nextReqId,
    { now: fixedNow }
  );

  assert.equal(res.session.collectedData.patient_name, 'Rohan Kulkarni');
  assert.equal(res.session.collectedData.mobile_number, '9876543210');
  assert.equal(res.session.collectedData.service_name, 'Teeth Cleaning & Polishing');
  assert.equal(res.session.collectedData.preferred_date, 'Tomorrow');
  assert.equal(res.session.collectedData.preferred_slot, 'Evening (4:30 PM - 8:00 PM)');
  // Hallucinated optional field MUST be rejected
  assert.equal(res.session.collectedData.first_visit, undefined);
  assert.equal(res.session.fieldStates?.first_visit, 'missing');
  assert.equal(res.session.pendingFieldKey, 'symptoms_notes');

  // Ungrounded phone number not in rawText is also rejected
  const ungroundedPhone = applySemanticInterpretation(
    makeSessionAtField('en', 'mobile_number', { patient_name: 'Rohan Kulkarni' }),
    business,
    'Wait a second please',
    makeInterpretation({
      intent: 'provide_fields',
      field_updates: [
        {
          field_key: 'mobile_number',
          proposed_value: '9999999999',
          evidence_text: '9999999999',
          is_correction: false,
          skip_requested: false,
        },
      ],
    }),
    nextReqId,
    { now: fixedNow }
  );
  assert.equal(ungroundedPhone.session.collectedData.mobile_number, undefined);
});

test('Regression Bug 5: IST calendar date validation rejects past dates, invalid dates, and weekday mismatches, and resolves month/year rollovers', () => {
  const business = createSampleBusinessConfig();
  const dec13Now = new Date('2026-12-13T06:00:00.000Z'); // 2026-12-13 IST (Sunday)
  assert.equal(getIndiaCalendarDate(dec13Now).iso, '2026-12-13');

  // Month/year rollover checks
  assert.equal(resolveRelativeDateToIso('Tomorrow', new Date('2026-12-31T06:00:00.000Z')), '2027-01-01');
  assert.equal(resolveRelativeDateToIso('Tomorrow', new Date('2026-02-28T06:00:00.000Z')), '2026-03-01');
  assert.equal(validateAndNormalizeDateValue('Tomorrow', 'en', new Date('2026-12-31T06:00:00.000Z')).ok, true);

  const dateSession = makeSessionAtField('en', 'preferred_date', {
    patient_name: 'Rohan Kulkarni',
    mobile_number: '9876543210',
    service_name: 'Teeth Cleaning & Polishing',
  });

  // Past date rejected on semantic path
  const pastRes = applySemanticInterpretation(
    dateSession,
    business,
    'Friday, 11 December 2026',
    makeInterpretation({
      intent: 'provide_fields',
      field_updates: [
        {
          field_key: 'preferred_date',
          proposed_value: 'Friday, 11 December 2026',
          evidence_text: 'Friday, 11 December 2026',
          is_correction: false,
          skip_requested: false,
        },
      ],
    }),
    nextReqId,
    { now: dec13Now }
  );
  assert.equal(pastRes.session.collectedData.preferred_date, undefined);
  assert.equal(pastRes.session.pendingFieldKey, 'preferred_date');
  assert.match(
    pastRes.session.messages[pastRes.session.messages.length - 1]?.content || '',
    /already passed|future date/i
  );

  // Impossible calendar date rejected
  const invalidCalRes = processCustomerMessage(dateSession, business, '31 February 2027', nextReqId, { now: dec13Now });
  assert.equal(invalidCalRes.session.collectedData.preferred_date, undefined);
  assert.match(
    invalidCalRes.session.messages[invalidCalRes.session.messages.length - 1]?.content || '',
    /calendar date does not appear to be valid/i
  );

  // Weekday mismatch rejected with correct weekday hint (Dec 18, 2026 is Friday, not Wednesday)
  const mismatchRes = applySemanticInterpretation(
    dateSession,
    business,
    'Wednesday, 18 December 2026',
    makeInterpretation({
      intent: 'provide_fields',
      field_updates: [
        {
          field_key: 'preferred_date',
          proposed_value: 'Wednesday, 18 December 2026',
          evidence_text: 'Wednesday, 18 December 2026',
          is_correction: false,
          skip_requested: false,
        },
      ],
    }),
    nextReqId,
    { now: dec13Now }
  );
  assert.equal(mismatchRes.session.collectedData.preferred_date, undefined);
  assert.match(
    mismatchRes.session.messages[mismatchRes.session.messages.length - 1]?.content || '',
    /Friday/i
  );

  // Valid future date accepted
  const validFuture = applySemanticInterpretation(
    dateSession,
    business,
    '18 December 2026',
    makeInterpretation({
      intent: 'provide_fields',
      field_updates: [
        {
          field_key: 'preferred_date',
          proposed_value: '18 December 2026',
          evidence_text: '18 December 2026',
          is_correction: false,
          skip_requested: false,
        },
      ],
    }),
    nextReqId,
    { now: dec13Now }
  );
  assert.equal(validFuture.session.collectedData.preferred_date, '18 December 2026');
  assert.equal(validFuture.session.pendingFieldKey, 'preferred_slot');

  // Marathi past date returns Marathi error
  const mrPast = processCustomerMessage(
    makeSessionAtField('mr', 'preferred_date', {
      patient_name: 'स्नेहा जोशी',
      mobile_number: '9876543210',
      service_name: 'Teeth Cleaning & Polishing',
    }),
    business,
    '11 December 2026',
    nextReqId,
    { now: dec13Now }
  );
  assert.equal(mrPast.session.collectedData.preferred_date, undefined);
  assert.match(
    mrPast.session.messages[mrPast.session.messages.length - 1]?.content || '',
    /निघून गेली आहे/
  );
});

