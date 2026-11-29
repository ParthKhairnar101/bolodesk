import assert from 'node:assert/strict';
import test from 'node:test';
import { createSampleBusinessConfig } from './db.ts';
import type { ConversationSession, SupportedLanguage } from './types.ts';
import {
  createInitialGreeting,
  createLanguageSwitchMessage,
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
