import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDemoDraftFromBusiness,
  createMobileDemoLauncher,
  MobileDemoLaunchError,
} from './mobileDemoLauncher.ts';
import type {
  BusinessConfig,
  ConversationSession,
  DemoWorkspace,
  ServiceRequestRecord,
} from '../types';

const PERMANENT_BUSINESS_ID = 'biz_arogya_dental';

function makeActiveBusiness(): BusinessConfig {
  return {
    id: PERMANENT_BUSINESS_ID,
    name: 'Arogya Care Dental & Diagnostics',
    category: 'Healthcare & Clinic',
    tagline: 'Neighbourhood dental care and same-day diagnostic consultations',
    description: 'Trusted family dental clinic in Indiranagar.',
    address: '100 Feet Road, HAL 2nd Stage, Indiranagar, Bengaluru 560038',
    phone: '+91 80 4123 7890',
    supportedLanguages: ['en', 'hi', 'hinglish', 'mr'],
    operatingHours: [
      { day: 'Monday', open: '09:30', close: '20:00', closed: false },
      { day: 'Sunday', open: '10:00', close: '13:00', closed: true },
    ],
    services: [
      {
        id: 'srv_consultation',
        name: 'General Dental Consultation',
        description: 'Complete oral check-up with treatment plan and doctor consultation.',
        duration: '20 mins',
        price: 'Rs. 400',
        keywords: ['checkup', 'consultation', 'daant'],
      },
    ],
    faqs: [
      {
        id: 'faq_fee',
        question: 'What is the consultation fee?',
        answer: 'A general dental consultation is Rs. 400.',
        answerHi: 'सामान्य डेंटल कंसल्टेशन शुल्क 400 रुपये है।',
        answerHinglish: 'General dental consultation fee Rs. 400 hai.',
        answerMr: 'सामान्य डेंटल तपासणी शुल्क ४०० रुपये आहे.',
        keywords: ['fee', 'kitna', 'फीस'],
      },
    ],
    requestTypes: [
      {
        id: 'req_appointment',
        name: 'Appointment Booking',
        description: 'Schedule a clinic visit.',
        keywords: ['book', 'appointment'],
        confirmationLabel: 'Clinic Appointment Request',
        fields: [
          {
            key: 'patient_name',
            label: 'Patient Full Name',
            type: 'text',
            required: true,
            placeholder: 'e.g., Rohan Kulkarni',
            options: [],
            promptEn: 'Could you please share the patient’s full name?',
            promptHi: 'कृपया मरीज़ का पूरा नाम बताएं।',
            promptHinglish: 'Patient ka poora naam bata dijiye please.',
            promptMr: 'कृपया रुग्णाचे पूर्ण नाव सांगा.',
          },
          {
            key: 'mobile_number',
            label: 'Mobile Number',
            type: 'phone',
            required: true,
            placeholder: 'Enter mobile number',
            options: [],
            promptEn: 'What mobile number should we use for confirmation updates?',
          },
        ],
      },
    ],
    escalationRules: {
      allowCustomerEscalation: true,
      triggerKeywords: ['human', 'insaan'],
      autoEscalateUrgentKeywords: ['severe pain', 'bahut dard'],
      escalateAfterHours: false,
      callbackSlaText: 'Within 15 minutes during clinic hours',
      escalationMessageEn: 'Someone from our team will call you back within 15 minutes.',
      escalationMessageHi: 'हमारी टीम 15 मिनट के भीतर कॉल करेगी।',
      escalationMessageHinglish: '15 minute ke andar callback mil jayega.',
      escalationMessageMr: '१५ मिनिटांत आमची टीम कॉल करेल.',
    },
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as unknown as BusinessConfig;
}

function makeWorkspace(overrides: Partial<DemoWorkspace> = {}): DemoWorkspace {
  return {
    id: 'demows_1',
    token: 'tok_abc123',
    status: 'draft',
    origin: null,
    setupLanguage: 'en',
    draftBusiness: { id: 'demobiz_temp1', name: 'Untitled Business' } as BusinessConfig,
    setupMessages: [],
    missingFields: [],
    pendingSuggestions: { faqs: [], fields: [] },
    confirmedBusiness: null,
    activeConversationId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    endedAt: null,
    expiresAt: null,
    lastActivityAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as DemoWorkspace;
}

interface DepCallLog {
  created: number;
  confirmedWith: BusinessConfig[];
  monitorOpened: number;
}

function makeDeps(overrides: {
  create?: (language?: string) => Promise<{ workspace: DemoWorkspace; customerKey: string }>;
  confirm?: (token: string, draft?: BusinessConfig) => Promise<{ workspace: DemoWorkspace }>;
  monitor?: (token: string) => Promise<{
    workspace: DemoWorkspace;
    session: ConversationSession | null;
    requests: ServiceRequestRecord[];
  }>;
} = {}) {
  const log: DepCallLog = { created: 0, confirmedWith: [], monitorOpened: 0 };
  const deps = {
    createDemoWorkspace: overrides.create ?? (async () => {
      log.created += 1;
      return { workspace: makeWorkspace(), customerKey: 'ck_secret_1' };
    }),
    confirmDemoSetup:
      overrides.confirm ??
      (async (_token: string, draft?: BusinessConfig) => {
        log.confirmedWith.push(draft!);
        const confirmed = makeWorkspace({
          status: 'confirmed' as DemoWorkspace['status'],
          confirmedBusiness: draft ?? null,
          draftBusiness: draft!,
        });
        return { workspace: confirmed };
      }),
    openDemoLiveMonitor:
      overrides.monitor ??
      (async (token: string) => {
        log.monitorOpened += 1;
        assert.equal(token, 'tok_abc123');
        return {
          workspace: makeWorkspace({
            status: 'confirmed' as DemoWorkspace['status'],
            origin: 'mobile' as DemoWorkspace['origin'],
            confirmedBusiness: { id: 'demobiz_temp1', name: 'Arogya Care Dental & Diagnostics' } as BusinessConfig,
          }),
          session: null,
          requests: [],
        };
      }),
  };
  return { deps, log };
}

test('buildDemoDraftFromBusiness copies full configuration and swaps only the business id', () => {
  const active = makeActiveBusiness();
  const draft = buildDemoDraftFromBusiness(active, 'demobiz_temp9');

  assert.equal(draft.id, 'demobiz_temp9');
  assert.notEqual(draft.id, active.id);
  assert.equal(draft.name, active.name);
  assert.deepEqual(draft.supportedLanguages, active.supportedLanguages);
  assert.deepEqual(draft.operatingHours, active.operatingHours);
  assert.equal(draft.services[0].price, 'Rs. 400');
  assert.equal(draft.faqs[0].answerHi, active.faqs[0].answerHi);
  assert.equal(draft.faqs[0].answerMr, active.faqs[0].answerMr);
  assert.equal(draft.faqs[0].answerHinglish, active.faqs[0].answerHinglish);
  assert.deepEqual(draft.faqs[0].keywords, active.faqs[0].keywords);
  assert.deepEqual(draft.requestTypes[0].fields, active.requestTypes[0].fields);
  assert.deepEqual(draft.escalationRules, active.escalationRules);
  assert.notEqual(draft.updatedAt, active.updatedAt);

  // Mutating the draft must not leak into the permanent config
  draft.faqs[0].answer = 'changed';
  draft.services[0].price = 'Rs. 999';
  assert.equal(active.faqs[0].answer, 'A general dental consultation is Rs. 400.');
  assert.equal(active.services[0].price, 'Rs. 400');
});

test('buildDemoDraftFromBusiness rejects missing or reused permanent business id', () => {
  const active = makeActiveBusiness();
  assert.throws(
    () => buildDemoDraftFromBusiness(active, PERMANENT_BUSINESS_ID),
    (err: unknown) => err instanceof MobileDemoLaunchError && err.code === 'invalid_workspace'
  );
  assert.throws(
    () => buildDemoDraftFromBusiness(active, ''),
    (err: unknown) => err instanceof MobileDemoLaunchError
  );
});

test('launch sequences create -> confirm(copy) -> monitor and preserves token and customerKey', async () => {
  const { deps, log } = makeDeps();
  const launcher = createMobileDemoLauncher(deps);
  const active = makeActiveBusiness();

  const result = await launcher.launch(active);

  assert.equal(log.created, 1);
  assert.equal(log.confirmedWith.length, 1);
  assert.equal(log.monitorOpened, 1);
  // Confirm received a full copy of the active config under the generated temp id
  const confirmedDraft = log.confirmedWith[0];
  assert.equal(confirmedDraft.id, 'demobiz_temp1');
  assert.notEqual(confirmedDraft.id, PERMANENT_BUSINESS_ID);
  assert.equal(confirmedDraft.name, active.name);
  assert.deepEqual(confirmedDraft.supportedLanguages, active.supportedLanguages);
  assert.deepEqual(confirmedDraft.requestTypes, active.requestTypes);
  // customerKey + token preserved for the mobile customer URL
  assert.equal(result.customerKey, 'ck_secret_1');
  assert.equal(result.workspace.token, 'tok_abc123');
  assert.equal(result.workspace.status, 'confirmed');
  assert.equal(result.session, null);
  assert.deepEqual(result.requests, []);
  assert.equal(launcher.hasLaunched(), true);
  assert.equal(launcher.isLaunching(), false);
});

test('launch is blocked while in flight and after success until reset', async () => {
  let releaseCreate!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseCreate = resolve;
  });
  const { deps } = makeDeps({
    create: async () => {
      await gate;
      return { workspace: makeWorkspace(), customerKey: 'ck_secret_1' };
    },
  });
  const launcher = createMobileDemoLauncher(deps);
  const active = makeActiveBusiness();

  const firstLaunch = launcher.launch(active);
  await assert.rejects(
    launcher.launch(active),
    (err: unknown) => err instanceof MobileDemoLaunchError && err.code === 'already_in_flight'
  );
  releaseCreate();
  const result = await firstLaunch;
  assert.equal(result.customerKey, 'ck_secret_1');

  await assert.rejects(
    launcher.launch(active),
    (err: unknown) => err instanceof MobileDemoLaunchError && err.code === 'already_launched'
  );

  launcher.reset();
  assert.equal(launcher.hasLaunched(), false);
});

test('failed confirm or invalid workspace surfaces an error and allows retry', async () => {
  const { deps: confirmFailDeps } = makeDeps({
    confirm: async () => ({ workspace: makeWorkspace({ status: 'draft' }) }),
  });
  const failingLauncher = createMobileDemoLauncher(confirmFailDeps);
  await assert.rejects(
    failingLauncher.launch(makeActiveBusiness()),
    (err: unknown) => err instanceof MobileDemoLaunchError && err.code === 'confirm_failed'
  );
  assert.equal(failingLauncher.hasLaunched(), false);
  assert.equal(failingLauncher.isLaunching(), false);

  const { deps: tempIdReuseDeps } = makeDeps({
    create: async () => ({
      workspace: makeWorkspace({
        draftBusiness: { id: PERMANENT_BUSINESS_ID } as BusinessConfig,
      }),
      customerKey: 'ck_secret_1',
    }),
  });
  const reuseLauncher = createMobileDemoLauncher(tempIdReuseDeps);
  await assert.rejects(
    reuseLauncher.launch(makeActiveBusiness()),
    (err: unknown) => err instanceof MobileDemoLaunchError && err.code === 'invalid_workspace'
  );

  const { deps: transportFailDeps } = makeDeps({
    create: async () => {
      throw new Error('network down');
    },
  });
  const transportLauncher = createMobileDemoLauncher(transportFailDeps);
  await assert.rejects(transportLauncher.launch(makeActiveBusiness()), /network down/);
  assert.equal(transportLauncher.isLaunching(), false);
});

test('failed monitor open surfaces monitor_failed and allows retry', async () => {
  const { deps } = makeDeps({
    monitor: async () => ({ workspace: makeWorkspace({ status: 'draft' }), session: null, requests: [] }),
  });
  const launcher = createMobileDemoLauncher(deps);
  await assert.rejects(
    launcher.launch(makeActiveBusiness()),
    (err: unknown) => err instanceof MobileDemoLaunchError && err.code === 'monitor_failed'
  );
  assert.equal(launcher.hasLaunched(), false);
});
