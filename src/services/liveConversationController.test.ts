import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  BusinessConfig,
  ConversationSession,
  ServiceRequestRecord,
} from '../types.ts';
import {
  AutoplayBlockedError,
  createLiveConversationController,
  resolveVadLanguageHint,
  type CreateVadHandlers,
  type LiveConversationSnapshot,
  type VadControllerInstance,
} from './liveConversationController.ts';

function makeBusiness(): BusinessConfig {
  return {
    id: 'biz_1',
    name: 'Arogya Care Dental & Diagnostics',
    category: 'Dental Clinic',
    tagline: 'Trusted care',
    description: 'Dental clinic',
    address: 'Baner, Pune',
    phone: '+91 98200 11223',
    supportedLanguages: ['en', 'hi', 'hinglish', 'mr'],
    operatingHours: [],
    services: [],
    faqs: [],
    requestTypes: [
      {
        id: 'appointment_booking',
        name: 'Appointment Booking',
        description: 'Book an appointment',
        keywords: ['appointment', 'book'],
        confirmationLabel: 'Confirm Appointment',
        fields: [
          {
            key: 'patient_name',
            label: 'Patient Name',
            type: 'text',
            required: true,
            placeholder: '',
            options: [],
            promptEn: 'Your name?',
            promptHi: 'आपका नाम?',
            promptHinglish: 'Aapka naam?',
          },
        ],
      },
    ],
    escalationRules: {
      allowCustomerEscalation: true,
      triggerKeywords: [],
      autoEscalateUrgentKeywords: [],
      escalateAfterHours: false,
      callbackSlaText: '15 mins',
      escalationMessageEn: 'Callback arranged.',
      escalationMessageHi: 'कॉल किया जाएगा।',
      escalationMessageHinglish: 'Callback hoga.',
    },
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeSession(overrides: Partial<ConversationSession> = {}): ConversationSession {
  return {
    id: 'conv_live_1',
    businessId: 'biz_1',
    language: 'en',
    state: 'idle',
    activeRequestTypeId: null,
    collectedData: {},
    pendingFieldKey: null,
    askedOptionalKeys: [],
    messages: [
      {
        id: 'msg_greet_1',
        role: 'assistant',
        content: 'Welcome to Arogya Care Dental & Diagnostics. How can I help you?',
        language: 'en',
        timestamp: '2026-01-01T00:00:00.000Z',
      },
    ],
    linkedRequestId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeSpeechAudio(seconds = 0.8): Float32Array {
  const len = Math.round(16000 * seconds);
  const arr = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    arr[i] = 0.3 * Math.sin((2 * Math.PI * 300 * i) / 16000);
  }
  return arr;
}

test('Live conversation plays greeting once, pauses VAD during STT/thinking/TTS, and resumes listening after playback', async () => {
  const events: string[] = [];
  const statuses: string[] = [];
  let vadHandlers!: CreateVadHandlers;
  let vadRunning = false;
  let vadDestroyed = false;

  const business = makeBusiness();
  const initialSession = makeSession();
  let currentSession = initialSession;

  const controller = createLiveConversationController<{ id: string }>({
    playedMessageIds: new Set(),
    greetingHandledSessions: new Set(),
    unlockAudio: () => events.push('unlock_audio'),
    requestMicrophone: async () => {
      events.push('mic_requested');
      return { id: 'stream_1' };
    },
    releaseMicrophone: (s) => events.push(`mic_released:${s.id}`),
    createVad: async (handlers) => {
      vadHandlers = handlers;
      events.push('vad_created');
      const vad: VadControllerInstance = {
        start: async () => {
          vadRunning = true;
          events.push('vad_start');
        },
        pause: async () => {
          if (vadRunning) {
            vadRunning = false;
            events.push('vad_pause');
          }
        },
        destroy: async () => {
          vadDestroyed = true;
          vadRunning = false;
          events.push('vad_destroy');
        },
      };
      return vad;
    },
    transcribeAudio: async (wavBlob, hint) => {
      assert.equal(vadRunning, false, 'VAD must be paused during transcription');
      assert.equal(wavBlob.type, 'audio/wav');
      const header = new DataView(await wavBlob.arrayBuffer());
      assert.equal(header.getUint32(24, true), 16000);
      assert.equal(header.getUint16(22, true), 1);
      events.push(`transcribe:${hint}`);
      return {
        transcript: 'I want to book an appointment',
        detectedLanguage: 'en',
        sarvamLanguageCode: 'en-IN',
        durationSeconds: 0.8,
        modeUsed: 'transcribe',
      };
    },
    sendMessage: async (_convId, transcript) => {
      assert.equal(vadRunning, false, 'VAD must be paused during message handling');
      events.push(`send:${transcript}`);
      const updated = makeSession({
        state: 'collecting_fields',
        activeRequestTypeId: 'appointment_booking',
        collectedData: {},
        pendingFieldKey: 'patient_name',
        messages: [
          ...currentSession.messages,
          {
            id: 'msg_u1',
            role: 'customer',
            content: transcript,
            language: 'en',
            timestamp: '2026-01-01T00:00:05.000Z',
          },
          {
            id: 'msg_a2',
            role: 'assistant',
            content: 'Sure, may I have your full name?',
            language: 'en',
            timestamp: '2026-01-01T00:00:06.000Z',
          },
        ],
      });
      return { session: updated, request: null };
    },
    playMessage: async (msg) => {
      assert.equal(vadRunning, false, 'VAD must NEVER listen while assistant speaks');
      events.push(`play_start:${msg.id}`);
      // Any speech start during playback must be ignored
      vadHandlers?.onSpeechStart?.();
      events.push(`play_end:${msg.id}`);
    },
    onStateChange: (snap: LiveConversationSnapshot) => {
      statuses.push(snap.status);
    },
    onSessionUpdate: (s) => {
      currentSession = s;
      events.push(`session_update:${s.state}`);
    },
  });

  await controller.start(initialSession, business);
  assert.equal(vadRunning, true);
  assert.equal(controller.getSnapshot().status, 'listening');

  // Customer speaks and finishes turn
  vadHandlers.onSpeechStart();
  assert.equal(controller.getSnapshot().status, 'customer_speaking');
  vadHandlers.onSpeechEnd(makeSpeechAudio(0.8));

  // Wait for async turn pipeline to settle
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(vadRunning, true);
  assert.equal(controller.getSnapshot().status, 'listening');
  assert.deepEqual(events, [
    'unlock_audio',
    'mic_requested',
    // VAD instance is now prepared concurrently with greeting playback (startOnLoad:false
    // keeps it inert); activation still happens strictly after the greeting finishes.
    'vad_created',
    'play_start:msg_greet_1',
    'play_end:msg_greet_1',
    'vad_start',
    'vad_pause',
    'transcribe:en',
    'send:I want to book an appointment',
    'session_update:collecting_fields',
    'play_start:msg_a2',
    'play_end:msg_a2',
    'vad_start',
  ]);
  assert.deepEqual(statuses, [
    'starting',
    'assistant_speaking',
    'listening',
    'customer_speaking',
    'transcribing',
    'thinking',
    'assistant_speaking',
    'listening',
  ]);

  await controller.stop();
  assert.equal(vadDestroyed, true);
  assert.equal(controller.getSnapshot().status, 'idle');
});

test('Empty speech, misfire, silent audio, oversized segment, and empty STT safely resume listening without corrupting draft', async () => {
  let vadHandlers!: CreateVadHandlers;
  let transcribeCalls = 0;
  let sendCalls = 0;
  let sttResult = '';

  const business = makeBusiness();
  const session = makeSession({
    state: 'collecting_fields',
    activeRequestTypeId: 'appointment_booking',
    collectedData: { patient_name: 'Riya Sharma' },
  });

  const controller = createLiveConversationController({
    playedMessageIds: new Set(['msg_greet_1']),
    greetingHandledSessions: new Set([session.id]),
    requestMicrophone: async () => ({}),
    createVad: async (handlers) => {
      vadHandlers = handlers;
      return {
        start: async () => {},
        pause: async () => {},
        destroy: async () => {},
      };
    },
    transcribeAudio: async () => {
      transcribeCalls += 1;
      return {
        transcript: sttResult,
        detectedLanguage: 'en',
        sarvamLanguageCode: 'en-IN',
        durationSeconds: 0.6,
        modeUsed: 'transcribe',
      };
    },
    sendMessage: async () => {
      sendCalls += 1;
      return { session, request: null };
    },
    playMessage: async () => {},
    onStateChange: () => {},
    onSessionUpdate: () => {},
  });

  await controller.start(session, business);
  assert.equal(controller.getSnapshot().status, 'listening');

  // 1. Misfire returns cleanly to listening
  vadHandlers.onSpeechStart();
  assert.equal(controller.getSnapshot().status, 'customer_speaking');
  vadHandlers.onVADMisfire();
  assert.equal(controller.getSnapshot().status, 'listening');

  // 2. Empty and silent segments do not invoke STT
  vadHandlers.onSpeechEnd(new Float32Array(0));
  await new Promise((r) => setTimeout(r, 10));
  vadHandlers.onSpeechEnd(new Float32Array(16000));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(transcribeCalls, 0);
  assert.equal(controller.getSnapshot().status, 'listening');

  // 3. Oversized segment sets notice cleanly and keeps listening
  vadHandlers.onSpeechEnd(makeSpeechAudio(30));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(transcribeCalls, 0);
  assert.match(controller.getSnapshot().notice || '', /limit/);
  assert.equal(controller.getSnapshot().status, 'listening');

  // 4. Blank STT transcript does not submit to workflow
  sttResult = '   ';
  vadHandlers.onSpeechEnd(makeSpeechAudio(0.6));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(transcribeCalls, 1);
  assert.equal(sendCalls, 0);
  assert.equal(controller.getSnapshot().status, 'listening');

  await controller.destroy();
});

test('API/interpreter failures preserve draft state, autoplay block provides recovery, and confirmation gate stops VAD only after submission', async () => {
  let vadHandlers!: CreateVadHandlers;
  let vadDestroyed = false;
  let blockNextPlay = true;
  let failNextSend = true;
  let activeSession = makeSession({
    state: 'collecting_fields',
    activeRequestTypeId: 'appointment_booking',
    collectedData: { patient_name: 'Ravi Verma' },
  });

  const controller = createLiveConversationController({
    playedMessageIds: new Set(['msg_greet_1']),
    greetingHandledSessions: new Set([activeSession.id]),
    requestMicrophone: async () => ({}),
    createVad: async (handlers) => {
      vadHandlers = handlers;
      return {
        start: async () => {},
        pause: async () => {},
        destroy: async () => {
          vadDestroyed = true;
        },
      };
    },
    transcribeAudio: async () => ({
      transcript: 'confirm',
      detectedLanguage: 'en',
      sarvamLanguageCode: 'en-IN',
      durationSeconds: 0.7,
      modeUsed: 'transcribe',
    }),
    sendMessage: async () => {
      if (failNextSend) {
        failNextSend = false;
        throw new Error('Could not understand detail. Please rephrase.');
      }
      // First valid turn transitions to awaiting_confirmation (NOT submitted!)
      if (activeSession.state === 'collecting_fields') {
        activeSession = makeSession({
          state: 'awaiting_confirmation',
          activeRequestTypeId: 'appointment_booking',
          collectedData: { patient_name: 'Ravi Verma' },
          messages: [
            ...activeSession.messages,
            {
              id: 'msg_confirm_prompt',
              role: 'assistant',
              content: 'Please confirm your details.',
              language: 'en',
              timestamp: '2026-01-01T00:00:07.000Z',
            },
          ],
        });
        return { session: activeSession, request: null };
      }
      // Explicit second turn confirms submission
      activeSession = makeSession({
        state: 'submitted',
        activeRequestTypeId: 'appointment_booking',
        collectedData: { patient_name: 'Ravi Verma' },
        linkedRequestId: 'REQ-999',
        messages: [
          ...activeSession.messages,
          {
            id: 'msg_submitted',
            role: 'assistant',
            content: 'Submitted REQ-999.',
            language: 'en',
            timestamp: '2026-01-01T00:00:09.000Z',
          },
        ],
      });
      const req: ServiceRequestRecord = {
        id: 'REQ-999',
        businessId: 'biz_1',
        conversationId: activeSession.id,
        requestTypeId: 'appointment_booking',
        requestTypeName: 'Appointment Booking',
        customerName: 'Ravi Verma',
        customerPhone: '9587643210',
        language: 'en',
        status: 'pending',
        escalationReason: null,
        ownerNote: null,
        fields: { patient_name: 'Ravi Verma' },
        transcript: activeSession.messages,
        timeline: [],
        createdAt: '2026-01-01T00:00:09.000Z',
        updatedAt: '2026-01-01T00:00:09.000Z',
      };
      return { session: activeSession, request: req };
    },
    playMessage: async () => {
      if (blockNextPlay) {
        blockNextPlay = false;
        throw new AutoplayBlockedError();
      }
    },
    onStateChange: () => {},
    onSessionUpdate: (s) => {
      activeSession = s;
    },
  });

  await controller.start(activeSession, makeBusiness());

  // 1. sendMessage error preserves draft & resumes listening
  vadHandlers.onSpeechEnd(makeSpeechAudio(0.7));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(activeSession.collectedData.patient_name, 'Ravi Verma');
  assert.match(controller.getSnapshot().error || '', /rephrase/);
  assert.equal(controller.getSnapshot().status, 'listening');

  // 2. Reaching awaiting_confirmation requires explicit confirmation & handles autoplay block
  vadHandlers.onSpeechEnd(makeSpeechAudio(0.7));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(activeSession.state, 'awaiting_confirmation');
  assert.equal(controller.getSnapshot().status, 'paused');
  assert.equal(controller.getSnapshot().autoplayBlockedMessage?.id, 'msg_confirm_prompt');

  // User taps Play & Resume recovery control -> plays prompt and resumes listening
  await controller.resume();
  assert.equal(controller.getSnapshot().autoplayBlockedMessage, null);
  assert.equal(controller.getSnapshot().status, 'listening');
  assert.equal(vadDestroyed, false);

  // 3. Explicit confirmation transitions to submitted and automatically shuts down VAD
  vadHandlers.onSpeechEnd(makeSpeechAudio(0.7));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(activeSession.state, 'submitted');
  assert.equal(vadDestroyed, true);
  assert.equal(controller.getSnapshot().status, 'idle');
});

test('Duplicate onSpeechEnd suppression and session change / unmount cleanup prevent stale callbacks and handle MicVAD destroy errors', async () => {
  let vadHandlers!: CreateVadHandlers;
  let resolveTranscribe!: () => void;
  let transcribeCount = 0;
  let sendCount = 0;
  let releasedMic = false;

  const sessionA = makeSession({ id: 'conv_A' });
  const sessionB = makeSession({ id: 'conv_B' });

  const controller = createLiveConversationController<{ id: string }>({
    playedMessageIds: new Set(['msg_greet_1']),
    greetingHandledSessions: new Set(['conv_A']),
    requestMicrophone: async () => ({ id: 'stream_A' }),
    releaseMicrophone: () => {
      releasedMic = true;
    },
    createVad: async (handlers) => {
      vadHandlers = handlers;
      return {
        start: async () => {},
        pause: async () => {},
        destroy: async () => {
          throw new Error('MicVAD has null stream, audio context, or processor adapter');
        },
      };
    },
    transcribeAudio: async () => {
      transcribeCount += 1;
      await new Promise<void>((r) => {
        resolveTranscribe = r;
      });
      return {
        transcript: 'Late result',
        detectedLanguage: 'en',
        sarvamLanguageCode: 'en-IN',
        durationSeconds: 0.7,
        modeUsed: 'transcribe',
      };
    },
    sendMessage: async () => {
      sendCount += 1;
      return { session: sessionA, request: null };
    },
    playMessage: async () => {},
    onStateChange: () => {},
    onSessionUpdate: () => {},
  });

  await controller.start(sessionA, makeBusiness());

  // Trigger duplicate onSpeechEnd calls back-to-back
  vadHandlers.onSpeechEnd(makeSpeechAudio(0.7));
  vadHandlers.onSpeechEnd(makeSpeechAudio(0.7));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(transcribeCount, 1);

  // Switch conversation (Reset Chat) mid-turn while transcribeAudio is still pending
  await controller.updateSessionContext(sessionB, makeBusiness());
  assert.equal(controller.getSnapshot().status, 'idle');

  // Late transcribe resolution must be ignored cleanly
  resolveTranscribe();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(sendCount, 0);
  assert.equal(releasedMic, true);
  assert.equal(controller.getSnapshot().status, 'idle');

  await controller.destroy();
});

test('resolveVadLanguageHint honors explicit en, hi, hinglish, and mr selections with clean fallback', () => {
  assert.equal(resolveVadLanguageHint('en', ['en', 'hi', 'hinglish', 'mr']), 'en');
  assert.equal(resolveVadLanguageHint('hi', ['en', 'hi', 'hinglish', 'mr']), 'hi');
  assert.equal(resolveVadLanguageHint('hinglish', ['en', 'hi', 'hinglish', 'mr']), 'hinglish');
  assert.equal(resolveVadLanguageHint('mr', ['en', 'hi', 'hinglish', 'mr']), 'mr');
  assert.equal(resolveVadLanguageHint('mr', ['en', 'hi']), 'en');
});

test('Immediate live language switch pauses VAD, switches language, plays acknowledgement, resumes VAD, and updates STT hint', async () => {
  const events: string[] = [];
  let vadHandlers!: CreateVadHandlers;
  let vadRunning = false;

  const business = makeBusiness();
  let currentSession = makeSession({ language: 'en' });

  const controller = createLiveConversationController<{ id: string }>({
    playedMessageIds: new Set(['msg_greet_1']),
    greetingHandledSessions: new Set([currentSession.id]),
    requestMicrophone: async () => ({ id: 'mic_1' }),
    createVad: async (handlers) => {
      vadHandlers = handlers;
      return {
        start: async () => {
          vadRunning = true;
          events.push('vad_start');
        },
        pause: async () => {
          if (vadRunning) {
            vadRunning = false;
            events.push('vad_pause');
          }
        },
        destroy: async () => {
          vadRunning = false;
        },
      };
    },
    transcribeAudio: async (_blob, hint) => {
      events.push(`transcribe:${hint}`);
      return {
        transcript: 'मला अपॉइंटमेंट हवी आहे',
        detectedLanguage: 'mr',
        sarvamLanguageCode: 'mr-IN',
        durationSeconds: 0.8,
        modeUsed: 'transcribe',
      };
    },
    sendMessage: async (_id, text) => {
      events.push(`send:${text}`);
      const nextSession = makeSession({
        ...currentSession,
        language: 'mr',
        messages: [
          ...currentSession.messages,
          { id: 'msg_u1', role: 'customer', content: text, language: 'mr', timestamp: '2026-01-01T00:00:05.000Z' },
          { id: 'msg_a3', role: 'assistant', content: 'नक्की, नाव सांगा.', language: 'mr', timestamp: '2026-01-01T00:00:06.000Z' },
        ],
      });
      return { session: nextSession, request: null };
    },
    switchLanguage: async (_id, lang) => {
      assert.equal(vadRunning, false, 'VAD must be paused during language switch');
      events.push(`switch:${lang}`);
      const nextSession = makeSession({
        ...currentSession,
        language: lang,
        messages: [
          ...currentSession.messages,
          {
            id: `msg_sw_${lang}`,
            role: 'assistant',
            content: 'ठीक आहे, आता आपण मराठीत बोलूया.',
            language: lang,
            timestamp: '2026-01-01T00:00:02.000Z',
          },
        ],
      });
      return { session: nextSession };
    },
    playMessage: async (msg) => {
      assert.equal(vadRunning, false, 'VAD must stay paused during switch acknowledgement playback');
      events.push(`play:${msg.id}:${msg.language}`);
    },
    onStateChange: () => {},
    onSessionUpdate: (s) => {
      currentSession = s;
    },
  });

  await controller.start(currentSession, business);
  assert.equal(controller.getSnapshot().status, 'listening');

  await controller.requestLanguageSwitch('mr');
  assert.equal(currentSession.language, 'mr');
  assert.equal(controller.getSnapshot().status, 'listening');
  assert.equal(vadRunning, true);

  // Next speech turn passes 'mr' hint cleanly
  vadHandlers.onSpeechEnd(makeSpeechAudio(0.8));
  await new Promise((r) => setTimeout(r, 25));

  assert.deepEqual(events, [
    'vad_start',
    'vad_pause',
    'switch:mr',
    'play:msg_sw_mr:mr',
    'vad_start',
    'vad_pause',
    'transcribe:mr',
    'send:मला अपॉइंटमेंट हवी आहे',
    'play:msg_a3:mr',
    'vad_start',
  ]);

  await controller.destroy();
});

test('Queued mid-turn and chained language switches settle safely without letting older turn overwrite target language', async () => {
  const events: string[] = [];
  let vadHandlers!: CreateVadHandlers;
  let resolveTranscribe!: () => void;

  const business = makeBusiness();
  let currentSession = makeSession({ language: 'en' });

  const controller = createLiveConversationController<{ id: string }>({
    playedMessageIds: new Set(['msg_greet_1']),
    greetingHandledSessions: new Set([currentSession.id]),
    requestMicrophone: async () => ({ id: 'mic_2' }),
    createVad: async (handlers) => {
      vadHandlers = handlers;
      return {
        start: async () => {
          events.push('vad_start');
        },
        pause: async () => {
          events.push('vad_pause');
        },
        destroy: async () => {},
      };
    },
    transcribeAudio: async (_blob, hint) => {
      events.push(`transcribe_start:${hint}`);
      await new Promise<void>((r) => {
        resolveTranscribe = r;
      });
      return {
        transcript: 'Hello there',
        detectedLanguage: 'en',
        sarvamLanguageCode: 'en-IN',
        durationSeconds: 0.7,
        modeUsed: 'transcribe',
      };
    },
    sendMessage: async (_id, text) => {
      events.push(`send:${text}`);
      // Older response arrives with language 'en'
      const nextSession = makeSession({
        ...currentSession,
        language: 'en',
        messages: [
          ...currentSession.messages,
          { id: 'msg_u_old', role: 'customer', content: text, language: 'en', timestamp: '2026-01-01T00:00:05.000Z' },
          { id: 'msg_a_old', role: 'assistant', content: 'Old English reply', language: 'en', timestamp: '2026-01-01T00:00:06.000Z' },
        ],
      });
      return { session: nextSession, request: null };
    },
    switchLanguage: async (_id, lang) => {
      events.push(`switch:${lang}`);
      const nextSession = makeSession({
        ...currentSession,
        language: lang,
        messages: [
          ...currentSession.messages,
          {
            id: `msg_sw_${lang}`,
            role: 'assistant',
            content: `Switched to ${lang}`,
            language: lang,
            timestamp: '2026-01-01T00:00:08.000Z',
          },
        ],
      });
      return { session: nextSession };
    },
    playMessage: async (msg) => {
      events.push(`play:${msg.id}`);
    },
    onStateChange: () => {},
    onSessionUpdate: (s) => {
      currentSession = s;
    },
  });

  await controller.start(currentSession, business);
  vadHandlers.onSpeechEnd(makeSpeechAudio(0.7));
  await new Promise((r) => setTimeout(r, 10));

  // While transcribing in flight, tap Hindi then rapidly tap Marathi before turn resolves
  await controller.requestLanguageSwitch('hi');
  assert.equal(controller.getSnapshot().pendingLanguageSwitch, 'hi');
  await controller.requestLanguageSwitch('mr');
  assert.equal(controller.getSnapshot().pendingLanguageSwitch, 'mr');

  // Resolve active turn
  resolveTranscribe();
  await new Promise((r) => setTimeout(r, 35));

  assert.equal(currentSession.language, 'mr');
  assert.equal(controller.getSnapshot().pendingLanguageSwitch, null);
  assert.equal(controller.getSnapshot().status, 'listening');
  // Older English reply playback was skipped because switch to Marathi was queued, and latest switch ('mr') won
  assert.deepEqual(events, [
    'vad_start',
    'vad_pause',
    'transcribe_start:en',
    'send:Hello there',
    'vad_pause',
    'switch:mr',
    'play:msg_sw_mr',
    'vad_start',
  ]);

  await controller.destroy();
});

test('VAD is prepared concurrently with greeting playback and activated only after it finishes, reusing one mic stream', async () => {
  const events: string[] = [];
  const statuses: string[] = [];
  let vadHandlers!: CreateVadHandlers;
  let resolveGreeting!: () => void;
  const greetingGate = new Promise<void>((resolve) => {
    resolveGreeting = resolve;
  });
  let micRequests = 0;

  const business = makeBusiness();
  const session = makeSession();

  const controller = createLiveConversationController<{ id: string }>({
    playedMessageIds: new Set(),
    greetingHandledSessions: new Set(),
    requestMicrophone: async () => {
      micRequests += 1;
      events.push('mic_requested');
      return { id: 'stream_1' };
    },
    releaseMicrophone: (s) => events.push(`mic_released:${s.id}`),
    createVad: async (handlers) => {
      vadHandlers = handlers;
      events.push('vad_created');
      return {
        start: async () => {
          // Mirrors MicVAD.start(): getStream() is invoked at activation time
          const initialStream = handlers.consumeInitialStream();
          events.push(
            initialStream ? 'vad_start:reused_initial_stream' : 'vad_start:new_stream'
          );
          events.push('vad_start');
        },
        pause: async () => {},
        destroy: async () => { events.push('vad_destroy'); },
      };
    },
    transcribeAudio: async () => ({
      transcript: 'hello',
      detectedLanguage: 'en',
      sarvamLanguageCode: 'en-IN',
      durationSeconds: 0.5,
      modeUsed: 'transcribe',
    }),
    sendMessage: async () => ({ session, request: null }),
    playMessage: async () => {
      events.push('play_start');
      await greetingGate;
      events.push('play_end');
    },
    onStateChange: (snap: LiveConversationSnapshot) => {
      statuses.push(snap.status);
    },
    onSessionUpdate: () => {},
  });

  const startPromise = controller.start(session, business);

  // While the greeting is still playing, the VAD instance must already be prepared
  // (created) but NOT activated.
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(events, ['mic_requested', 'vad_created', 'play_start']);
  assert.equal(micRequests, 1, 'Microphone must be requested exactly once');
  assert.equal(controller.getSnapshot().status, 'assistant_speaking');

  resolveGreeting();
  await startPromise;

  const vadStartIdx = events.indexOf('vad_start');
  const playEndIdx = events.indexOf('play_end');
  assert.ok(vadStartIdx > playEndIdx, 'VAD must activate only after the greeting finishes');
  assert.ok(events.includes('vad_start:reused_initial_stream'), 'VAD must reuse the pre-acquired mic stream');
  assert.equal(micRequests, 1, 'No second microphone permission request');
  assert.equal(events.filter((e) => e === 'vad_created').length, 1);
  assert.equal(controller.getSnapshot().status, 'listening');
  assert.deepEqual(statuses.slice(0, 3), ['starting', 'assistant_speaking', 'listening']);

  // VAD instance is reused for the next listening turn (no re-creation)
  const vadCreationsBefore = events.filter((e) => e === 'vad_created').length;
  vadHandlers.onSpeechEnd(makeSpeechAudio(0.6));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(events.filter((e) => e === 'vad_created').length, vadCreationsBefore);
  assert.equal(controller.getSnapshot().status, 'listening');

  await controller.destroy();
});

test('Autoplay-blocked greeting parks with the prepared VAD and Play & Resume activates it without recreating', async () => {
  const events: string[] = [];
  let vadCreated = 0;
  let playCalls = 0;

  const business = makeBusiness();
  const session = makeSession();

  const controller = createLiveConversationController<{ id: string }>({
    playedMessageIds: new Set(),
    greetingHandledSessions: new Set(),
    requestMicrophone: async () => ({ id: 'stream_1' }),
    createVad: async (handlers) => {
      vadCreated += 1;
      return {
        start: async () => {
          void handlers.consumeInitialStream();
          events.push('vad_start');
        },
        pause: async () => { events.push('vad_pause'); },
        destroy: async () => { events.push('vad_destroy'); },
      };
    },
    transcribeAudio: async () => ({
      transcript: 'hello',
      detectedLanguage: 'en',
      sarvamLanguageCode: 'en-IN',
      durationSeconds: 0.5,
      modeUsed: 'transcribe',
    }),
    sendMessage: async () => ({ session, request: null }),
    playMessage: async (msg) => {
      playCalls += 1;
      events.push(`play:${msg.id}`);
      if (playCalls === 1) {
        throw new AutoplayBlockedError();
      }
    },
    onStateChange: () => {},
    onSessionUpdate: () => {},
  });

  await controller.start(session, business);

  assert.equal(vadCreated, 1, 'VAD prepared concurrently even when playback is blocked');
  assert.ok(!events.includes('vad_start'), 'VAD must not listen while the greeting is blocked/paused');
  assert.equal(controller.getSnapshot().status, 'paused');
  assert.equal(controller.getSnapshot().autoplayBlockedMessage?.id, 'msg_greet_1');

  await controller.resume();

  assert.equal(vadCreated, 1, 'Prepared VAD must be reused, not recreated on resume');
  assert.equal(events.filter((e) => e === 'vad_start').length, 1);
  assert.equal(controller.getSnapshot().status, 'listening');

  await controller.destroy();
  assert.ok(events.includes('vad_destroy'));
});

test('Pausing during greeting playback keeps the prepared VAD silent and resume activates it once', async () => {
  const events: string[] = [];
  let vadCreated = 0;

  const business = makeBusiness();
  const session = makeSession();

  const controller = createLiveConversationController<{ id: string }>({
    playedMessageIds: new Set(),
    greetingHandledSessions: new Set(),
    requestMicrophone: async () => ({ id: 'stream_1' }),
    createVad: async (handlers) => {
      vadCreated += 1;
      return {
        start: async () => {
          void handlers.consumeInitialStream();
          events.push('vad_start');
        },
        pause: async () => { events.push('vad_pause'); },
        destroy: async () => { events.push('vad_destroy'); },
      };
    },
    transcribeAudio: async () => ({
      transcript: 'hello',
      detectedLanguage: 'en',
      sarvamLanguageCode: 'en-IN',
      durationSeconds: 0.5,
      modeUsed: 'transcribe',
    }),
    sendMessage: async () => ({ session, request: null }),
    playMessage: async (msg) => {
      events.push(`play:${msg.id}`);
      await controller.pause();
    },
    onStateChange: () => {},
    onSessionUpdate: () => {},
  });

  await controller.start(session, business);

  assert.equal(controller.getSnapshot().status, 'paused');
  assert.equal(vadCreated, 1);
  assert.ok(!events.includes('vad_start'), 'No listening while user-paused during greeting');

  await controller.resume();

  assert.equal(events.filter((e) => e === 'vad_start').length, 1);
  assert.equal(controller.getSnapshot().status, 'listening');

  await controller.destroy();
});

test('Stopping during startup tears down the prepared VAD without leaking the mic stream or listening', async () => {
  const events: string[] = [];
  let resolvePrepare!: () => void;
  const prepareGate = new Promise<void>((resolve) => {
    resolvePrepare = resolve;
  });

  const business = makeBusiness();
  const session = makeSession();

  const controller = createLiveConversationController<{ id: string }>({
    playedMessageIds: new Set(),
    greetingHandledSessions: new Set(),
    requestMicrophone: async () => ({ id: 'stream_1' }),
    releaseMicrophone: (s) => events.push(`mic_released:${s.id}`),
    createVad: async () => {
      events.push('vad_created');
      await prepareGate;
      return {
        start: async () => { events.push('vad_start'); },
        pause: async () => {},
        destroy: async () => { events.push('vad_destroy'); },
      };
    },
    transcribeAudio: async () => ({
      transcript: 'hello',
      detectedLanguage: 'en',
      sarvamLanguageCode: 'en-IN',
      durationSeconds: 0.5,
      modeUsed: 'transcribe',
    }),
    sendMessage: async () => ({ session, request: null }),
    playMessage: async () => {},
    onStateChange: () => {},
    onSessionUpdate: () => {},
  });

  const startPromise = controller.start(session, business);
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(events.includes('vad_created'));

  await controller.stop();
  resolvePrepare();
  await startPromise;

  assert.ok(events.includes('vad_destroy'), 'Prepared VAD must be torn down after stop');
  assert.ok(!events.includes('vad_start'), 'VAD must never have listened');
  assert.equal(
    events.filter((e) => e.startsWith('mic_released')).length,
    1,
    'Mic stream must be released exactly once'
  );
  assert.equal(controller.getSnapshot().status, 'idle');
});
