import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import {
  createSampleBusinessConfig,
  generateRequestId,
  getActiveBusiness,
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
  createInitialGreeting,
  createLanguageSwitchMessage,
  escalateConversationSession,
  processCustomerMessage,
} from './workflowEngine.ts';
import {
  getVoiceStatus,
  MAX_AUDIO_BYTES,
  synthesizeWithSarvam,
  transcribeWithSarvam,
  VoiceServiceError,
  type SttLanguageHint,
} from './sarvamVoice.ts';

const VALID_LANGUAGES = new Set<SupportedLanguage>(['en', 'hi', 'hinglish']);
const VALID_FIELD_TYPES = new Set(['text', 'phone', 'date', 'time', 'select']);

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

function validateBusinessPayload(body: unknown): { ok: true; data: BusinessConfig } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Invalid business configuration payload.' };
  }
  const b = body as Partial<BusinessConfig>;
  if (!isNonEmptyString(b.name) || b.name.trim().length > 120) {
    return { ok: false, error: 'Business name is required (max 120 characters).' };
  }
  if (!isNonEmptyString(b.description)) {
    return { ok: false, error: 'Business description is required.' };
  }
  if (!Array.isArray(b.supportedLanguages) || b.supportedLanguages.length === 0) {
    return { ok: false, error: 'Select at least one supported language.' };
  }
  for (const lang of b.supportedLanguages) {
    if (!VALID_LANGUAGES.has(lang)) {
      return { ok: false, error: `Unsupported language code: ${String(lang)}` };
    }
  }
  if (!Array.isArray(b.requestTypes) || b.requestTypes.length === 0) {
    return { ok: false, error: 'Configure at least one customer request type.' };
  }
  for (const rt of b.requestTypes) {
    if (!isNonEmptyString(rt.name)) {
      return { ok: false, error: 'Every request type must have a name.' };
    }
    if (!Array.isArray(rt.fields)) {
      return { ok: false, error: `Request type "${rt.name}" must define fields.` };
    }
    for (const f of rt.fields) {
      if (!isNonEmptyString(f.key) || !isNonEmptyString(f.label)) {
        return { ok: false, error: `Every field in "${rt.name}" needs a key and label.` };
      }
      if (!VALID_FIELD_TYPES.has(f.type)) {
        return { ok: false, error: `Invalid field type "${f.type}" in "${rt.name}".` };
      }
    }
  }

  const sanitized: BusinessConfig = {
    id: isNonEmptyString(b.id) ? b.id.trim() : uid('biz'),
    name: b.name.trim(),
    category: typeof b.category === 'string' ? b.category.trim() : 'Small Business',
    tagline: typeof b.tagline === 'string' ? b.tagline.trim() : '',
    description: b.description.trim(),
    address: typeof b.address === 'string' ? b.address.trim() : '',
    phone: typeof b.phone === 'string' ? b.phone.trim() : '',
    supportedLanguages: Array.from(new Set(b.supportedLanguages)),
    operatingHours: Array.isArray(b.operatingHours) ? b.operatingHours : [],
    services: Array.isArray(b.services) ? b.services : [],
    faqs: Array.isArray(b.faqs) ? b.faqs : [],
    requestTypes: b.requestTypes,
    escalationRules: b.escalationRules || {
      allowCustomerEscalation: true,
      triggerKeywords: ['human', 'owner', 'staff', 'callback'],
      autoEscalateUrgentKeywords: ['urgent', 'emergency'],
      escalateAfterHours: false,
      callbackSlaText: 'Within 30 minutes during business hours',
      escalationMessageEn: 'Our team has been notified and will contact you shortly.',
      escalationMessageHi: 'हमारी टीम को सूचित कर दिया गया है और वे शीघ्र ही आपसे संपर्क करेंगे।',
      escalationMessageHinglish: 'Hamari team ko notify kar diya gaya hai, aapko jaldi callback milega.',
    },
    updatedAt: new Date().toISOString(),
  };

  return { ok: true, data: sanitized };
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
        rawHint === 'en' || rawHint === 'hi' || rawHint === 'hinglish' || rawHint === 'auto'
          ? rawHint
          : 'auto';

      try {
        const business = getActiveBusiness();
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
    } catch (err) {
      res.status(500).json({ status: 'error', error: err instanceof Error ? err.message : 'Health check failed' });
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
    const validation = validateBusinessPayload(req.body);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }
    const saved = saveBusinessConfig(validation.data);
    res.json({ business: saved });
  });

  router.post('/businesses', (req, res) => {
    const validation = validateBusinessPayload(req.body);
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
    const business = getActiveBusiness();
    const requestedLang = req.body?.language as SupportedLanguage | undefined;
    const language: SupportedLanguage =
      requestedLang && VALID_LANGUAGES.has(requestedLang) && business.supportedLanguages.includes(requestedLang)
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
      pendingFieldKey: null,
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

  router.post('/desk/conversations/:id/message', (req, res) => {
    const session = getConversationById(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }

    const messageText = req.body?.message;
    const explicitRequestTypeId = req.body?.requestTypeId as string | undefined;
    const explicitAction = req.body?.action as 'confirm' | 'cancel' | undefined;

    if (!isNonEmptyString(messageText) || messageText.trim().length > 1200) {
      res.status(400).json({ error: 'Message text is required (max 1200 characters).' });
      return;
    }

    const business = getActiveBusiness();
    const result = processCustomerMessage(session, business, messageText, generateRequestId, {
      explicitRequestTypeId,
      explicitAction,
    });

    const savedSession = saveConversation(result.session);
    let savedRequest = null;
    if (result.createdOrUpdatedRequest) {
      savedRequest = saveServiceRequest(result.createdOrUpdatedRequest);
    }

    res.json({
      session: savedSession,
      request: savedRequest,
    });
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

    const business = getActiveBusiness();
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

    const updated = saveConversation({
      ...session,
      collectedData: cleaned,
    });
    res.json({ session: updated });
  });

  router.post('/desk/conversations/:id/escalate', (req, res) => {
    const session = getConversationById(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }

    const business = getActiveBusiness();
    const reason = isNonEmptyString(req.body?.reason)
      ? req.body.reason.trim()
      : 'Customer clicked Request Human Assistance';
    const note = isNonEmptyString(req.body?.note) ? req.body.note.trim() : undefined;

    const result = escalateConversationSession(session, business, reason, generateRequestId, note);
    const savedSession = saveConversation(result.session);
    const savedRequest = result.createdOrUpdatedRequest
      ? saveServiceRequest(result.createdOrUpdatedRequest)
      : null;

    res.json({ session: savedSession, request: savedRequest });
  });

  // Owner Request Inbox routes
  router.get('/requests', (req, res) => {
    const business = getActiveBusiness();
    const statusFilter = req.query.status as string | undefined;
    let requests = listServiceRequests(business.id);
    if (statusFilter && statusFilter !== 'all') {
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
    if (action === 'request_info' && !note) {
      res.status(400).json({ error: 'Please enter what additional information is needed.' });
      return;
    }

    const now = new Date().toISOString();
    let nextStatus: RequestStatus = existing.status;
    let logAction: RequestActionLog['action'] = 'approved';
    let defaultNote = '';

    if (action === 'approve') {
      nextStatus = 'approved';
      logAction = 'approved';
      defaultNote = note || 'Request approved by business owner.';
    } else if (action === 'reject') {
      nextStatus = 'rejected';
      logAction = 'rejected';
      defaultNote = note || 'Request declined by business owner.';
    } else if (action === 'request_info') {
      nextStatus = 'needs_info';
      logAction = 'requested_info';
      defaultNote = note;
    } else if (action === 'mark_callback') {
      nextStatus = 'escalated';
      logAction = 'marked_callback';
      defaultNote = note || 'Marked for human follow-up / callback.';
    }

    const nextTimeline: RequestActionLog[] = [
      ...existing.timeline,
      {
        id: uid('tl'),
        action: logAction,
        note: defaultNote,
        actor: 'owner',
        timestamp: now,
      },
    ];

    const nextTranscript = [...existing.transcript];
    if (action === 'request_info' || (note && action !== 'mark_callback')) {
      nextTranscript.push({
        id: uid('msg'),
        role: 'owner',
        content:
          action === 'request_info'
            ? `Additional information requested: ${note}`
            : `Owner update (${nextStatus.replace('_', ' ')}): ${note}`,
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

    // Also sync owner update to the linked conversation session if present
    const linkedConv = getConversationById(existing.conversationId);
    if (linkedConv && (action === 'request_info' || note)) {
      saveConversation({
        ...linkedConv,
        messages: nextTranscript,
      });
    }

    res.json({ request: updatedRequest });
  });

  return router;
}
