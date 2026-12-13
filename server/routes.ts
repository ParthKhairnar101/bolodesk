import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import {
  createBlankDemoBusinessDraft,
  createDemoWorkspace,
  createSampleBusinessConfig,
  endDemoWorkspace,
  generateDemoCustomerKey,
  generateDemoRequestId,
  generateDemoToken,
  generateRequestId,
  getActiveBusiness,
  getBusinessById,
  getConversationById,
  getDb,
  getDemoConversationById,
  getDemoServiceRequestById,
  getDemoWorkspaceByToken,
  getLatestDemoConversation,
  getServiceRequestById,
  listBusinesses,
  listDemoServiceRequests,
  listServiceRequests,
  saveBusinessConfig,
  saveConversation,
  saveDemoConversation,
  saveDemoServiceRequest,
  saveDemoWorkspace,
  saveServiceRequest,
  setActiveBusiness,
  startDemoCleanupTimer,
  verifyDemoCustomerKey,
} from './db.ts';
import {
  closeDemoStream,
  publishDemoEvent,
  subscribeDemoEvents,
} from './demoEvents.ts';
import type {
  BusinessConfig,
  ChatMessage,
  ConversationSession,
  DemoSessionOrigin,
  DemoWorkspace,
  RequestActionLog,
  RequestStatus,
  SupportedLanguage,
  VoiceSetupMessage,
} from './types.ts';
import {
  buildConfirmationText,
  createInitialGreeting,
  createLanguageSwitchMessage,
  escalateConversationSession,
  findNextPendingField,
  getFieldPrompt,
  hasHouseOrLandmarkDetail,
  processCustomerMessageWithInterpreter,
  syncFieldStates,
} from './workflowEngine.ts';
import {
  acceptSuggestedFaqInWorkspace,
  acceptSuggestedFieldInWorkspace,
  computeMissingSetupFields,
  createInitialVoiceSetupGreeting,
  createVoiceSetupLanguageSwitchGreeting,
  dismissSuggestedFaqInWorkspace,
  dismissSuggestedFieldInWorkspace,
  processVoiceSetupTurn,
  validateDemoWorkspaceForLaunch,
  VoiceSetupError,
  type VoiceSetupInterpretation,
} from './voiceSetupEngine.ts';
import {
  getVoiceStatus,
  MAX_AUDIO_BYTES,
  synthesizeWithSarvam,
  transcribeWithSarvam,
  VoiceServiceError,
  type SttLanguageHint,
} from './sarvamVoice.ts';
import { VALID_LANGUAGES, validateBusinessConfig } from '../shared/businessValidation.ts';

const VALID_REQUEST_STATUSES = new Set<RequestStatus>([
  'pending',
  'needs_info',
  'escalated',
  'approved',
  'rejected',
]);

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

function getConversationBusinessOr404(
  session: ConversationSession,
  res: express.Response
): BusinessConfig | null {
  const business = getBusinessById(session.businessId);
  if (!business) {
    res.status(404).json({ error: 'Associated business configuration not found.' });
    return null;
  }
  return business;
}

function resolveDemoWorkspaceOrError(
  token: string,
  res: express.Response
): DemoWorkspace | null {
  const { workspace, expired } = getDemoWorkspaceByToken(token);
  if (expired) {
    res.status(410).json({ error: 'Demo session has ended and expired.', expired: true });
    return null;
  }
  if (!workspace) {
    res.status(404).json({ error: 'Demo session not found.' });
    return null;
  }
  return workspace;
}

function requireActiveDemoWorkspace(
  token: string,
  res: express.Response
): DemoWorkspace | null {
  const workspace = resolveDemoWorkspaceOrError(token, res);
  if (!workspace) return null;
  if (workspace.status === 'ended') {
    res.status(410).json({ error: 'Demo session has ended.', ended: true });
    return null;
  }
  return workspace;
}

function isObserverCaller(req: express.Request): boolean {
  const headerRole = req.headers['x-bolodesk-role'];
  const bodyRole = req.body?.role;
  return headerRole === 'observer' || bodyRole === 'observer';
}

function requireDemoCustomerCapability(
  workspace: DemoWorkspace,
  req: express.Request,
  res: express.Response
): boolean {
  if (isObserverCaller(req)) {
    res.status(403).json({
      error: 'Desktop observer view is read-only and cannot perform customer actions.',
    });
    return false;
  }
  const headerKey =
    typeof req.headers['x-bolodesk-customer-key'] === 'string'
      ? req.headers['x-bolodesk-customer-key']
      : '';
  const bodyKey = typeof req.body?.customerKey === 'string' ? req.body.customerKey : '';
  const queryKey = typeof req.query?.ck === 'string' ? req.query.ck : '';
  const candidateKey = (headerKey || bodyKey || queryKey).trim();

  if (!verifyDemoCustomerKey(workspace.id, candidateKey)) {
    res.status(403).json({
      error: 'Unauthorized customer session action. Missing or invalid customer capability token.',
    });
    return false;
  }
  return true;
}

export interface ApiRouterOptions {
  voiceSetupInterpreter?: (
    ws: DemoWorkspace,
    utterance: string
  ) => Promise<VoiceSetupInterpretation>;
}

export function createApiRouter(options: ApiRouterOptions = {}): express.Router {
  const router = express.Router();

  // Ensure DB initialized & background demo expiry cleanup running
  getDb();
  startDemoCleanupTimer((deletedTokens) => {
    for (const token of deletedTokens) {
      closeDemoStream(token);
    }
  });

  const uploadAudio = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_AUDIO_BYTES,
      files: 1,
    },
  });

  // Voice API routes (Sarvam AI Saaras v4 & Bulbul v4 Flash)
  router.get('/voice/status', (_req, res) => {
    res.json(getVoiceStatus());
  });

  router.post('/voice/transcribe', (req, res) => {
    uploadAudio.single('audio')(req, res, async (uploadErr: unknown) => {
      if (uploadErr) {
        if (uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({ error: 'Audio recording exceeds the 2 MB upload limit.' });
          return;
        }
        res.status(400).json({ error: 'Invalid audio upload payload.' });
        return;
      }

      if (!req.file || !req.file.buffer) {
        res.status(400).json({ error: 'Audio file is required.' });
        return;
      }

      const rawHint = typeof req.body?.languageHint === 'string' ? req.body.languageHint.trim() : 'auto';
      const languageHint: SttLanguageHint =
        rawHint === 'en' ||
        rawHint === 'hi' ||
        rawHint === 'hinglish' ||
        rawHint === 'mr' ||
        rawHint === 'auto'
          ? rawHint
          : 'auto';

      let business: BusinessConfig | null = null;
      const rawDemoToken =
        typeof req.body?.demoToken === 'string' ? req.body.demoToken.trim() : '';
      const rawConversationId =
        typeof req.body?.conversationId === 'string' ? req.body.conversationId.trim() : '';

      if (rawDemoToken) {
        const demoWs = requireActiveDemoWorkspace(rawDemoToken, res);
        if (!demoWs) return;
        business = demoWs.confirmedBusiness || demoWs.draftBusiness;
      } else if (rawConversationId) {
        const session = getConversationById(rawConversationId);
        if (!session) {
          res.status(404).json({ error: 'Conversation not found.' });
          return;
        }
        business = getConversationBusinessOr404(session, res);
        if (!business) return;
      } else {
        business = getActiveBusiness();
      }

      try {
        const result = await transcribeWithSarvam(
          req.file.buffer,
          languageHint,
          business.supportedLanguages
        );
        res.json(result);
      } catch (err) {
        if (err instanceof VoiceServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(502).json({ error: 'Unable to transcribe audio right now.' });
      }
    });
  });

  router.post('/voice/synthesize', async (req, res) => {
    const rawText = req.body?.text;
    const rawLang = req.body?.language as SupportedLanguage | undefined;

    if (!isNonEmptyString(rawText) || rawText.trim().length > 2500) {
      res.status(400).json({ error: 'Text to synthesize is required (max 2500 characters).' });
      return;
    }

    const language: SupportedLanguage =
      rawLang && VALID_LANGUAGES.has(rawLang) ? rawLang : 'en';

    try {
      const result = await synthesizeWithSarvam(rawText, language);
      res.json(result);
    } catch (err) {
      if (err instanceof VoiceServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(502).json({ error: 'Unable to synthesize voice response right now.' });
    }
  });

  router.get('/health', (_req, res) => {
    try {
      const db = getDb();
      db.prepare('SELECT 1').get();
      res.json({ status: 'ok', database: 'sqlite', timestamp: new Date().toISOString() });
    } catch {
      res.status(500).json({ status: 'error', error: 'Database health check failed.' });
    }
  });

  // Business Configuration routes
  router.get('/business', (_req, res) => {
    const business = getActiveBusiness();
    res.json({ business });
  });

  router.get('/businesses', (_req, res) => {
    const businesses = listBusinesses();
    const active = getActiveBusiness();
    res.json({ businesses, activeBusinessId: active.id });
  });

  router.put('/business', (req, res) => {
    const validation = validateBusinessConfig(req.body);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }
    const targetId = validation.data.id || getActiveBusiness().id;
    const saved = saveBusinessConfig({ ...validation.data, id: targetId });
    res.json({ business: saved });
  });

  router.post('/businesses', (req, res) => {
    const validation = validateBusinessConfig(req.body);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }
    const created = saveBusinessConfig({ ...validation.data, id: uid('biz') });
    setActiveBusiness(created.id);
    res.status(201).json({ business: created });
  });

  router.post('/businesses/:id/activate', (req, res) => {
    const activated = setActiveBusiness(req.params.id);
    if (!activated) {
      res.status(404).json({ error: 'Business profile not found.' });
      return;
    }
    res.json({ business: activated });
  });

  router.post('/business/reset-sample', (_req, res) => {
    const sample = createSampleBusinessConfig();
    const saved = saveBusinessConfig(sample);
    setActiveBusiness(saved.id);
    res.json({ business: saved });
  });

  // Customer Voice Desk Conversation routes
  router.post('/desk/conversations', (req, res) => {
    let business: BusinessConfig | null = null;
    if (isNonEmptyString(req.body?.businessId)) {
      business = getBusinessById(req.body.businessId.trim());
      if (!business) {
        res.status(404).json({ error: 'Business profile not found.' });
        return;
      }
    } else {
      business = getActiveBusiness();
    }

    const requestedLang = req.body?.language as SupportedLanguage | undefined;
    if (
      requestedLang !== undefined &&
      (!VALID_LANGUAGES.has(requestedLang) || !business.supportedLanguages.includes(requestedLang))
    ) {
      res.status(400).json({ error: `Language "${String(requestedLang)}" is not enabled for ${business.name}.` });
      return;
    }
    const language: SupportedLanguage =
      requestedLang && business.supportedLanguages.includes(requestedLang)
        ? requestedLang
        : business.supportedLanguages[0] || 'en';

    const now = new Date().toISOString();
    const greeting: ChatMessage = {
      id: uid('msg'),
      role: 'assistant',
      content: createInitialGreeting(business, language),
      language,
      timestamp: now,
      metadata: { intent: 'greeting' },
    };

    const session: ConversationSession = {
      id: uid('conv'),
      businessId: business.id,
      language,
      state: 'idle',
      activeRequestTypeId: null,
      collectedData: {},
      fieldStates: {},
      pendingFieldKey: null,
      pendingAddressDetailKey: null,
      askedOptionalKeys: [],
      messages: [greeting],
      linkedRequestId: null,
      createdAt: now,
      updatedAt: now,
    };

    const saved = saveConversation(session);
    res.status(201).json({ session: saved, business });
  });

  router.get('/desk/conversations/:id', (req, res) => {
    const session = getConversationById(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    res.json({ session });
  });

  router.post('/desk/conversations/:id/message', async (req, res, next) => {
    try {
      const session = getConversationById(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }

      const business = getConversationBusinessOr404(session, res);
      if (!business) return;

      const messageText = req.body?.message;
      const explicitRequestTypeId = req.body?.requestTypeId;
      const explicitAction = req.body?.action;

      if (!isNonEmptyString(messageText) || messageText.trim().length > 1200) {
        res.status(400).json({ error: 'Message text is required (max 1200 characters).' });
        return;
      }

      if (explicitRequestTypeId !== undefined) {
        if (
          !isNonEmptyString(explicitRequestTypeId) ||
          !business.requestTypes.some((rt) => rt.id === explicitRequestTypeId.trim())
        ) {
          res.status(400).json({ error: 'Selected request type does not belong to this business.' });
          return;
        }
      }

      if (explicitAction !== undefined && explicitAction !== 'confirm' && explicitAction !== 'cancel') {
        res.status(400).json({ error: 'Invalid conversation action.' });
        return;
      }

      const existingLinkedRequest = session.linkedRequestId
        ? getServiceRequestById(session.linkedRequestId)
        : null;

      const result = await processCustomerMessageWithInterpreter(
        session,
        business,
        messageText,
        generateRequestId,
        {
          explicitRequestTypeId:
            typeof explicitRequestTypeId === 'string' ? explicitRequestTypeId.trim() : undefined,
          explicitAction,
          existingLinkedRequest,
        }
      );

      const savedSession = saveConversation(result.session);
      let savedRequest = null;
      if (result.createdOrUpdatedRequest) {
        savedRequest = saveServiceRequest(result.createdOrUpdatedRequest);
      }

      res.json({
        session: savedSession,
        request: savedRequest,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/desk/conversations/:id/language', (req, res) => {
    const session = getConversationById(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }

    const lang = req.body?.language as SupportedLanguage;
    if (!VALID_LANGUAGES.has(lang)) {
      res.status(400).json({ error: 'Invalid language selection.' });
      return;
    }

    const business = getConversationBusinessOr404(session, res);
    if (!business) return;

    if (!business.supportedLanguages.includes(lang)) {
      res.status(400).json({ error: `Language "${lang}" is not enabled for ${business.name}.` });
      return;
    }

    if (session.language === lang) {
      res.json({ session });
      return;
    }

    const switchMessage: ChatMessage = {
      id: uid('msg'),
      role: 'assistant',
      content: createLanguageSwitchMessage(business, lang, session),
      language: lang,
      timestamp: new Date().toISOString(),
      metadata: { intent: 'language_switch' },
    };

    const updated = saveConversation({
      ...session,
      language: lang,
      messages: [...session.messages, switchMessage],
    });

    res.json({ session: updated });
  });

  router.post('/desk/conversations/:id/fields', (req, res) => {
    const session = getConversationById(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }

    const business = getConversationBusinessOr404(session, res);
    if (!business) return;

    if (session.state === 'submitted' || session.state === 'escalated') {
      res.status(400).json({ error: 'Submitted or escalated requests can no longer be edited here.' });
      return;
    }

    const updates = req.body?.fields;
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      res.status(400).json({ error: 'Fields object is required.' });
      return;
    }

    const cleaned: Record<string, string> = { ...session.collectedData };
    for (const [k, v] of Object.entries(updates)) {
      if (typeof v === 'string') {
        const trimmed = v.trim();
        if (trimmed) cleaned[k] = trimmed;
        else delete cleaned[k];
      }
    }

    const activeReq = session.activeRequestTypeId
      ? business.requestTypes.find((rt) => rt.id === session.activeRequestTypeId) || null
      : null;

    let nextState = session.state;
    let nextPendingFieldKey = session.pendingFieldKey;
    let nextPendingAddressDetailKey: string | null = session.pendingAddressDetailKey || null;
    if (
      nextPendingAddressDetailKey &&
      (!cleaned[nextPendingAddressDetailKey] || hasHouseOrLandmarkDetail(cleaned[nextPendingAddressDetailKey]))
    ) {
      nextPendingAddressDetailKey = null;
    }
    const nextMessages = [...session.messages];
    let nextFieldStates = session.fieldStates || {};

    if (
      activeReq &&
      (session.state === 'collecting_fields' || session.state === 'awaiting_confirmation')
    ) {
      const nextPending = findNextPendingField(
        activeReq,
        cleaned,
        session.askedOptionalKeys,
        nextPendingAddressDetailKey
      );
      if (!nextPending) {
        nextState = 'awaiting_confirmation';
        nextPendingFieldKey = null;
        nextPendingAddressDetailKey = null;
        if (session.state !== 'awaiting_confirmation') {
          nextMessages.push({
            id: uid('msg'),
            role: 'assistant',
            content: buildConfirmationText(activeReq, cleaned, session.language),
            language: session.language,
            timestamp: new Date().toISOString(),
            metadata: { intent: 'confirm_request' },
          });
        }
      } else {
        nextState = 'collecting_fields';
        nextPendingFieldKey = nextPending.key;
        if (nextPending.key !== session.pendingFieldKey) {
          nextMessages.push({
            id: uid('msg'),
            role: 'assistant',
            content: getFieldPrompt(nextPending, session.language),
            language: session.language,
            timestamp: new Date().toISOString(),
          });
        }
      }
      nextFieldStates = syncFieldStates(
        activeReq,
        cleaned,
        session.fieldStates,
        nextPendingAddressDetailKey,
        false
      );
    }

    const updated = saveConversation({
      ...session,
      state: nextState,
      collectedData: cleaned,
      fieldStates: nextFieldStates,
      pendingFieldKey: nextPendingFieldKey,
      pendingAddressDetailKey: nextPendingAddressDetailKey,
      messages: nextMessages,
    });
    res.json({ session: updated });
  });

  router.post('/desk/conversations/:id/escalate', (req, res) => {
    const session = getConversationById(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }

    const business = getConversationBusinessOr404(session, res);
    if (!business) return;

    const reason = isNonEmptyString(req.body?.reason)
      ? req.body.reason.trim()
      : 'Customer clicked Request Human Assistance';
    const note = isNonEmptyString(req.body?.note) ? req.body.note.trim() : undefined;
    const existingLinkedRequest = session.linkedRequestId
      ? getServiceRequestById(session.linkedRequestId)
      : null;

    const result = escalateConversationSession(
      session,
      business,
      reason,
      generateRequestId,
      note,
      existingLinkedRequest
    );
    const savedSession = saveConversation(result.session);
    const savedRequest = result.createdOrUpdatedRequest
      ? saveServiceRequest(result.createdOrUpdatedRequest)
      : null;

    res.json({ session: savedSession, request: savedRequest });
  });

  // Owner Request Inbox routes
  router.get('/requests', (req, res) => {
    let business: BusinessConfig | null = null;
    const requestedBusinessId =
      typeof req.query.businessId === 'string' ? req.query.businessId.trim() : '';
    if (requestedBusinessId) {
      business = getBusinessById(requestedBusinessId);
      if (!business) {
        res.status(404).json({ error: 'Business profile not found.' });
        return;
      }
    } else {
      business = getActiveBusiness();
    }

    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';
    if (statusFilter !== 'all' && !VALID_REQUEST_STATUSES.has(statusFilter as RequestStatus)) {
      res.status(400).json({ error: 'Invalid status filter.' });
      return;
    }

    let requests = listServiceRequests(business.id);
    if (statusFilter !== 'all') {
      requests = requests.filter((r) => r.status === statusFilter);
    }
    res.json({ requests, businessName: business.name });
  });

  router.post('/requests/:id/action', (req, res) => {
    const existing = getServiceRequestById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Request not found.' });
      return;
    }

    const action = req.body?.action as
      | 'approve'
      | 'reject'
      | 'request_info'
      | 'mark_callback'
      | undefined;
    const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';

    if (!action || !['approve', 'reject', 'request_info', 'mark_callback'].includes(action)) {
      res.status(400).json({ error: 'Invalid owner action.' });
      return;
    }

    if (existing.status === 'approved' || existing.status === 'rejected') {
      res.status(409).json({
        error: `This request is already ${existing.status} and cannot be modified further.`,
      });
      return;
    }

    if (action === 'mark_callback' && existing.status === 'escalated') {
      res.status(409).json({
        error: 'This request is already marked for human follow-up / callback.',
      });
      return;
    }

    if (action === 'request_info' && !note) {
      res.status(400).json({
        error: 'Please enter an internal note describing what additional information is needed.',
      });
      return;
    }

    const now = new Date().toISOString();
    let nextStatus: RequestStatus = existing.status;
    let logAction: RequestActionLog['action'] = 'approved';
    let timelineNote = '';

    if (action === 'approve') {
      nextStatus = 'approved';
      logAction = 'approved';
      timelineNote = note || 'Request approved by business owner.';
    } else if (action === 'reject') {
      nextStatus = 'rejected';
      logAction = 'rejected';
      timelineNote = note || 'Request declined by business owner.';
    } else if (action === 'request_info') {
      nextStatus = 'needs_info';
      logAction = 'requested_info';
      timelineNote = `Internal follow-up needed (no automatic message sent; contact customer manually): ${note}`;
    } else if (action === 'mark_callback') {
      nextStatus = 'escalated';
      logAction = 'marked_callback';
      timelineNote = note || 'Marked for human follow-up / callback.';
    }

    const nextTimeline: RequestActionLog[] = [
      ...existing.timeline,
      {
        id: uid('tl'),
        action: logAction,
        note: timelineNote,
        actor: 'owner',
        timestamp: now,
      },
    ];

    const nextTranscript = [...existing.transcript];
    if (action === 'request_info') {
      nextTranscript.push({
        id: uid('msg'),
        role: 'owner',
        content: `Internal owner note — additional info needed (manual customer follow-up required): ${note}`,
        language: existing.language,
        timestamp: now,
      });
    } else if (note && action !== 'mark_callback') {
      nextTranscript.push({
        id: uid('msg'),
        role: 'owner',
        content: `Owner update (${nextStatus.replace('_', ' ')}): ${note}`,
        language: existing.language,
        timestamp: now,
      });
    }

    const updatedRequest = saveServiceRequest({
      ...existing,
      status: nextStatus,
      ownerNote: note || existing.ownerNote,
      timeline: nextTimeline,
      transcript: nextTranscript,
    });

    // Sync owner update to the linked conversation session if it still references this request
    const linkedConv = getConversationById(existing.conversationId);
    if (
      linkedConv &&
      linkedConv.linkedRequestId === existing.id &&
      (action === 'request_info' || (note && action !== 'mark_callback'))
    ) {
      saveConversation({
        ...linkedConv,
        messages: nextTranscript,
      });
    }

    res.json({ request: updatedRequest });
  });

  // ============================================================================
  // Temporary Demo Workspace, Guided Voice Setup & Cross-Device SSE Routes
  // ============================================================================

  router.post('/demo/workspaces', (req, res) => {
    const requestedLang = req.body?.language as SupportedLanguage | undefined;
    const setupLanguage: SupportedLanguage =
      requestedLang && VALID_LANGUAGES.has(requestedLang) ? requestedLang : 'en';

    const now = new Date().toISOString();
    const id = uid('demows');
    const token = generateDemoToken();
    const customerKey = generateDemoCustomerKey();
    const draftBusiness = createBlankDemoBusinessDraft(uid('demobiz'), setupLanguage);
    const initialGreeting: VoiceSetupMessage = {
      id: uid('vsm'),
      role: 'assistant',
      content: createInitialVoiceSetupGreeting(setupLanguage),
      language: setupLanguage,
      timestamp: now,
    };

    const workspace = createDemoWorkspace(
      {
        id,
        token,
        status: 'draft',
        origin: null,
        setupLanguage,
        draftBusiness,
        setupMessages: [initialGreeting],
        missingFields: computeMissingSetupFields(draftBusiness),
        pendingSuggestions: { faqs: [], fields: [] },
        confirmedBusiness: null,
        activeConversationId: null,
        createdAt: now,
        updatedAt: now,
        endedAt: null,
        expiresAt: null,
        lastActivityAt: now,
      },
      customerKey
    );

    res.status(201).json({ workspace, customerKey });
  });

  router.get('/demo/workspaces/:token', (req, res) => {
    const workspace = resolveDemoWorkspaceOrError(req.params.token, res);
    if (!workspace) return;

    const session = workspace.activeConversationId
      ? getDemoConversationById(workspace.id, workspace.activeConversationId)
      : getLatestDemoConversation(workspace.id);
    const requests = listDemoServiceRequests(workspace.id);

    res.json({ workspace, session, requests });
  });

  router.post('/demo/workspaces/:token/setup/language', (req, res) => {
    const workspace = requireActiveDemoWorkspace(req.params.token, res);
    if (!workspace) return;

    if (workspace.status !== 'draft' && workspace.status !== 'confirmed') {
      res.status(409).json({ error: 'Setup language cannot be changed after customer demo starts.' });
      return;
    }

    const lang = req.body?.language as SupportedLanguage;
    if (!VALID_LANGUAGES.has(lang)) {
      res.status(400).json({ error: 'Invalid setup language selection.' });
      return;
    }

    if (workspace.setupLanguage === lang) {
      res.json({ workspace });
      return;
    }

    const now = new Date().toISOString();
    const updatedSupported = [
      lang,
      ...workspace.draftBusiness.supportedLanguages.filter((l) => l !== lang),
    ];
    const switchMsg: VoiceSetupMessage = {
      id: uid('vsm'),
      role: 'assistant',
      content: createVoiceSetupLanguageSwitchGreeting(lang),
      language: lang,
      timestamp: now,
    };

    const updated = saveDemoWorkspace({
      ...workspace,
      setupLanguage: lang,
      draftBusiness: {
        ...workspace.draftBusiness,
        supportedLanguages: updatedSupported,
      },
      setupMessages: [...workspace.setupMessages, switchMsg],
    });

    res.json({ workspace: updated });
  });

  router.post('/demo/workspaces/:token/setup/turn', async (req, res, next) => {
    try {
      const workspace = requireActiveDemoWorkspace(req.params.token, res);
      if (!workspace) return;

      if (workspace.status === 'active') {
        res.status(409).json({
          error: 'Customer demo is already active. End or reset the demo to reconfigure.',
        });
        return;
      }

      const rawMessage = req.body?.message;
      if (!isNonEmptyString(rawMessage) || rawMessage.trim().length > 2000) {
        res.status(400).json({ error: 'Setup utterance is required (max 2000 characters).' });
        return;
      }

      const nextWs = await processVoiceSetupTurn(
        workspace,
        rawMessage,
        options.voiceSetupInterpreter
      );
      const saved = saveDemoWorkspace({
        ...nextWs,
        status: 'draft',
        confirmedBusiness: null,
      });

      res.json({ workspace: saved });
    } catch (err) {
      if (err instanceof VoiceSetupError) {
        res.status(err.statusCode).json({
          error: err.message,
          code: err.code,
          aiUnavailable: true,
        });
        return;
      }
      next(err);
    }
  });

  router.post('/demo/workspaces/:token/setup/suggestions/accept', (req, res) => {
    const workspace = requireActiveDemoWorkspace(req.params.token, res);
    if (!workspace) return;

    if (workspace.status === 'active') {
      res.status(409).json({
        error: 'Suggestions cannot be modified after customer demo starts.',
      });
      return;
    }

    const kind = req.body?.kind;
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    if ((kind !== 'faq' && kind !== 'field') || !id) {
      res.status(400).json({ error: 'Valid suggestion kind ("faq" or "field") and id are required.' });
      return;
    }

    const updatedWs =
      kind === 'faq'
        ? acceptSuggestedFaqInWorkspace(workspace, id, {
            question: typeof req.body?.question === 'string' ? req.body.question : undefined,
            answer: typeof req.body?.answer === 'string' ? req.body.answer : undefined,
          })
        : acceptSuggestedFieldInWorkspace(workspace, id, {
            label: typeof req.body?.label === 'string' ? req.body.label : undefined,
            required: typeof req.body?.required === 'boolean' ? req.body.required : undefined,
          });

    const saved = saveDemoWorkspace(updatedWs);
    res.json({ workspace: saved });
  });

  router.post('/demo/workspaces/:token/setup/suggestions/dismiss', (req, res) => {
    const workspace = requireActiveDemoWorkspace(req.params.token, res);
    if (!workspace) return;

    if (workspace.status === 'active') {
      res.status(409).json({
        error: 'Suggestions cannot be modified after customer demo starts.',
      });
      return;
    }

    const kind = req.body?.kind;
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    if ((kind !== 'faq' && kind !== 'field') || !id) {
      res.status(400).json({ error: 'Valid suggestion kind ("faq" or "field") and id are required.' });
      return;
    }

    const updatedWs =
      kind === 'faq'
        ? dismissSuggestedFaqInWorkspace(workspace, id)
        : dismissSuggestedFieldInWorkspace(workspace, id);

    const saved = saveDemoWorkspace(updatedWs);
    res.json({ workspace: saved });
  });

  router.put('/demo/workspaces/:token/draft', (req, res) => {
    const workspace = requireActiveDemoWorkspace(req.params.token, res);
    if (!workspace) return;

    if (workspace.status === 'active') {
      res.status(409).json({
        error: 'Business draft cannot be replaced while customer demo session is active.',
      });
      return;
    }

    const incoming = req.body?.draftBusiness ?? req.body;
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
      res.status(400).json({ error: 'Invalid draft business payload.' });
      return;
    }

    const merged: BusinessConfig = {
      ...workspace.draftBusiness,
      ...(incoming as Partial<BusinessConfig>),
      id: workspace.draftBusiness.id,
      updatedAt: new Date().toISOString(),
    };

    const validation = validateBusinessConfig(merged);
    const saved = saveDemoWorkspace({
      ...workspace,
      status: 'draft',
      confirmedBusiness: null,
      draftBusiness: validation.ok
        ? { ...validation.data, id: workspace.draftBusiness.id }
        : merged,
      missingFields: computeMissingSetupFields(merged),
    });

    res.json({
      workspace: saved,
      validation: validation.ok
        ? { ok: true }
        : { ok: false, error: validation.error },
    });
  });

  router.post('/demo/workspaces/:token/confirm', (req, res) => {
    const workspace = requireActiveDemoWorkspace(req.params.token, res);
    if (!workspace) return;

    if (workspace.status === 'active') {
      res.json({ workspace });
      return;
    }

    const incoming = req.body?.draftBusiness;
    const candidate: BusinessConfig =
      incoming && typeof incoming === 'object' && !Array.isArray(incoming)
        ? {
            ...workspace.draftBusiness,
            ...(incoming as Partial<BusinessConfig>),
            id: workspace.draftBusiness.id,
          }
        : workspace.draftBusiness;

    const validation = validateDemoWorkspaceForLaunch(candidate);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const confirmed: BusinessConfig = {
      ...validation.data,
      id: workspace.draftBusiness.id,
    };

    const saved = saveDemoWorkspace({
      ...workspace,
      status: 'confirmed',
      draftBusiness: confirmed,
      confirmedBusiness: confirmed,
      missingFields: [],
    });

    res.json({ workspace: saved });
  });

  router.post('/demo/workspaces/:token/monitor', (req, res) => {
    const workspace = requireActiveDemoWorkspace(req.params.token, res);
    if (!workspace) return;

    if (workspace.status === 'draft' || !workspace.confirmedBusiness) {
      res.status(409).json({
        error: 'Please review and confirm your business setup before opening the Live Monitor.',
      });
      return;
    }

    if (workspace.origin === 'web') {
      res.status(409).json({
        error: 'This demo workspace is already active in desktop web-only mode.',
      });
      return;
    }

    const updated =
      workspace.origin === 'mobile'
        ? workspace
        : saveDemoWorkspace({
            ...workspace,
            origin: 'mobile',
          });

    const session = updated.activeConversationId
      ? getDemoConversationById(updated.id, updated.activeConversationId)
      : getLatestDemoConversation(updated.id);
    const requests = listDemoServiceRequests(updated.id);

    res.json({ workspace: updated, session, requests });
  });

  router.post('/demo/workspaces/:token/customer/session', (req, res) => {
    const workspace = requireActiveDemoWorkspace(req.params.token, res);
    if (!workspace) return;

    if (!requireDemoCustomerCapability(workspace, req, res)) {
      return;
    }

    if (workspace.status === 'draft' || !workspace.confirmedBusiness) {
      res.status(409).json({
        error: 'Please review and confirm your business setup before launching a customer demo.',
      });
      return;
    }

    const requestedOrigin = req.body?.origin as DemoSessionOrigin | undefined;
    if (requestedOrigin !== 'web' && requestedOrigin !== 'mobile') {
      res.status(400).json({ error: 'Valid demo session origin ("web" or "mobile") is required.' });
      return;
    }

    // Strict origin-lock: a mobile-mode workspace cannot also start an independent web customer session
    if (workspace.origin === 'mobile' && requestedOrigin !== 'mobile') {
      res.status(403).json({
        error: 'Mobile customer session is active. Desktop runs in read-only Live Monitor mode.',
      });
      return;
    }
    if (workspace.origin === 'web' && requestedOrigin !== 'web') {
      res.status(409).json({
        error: 'This demo workspace is already active in desktop web-only mode.',
      });
      return;
    }

    const forceNew = Boolean(req.body?.forceNew);
    const existingSession = workspace.activeConversationId
      ? getDemoConversationById(workspace.id, workspace.activeConversationId)
      : getLatestDemoConversation(workspace.id);

    const confirmedBusiness = workspace.confirmedBusiness;
    if (existingSession && !forceNew) {
      const existingRequests = listDemoServiceRequests(workspace.id);
      res.json({
        workspace,
        business: confirmedBusiness,
        session: existingSession,
        requests: existingRequests,
      });
      return;
    }

    const requestedLang = req.body?.language as SupportedLanguage | undefined;
    const language: SupportedLanguage =
      requestedLang &&
      VALID_LANGUAGES.has(requestedLang) &&
      confirmedBusiness.supportedLanguages.includes(requestedLang)
        ? requestedLang
        : existingSession?.language &&
            confirmedBusiness.supportedLanguages.includes(existingSession.language)
          ? existingSession.language
          : confirmedBusiness.supportedLanguages[0] || workspace.setupLanguage || 'en';

    const now = new Date().toISOString();
    const greeting: ChatMessage = {
      id: uid('msg'),
      role: 'assistant',
      content: createInitialGreeting(confirmedBusiness, language),
      language,
      timestamp: now,
      metadata: { intent: 'greeting' },
    };

    const newSession: ConversationSession = {
      id: uid('dconv'),
      businessId: confirmedBusiness.id,
      language,
      state: 'idle',
      activeRequestTypeId: null,
      collectedData: {},
      fieldStates: {},
      pendingFieldKey: null,
      pendingAddressDetailKey: null,
      askedOptionalKeys: [],
      messages: [greeting],
      linkedRequestId: null,
      createdAt: now,
      updatedAt: now,
    };

    const savedSession = saveDemoConversation(workspace.id, newSession);
    const updatedWorkspace = saveDemoWorkspace({
      ...workspace,
      status: 'active',
      origin: requestedOrigin,
      activeConversationId: savedSession.id,
    });
    const requests = listDemoServiceRequests(workspace.id);

    publishDemoEvent(updatedWorkspace.token, {
      type: 'session.updated',
      workspace: updatedWorkspace,
      session: savedSession,
      requests,
      latestMessage: greeting,
    });

    res.status(201).json({
      workspace: updatedWorkspace,
      business: confirmedBusiness,
      session: savedSession,
      requests,
    });
  });

  router.get('/demo/workspaces/:token/events', (req, res) => {
    const workspace = resolveDemoWorkspaceOrError(req.params.token, res);
    if (!workspace) return;

    subscribeDemoEvents(
      workspace.token,
      res,
      () => {
        const latestWs = getDemoWorkspaceByToken(workspace.token).workspace || workspace;
        const latestSession = latestWs.activeConversationId
          ? getDemoConversationById(latestWs.id, latestWs.activeConversationId)
          : getLatestDemoConversation(latestWs.id);
        const latestRequests = listDemoServiceRequests(latestWs.id);
        return {
          workspace: latestWs,
          session: latestSession,
          requests: latestRequests,
        };
      },
      req.headers['last-event-id']
    );
  });

  router.post('/demo/workspaces/:token/customer/message', async (req, res, next) => {
    try {
      const workspace = requireActiveDemoWorkspace(req.params.token, res);
      if (!workspace) return;

      if (!requireDemoCustomerCapability(workspace, req, res)) {
        return;
      }

      if (!workspace.confirmedBusiness || workspace.status !== 'active') {
        res.status(409).json({ error: 'Customer demo session has not been started yet.' });
        return;
      }

      const business = workspace.confirmedBusiness;
      const convId = isNonEmptyString(req.body?.conversationId)
        ? req.body.conversationId.trim()
        : workspace.activeConversationId;
      const session = convId
        ? getDemoConversationById(workspace.id, convId)
        : getLatestDemoConversation(workspace.id);
      if (!session) {
        res.status(404).json({ error: 'Demo conversation not found.' });
        return;
      }

      const messageText = req.body?.message;
      const explicitRequestTypeId = req.body?.requestTypeId;
      const explicitAction = req.body?.action;

      if (!isNonEmptyString(messageText) || messageText.trim().length > 1200) {
        res.status(400).json({ error: 'Message text is required (max 1200 characters).' });
        return;
      }

      if (explicitRequestTypeId !== undefined) {
        if (
          !isNonEmptyString(explicitRequestTypeId) ||
          !business.requestTypes.some((rt) => rt.id === explicitRequestTypeId.trim())
        ) {
          res.status(400).json({ error: 'Selected request type does not belong to this demo business.' });
          return;
        }
      }

      if (explicitAction !== undefined && explicitAction !== 'confirm' && explicitAction !== 'cancel') {
        res.status(400).json({ error: 'Invalid conversation action.' });
        return;
      }

      const existingLinkedRequest = session.linkedRequestId
        ? getDemoServiceRequestById(workspace.id, session.linkedRequestId)
        : null;

      const result = await processCustomerMessageWithInterpreter(
        session,
        business,
        messageText,
        generateDemoRequestId,
        {
          explicitRequestTypeId:
            typeof explicitRequestTypeId === 'string' ? explicitRequestTypeId.trim() : undefined,
          explicitAction,
          existingLinkedRequest,
        }
      );

      const savedSession = saveDemoConversation(workspace.id, result.session);
      let savedRequest = null;
      if (result.createdOrUpdatedRequest) {
        savedRequest = saveDemoServiceRequest(workspace.id, result.createdOrUpdatedRequest);
      }

      const latestWs = getDemoWorkspaceByToken(workspace.token).workspace || workspace;
      const allRequests = listDemoServiceRequests(workspace.id);
      const latestMsg = savedSession.messages[savedSession.messages.length - 1] || null;

      publishDemoEvent(workspace.token, {
        type: 'message.created',
        workspace: latestWs,
        session: savedSession,
        requests: allRequests,
        latestMessage: latestMsg,
      });

      if (savedRequest) {
        publishDemoEvent(workspace.token, {
          type: 'request.created',
          workspace: latestWs,
          session: savedSession,
          requests: allRequests,
          request: savedRequest,
        });
      }

      res.json({
        session: savedSession,
        request: savedRequest,
        workspace: latestWs,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/demo/workspaces/:token/customer/language', (req, res) => {
    const workspace = requireActiveDemoWorkspace(req.params.token, res);
    if (!workspace) return;

    if (!requireDemoCustomerCapability(workspace, req, res)) {
      return;
    }

    if (!workspace.confirmedBusiness || workspace.status !== 'active') {
      res.status(409).json({ error: 'Customer demo session has not been started yet.' });
      return;
    }

    const business = workspace.confirmedBusiness;
    const convId = isNonEmptyString(req.body?.conversationId)
      ? req.body.conversationId.trim()
      : workspace.activeConversationId;
    const session = convId
      ? getDemoConversationById(workspace.id, convId)
      : getLatestDemoConversation(workspace.id);
    if (!session) {
      res.status(404).json({ error: 'Demo conversation not found.' });
      return;
    }

    const lang = req.body?.language as SupportedLanguage;
    if (!VALID_LANGUAGES.has(lang)) {
      res.status(400).json({ error: 'Invalid language selection.' });
      return;
    }

    if (!business.supportedLanguages.includes(lang)) {
      res.status(400).json({ error: `Language "${lang}" is not enabled for ${business.name}.` });
      return;
    }

    if (session.language === lang) {
      res.json({ session });
      return;
    }

    const switchMessage: ChatMessage = {
      id: uid('msg'),
      role: 'assistant',
      content: createLanguageSwitchMessage(business, lang, session),
      language: lang,
      timestamp: new Date().toISOString(),
      metadata: { intent: 'language_switch' },
    };

    const updated = saveDemoConversation(workspace.id, {
      ...session,
      language: lang,
      messages: [...session.messages, switchMessage],
    });

    const latestWs = getDemoWorkspaceByToken(workspace.token).workspace || workspace;
    const allRequests = listDemoServiceRequests(workspace.id);

    publishDemoEvent(workspace.token, {
      type: 'language.changed',
      workspace: latestWs,
      session: updated,
      requests: allRequests,
      latestMessage: switchMessage,
    });

    res.json({ session: updated, workspace: latestWs });
  });

  router.post('/demo/workspaces/:token/customer/fields', (req, res) => {
    const workspace = requireActiveDemoWorkspace(req.params.token, res);
    if (!workspace) return;

    if (!requireDemoCustomerCapability(workspace, req, res)) {
      return;
    }

    if (!workspace.confirmedBusiness || workspace.status !== 'active') {
      res.status(409).json({ error: 'Customer demo session has not been started yet.' });
      return;
    }

    const business = workspace.confirmedBusiness;
    const convId = isNonEmptyString(req.body?.conversationId)
      ? req.body.conversationId.trim()
      : workspace.activeConversationId;
    const session = convId
      ? getDemoConversationById(workspace.id, convId)
      : getLatestDemoConversation(workspace.id);
    if (!session) {
      res.status(404).json({ error: 'Demo conversation not found.' });
      return;
    }

    if (session.state === 'submitted' || session.state === 'escalated') {
      res.status(400).json({ error: 'Submitted or escalated requests can no longer be edited here.' });
      return;
    }

    const updates = req.body?.fields;
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      res.status(400).json({ error: 'Fields object is required.' });
      return;
    }

    const cleaned: Record<string, string> = { ...session.collectedData };
    for (const [k, v] of Object.entries(updates)) {
      if (typeof v === 'string') {
        const trimmed = v.trim();
        if (trimmed) cleaned[k] = trimmed;
        else delete cleaned[k];
      }
    }

    const activeReq = session.activeRequestTypeId
      ? business.requestTypes.find((rt) => rt.id === session.activeRequestTypeId) || null
      : null;

    let nextState = session.state;
    let nextPendingFieldKey = session.pendingFieldKey;
    let nextPendingAddressDetailKey: string | null = session.pendingAddressDetailKey || null;
    if (
      nextPendingAddressDetailKey &&
      (!cleaned[nextPendingAddressDetailKey] || hasHouseOrLandmarkDetail(cleaned[nextPendingAddressDetailKey]))
    ) {
      nextPendingAddressDetailKey = null;
    }
    const nextMessages = [...session.messages];
    let nextFieldStates = session.fieldStates || {};

    if (
      activeReq &&
      (session.state === 'collecting_fields' || session.state === 'awaiting_confirmation')
    ) {
      const nextPending = findNextPendingField(
        activeReq,
        cleaned,
        session.askedOptionalKeys,
        nextPendingAddressDetailKey
      );
      if (!nextPending) {
        nextState = 'awaiting_confirmation';
        nextPendingFieldKey = null;
        nextPendingAddressDetailKey = null;
        if (session.state !== 'awaiting_confirmation') {
          nextMessages.push({
            id: uid('msg'),
            role: 'assistant',
            content: buildConfirmationText(activeReq, cleaned, session.language),
            language: session.language,
            timestamp: new Date().toISOString(),
            metadata: { intent: 'confirm_request' },
          });
        }
      } else {
        nextState = 'collecting_fields';
        nextPendingFieldKey = nextPending.key;
        if (nextPending.key !== session.pendingFieldKey) {
          nextMessages.push({
            id: uid('msg'),
            role: 'assistant',
            content: getFieldPrompt(nextPending, session.language),
            language: session.language,
            timestamp: new Date().toISOString(),
          });
        }
      }
      nextFieldStates = syncFieldStates(
        activeReq,
        cleaned,
        session.fieldStates,
        nextPendingAddressDetailKey,
        false
      );
    }

    const updated = saveDemoConversation(workspace.id, {
      ...session,
      state: nextState,
      collectedData: cleaned,
      fieldStates: nextFieldStates,
      pendingFieldKey: nextPendingFieldKey,
      pendingAddressDetailKey: nextPendingAddressDetailKey,
      messages: nextMessages,
    });

    const latestWs = getDemoWorkspaceByToken(workspace.token).workspace || workspace;
    const allRequests = listDemoServiceRequests(workspace.id);
    publishDemoEvent(workspace.token, {
      type: 'session.updated',
      workspace: latestWs,
      session: updated,
      requests: allRequests,
    });

    res.json({ session: updated, workspace: latestWs });
  });

  router.post('/demo/workspaces/:token/customer/escalate', (req, res) => {
    const workspace = requireActiveDemoWorkspace(req.params.token, res);
    if (!workspace) return;

    if (!requireDemoCustomerCapability(workspace, req, res)) {
      return;
    }

    if (!workspace.confirmedBusiness || workspace.status !== 'active') {
      res.status(409).json({ error: 'Customer demo session has not been started yet.' });
      return;
    }

    const business = workspace.confirmedBusiness;
    const convId = isNonEmptyString(req.body?.conversationId)
      ? req.body.conversationId.trim()
      : workspace.activeConversationId;
    const session = convId
      ? getDemoConversationById(workspace.id, convId)
      : getLatestDemoConversation(workspace.id);
    if (!session) {
      res.status(404).json({ error: 'Demo conversation not found.' });
      return;
    }

    const reason = isNonEmptyString(req.body?.reason)
      ? req.body.reason.trim()
      : 'Customer clicked Request Human Assistance';
    const note = isNonEmptyString(req.body?.note) ? req.body.note.trim() : undefined;
    const existingLinkedRequest = session.linkedRequestId
      ? getDemoServiceRequestById(workspace.id, session.linkedRequestId)
      : null;

    const result = escalateConversationSession(
      session,
      business,
      reason,
      generateDemoRequestId,
      note,
      existingLinkedRequest
    );

    const savedSession = saveDemoConversation(workspace.id, result.session);
    const savedRequest = result.createdOrUpdatedRequest
      ? saveDemoServiceRequest(workspace.id, result.createdOrUpdatedRequest)
      : null;

    const latestWs = getDemoWorkspaceByToken(workspace.token).workspace || workspace;
    const allRequests = listDemoServiceRequests(workspace.id);

    publishDemoEvent(workspace.token, {
      type: 'message.created',
      workspace: latestWs,
      session: savedSession,
      requests: allRequests,
      latestMessage: savedSession.messages[savedSession.messages.length - 1] || null,
    });

    if (savedRequest) {
      publishDemoEvent(workspace.token, {
        type: 'request.created',
        workspace: latestWs,
        session: savedSession,
        requests: allRequests,
        request: savedRequest,
      });
    }

    res.json({ session: savedSession, request: savedRequest, workspace: latestWs });
  });

  router.post('/demo/workspaces/:token/requests/:reqId/action', (req, res) => {
    const workspace = requireActiveDemoWorkspace(req.params.token, res);
    if (!workspace) return;

    const existing = getDemoServiceRequestById(workspace.id, req.params.reqId);
    if (!existing) {
      res.status(404).json({ error: 'Demo request not found.' });
      return;
    }

    const action = req.body?.action as
      | 'approve'
      | 'reject'
      | 'request_info'
      | 'mark_callback'
      | undefined;
    const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';

    if (!action || !['approve', 'reject', 'request_info', 'mark_callback'].includes(action)) {
      res.status(400).json({ error: 'Invalid owner action.' });
      return;
    }

    if (existing.status === 'approved' || existing.status === 'rejected') {
      res.status(409).json({
        error: `This request is already ${existing.status} and cannot be modified further.`,
      });
      return;
    }

    if (action === 'mark_callback' && existing.status === 'escalated') {
      res.status(409).json({
        error: 'This request is already marked for human follow-up / callback.',
      });
      return;
    }

    if (action === 'request_info' && !note) {
      res.status(400).json({
        error: 'Please enter an internal note describing what additional information is needed.',
      });
      return;
    }

    const now = new Date().toISOString();
    let nextStatus: RequestStatus = existing.status;
    let logAction: RequestActionLog['action'] = 'approved';
    let timelineNote = '';

    if (action === 'approve') {
      nextStatus = 'approved';
      logAction = 'approved';
      timelineNote = note || 'Request approved by business owner.';
    } else if (action === 'reject') {
      nextStatus = 'rejected';
      logAction = 'rejected';
      timelineNote = note || 'Request declined by business owner.';
    } else if (action === 'request_info') {
      nextStatus = 'needs_info';
      logAction = 'requested_info';
      timelineNote = `Internal follow-up needed (no automatic message sent; contact customer manually): ${note}`;
    } else if (action === 'mark_callback') {
      nextStatus = 'escalated';
      logAction = 'marked_callback';
      timelineNote = note || 'Marked for human follow-up / callback.';
    }

    const nextTimeline: RequestActionLog[] = [
      ...existing.timeline,
      {
        id: uid('tl'),
        action: logAction,
        note: timelineNote,
        actor: 'owner',
        timestamp: now,
      },
    ];

    const nextTranscript = [...existing.transcript];
    if (action === 'request_info') {
      nextTranscript.push({
        id: uid('msg'),
        role: 'owner',
        content: `Internal owner note — additional info needed (manual customer follow-up required): ${note}`,
        language: existing.language,
        timestamp: now,
      });
    } else if (note && action !== 'mark_callback') {
      nextTranscript.push({
        id: uid('msg'),
        role: 'owner',
        content: `Owner update (${nextStatus.replace('_', ' ')}): ${note}`,
        language: existing.language,
        timestamp: now,
      });
    }

    const updatedRequest = saveDemoServiceRequest(workspace.id, {
      ...existing,
      status: nextStatus,
      ownerNote: note || existing.ownerNote,
      timeline: nextTimeline,
      transcript: nextTranscript,
    });

    const linkedConv = getDemoConversationById(workspace.id, existing.conversationId);
    let updatedConv = linkedConv;
    if (
      linkedConv &&
      linkedConv.linkedRequestId === existing.id &&
      (action === 'request_info' || (note && action !== 'mark_callback'))
    ) {
      updatedConv = saveDemoConversation(workspace.id, {
        ...linkedConv,
        messages: nextTranscript,
      });
    }

    const latestWs = getDemoWorkspaceByToken(workspace.token).workspace || workspace;
    const allRequests = listDemoServiceRequests(workspace.id);
    publishDemoEvent(workspace.token, {
      type: 'session.updated',
      workspace: latestWs,
      session: updatedConv,
      requests: allRequests,
      request: updatedRequest,
    });

    res.json({ request: updatedRequest });
  });

  router.post('/demo/workspaces/:token/end', (req, res) => {
    const { workspace, expired } = endDemoWorkspace(req.params.token);
    if (expired) {
      res.status(410).json({ error: 'Demo session has already ended and expired.', expired: true });
      return;
    }
    if (!workspace) {
      res.status(404).json({ error: 'Demo session not found.' });
      return;
    }

    const session = workspace.activeConversationId
      ? getDemoConversationById(workspace.id, workspace.activeConversationId)
      : getLatestDemoConversation(workspace.id);
    const requests = listDemoServiceRequests(workspace.id);

    publishDemoEvent(workspace.token, {
      type: 'demo.ended',
      workspace,
      session,
      requests,
    });

    res.json({ workspace });
  });

  router.use((_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  return router;
}

export function createApiApp(options: ApiRouterOptions = {}): express.Express {
  getDb();
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', createApiRouter(options));

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      if (
        err instanceof SyntaxError &&
        'status' in err &&
        (err as { status?: number }).status === 400
      ) {
        res.status(400).json({ error: 'Malformed JSON request body.' });
        return;
      }
      res.status(500).json({ error: 'An unexpected server error occurred.' });
    }
  );

  return app;
}
