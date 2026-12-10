import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import {
  createSampleBusinessConfig,
  generateRequestId,
  getActiveBusiness,
  getBusinessById,
  getConversationById,
  getDb,
  getServiceRequestById,
  listBusinesses,
  listServiceRequests,
  saveBusinessConfig,
  saveConversation,
  saveServiceRequest,
  setActiveBusiness,
} from './db.ts';
import type {
  BusinessConfig,
  ChatMessage,
  ConversationSession,
  RequestActionLog,
  RequestStatus,
  SupportedLanguage,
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

export function createApiRouter(): express.Router {
  const router = express.Router();

  // Ensure DB initialized
  getDb();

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
      const rawConversationId =
        typeof req.body?.conversationId === 'string' ? req.body.conversationId.trim() : '';

      if (rawConversationId) {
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

  router.use((_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  return router;
}

export function createApiApp(): express.Express {
  getDb();
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', createApiRouter());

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
