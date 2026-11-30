import assert from 'node:assert/strict';
import test from 'node:test';
import { createSampleBusinessConfig } from './db.ts';
import type { ConversationSession, ServiceRequestRecord, SupportedLanguage } from './types.ts';
import {
  createInitialGreeting,
  createLanguageSwitchMessage,
  escalateConversationSession,
  extractPhone,
  normalizeDateAnswer,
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
    const res = processCustomerMessage(dateSession, business, input, nextReqId);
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
