import type {
  BusinessConfig,
  EscalationRulesConfig,
  FieldType,
  OperatingHour,
  RequestTypeConfig,
  SupportedLanguage,
} from '../server/types';

export const VALID_LANGUAGES = new Set<SupportedLanguage>(['en', 'hi', 'hinglish', 'mr']);
export const VALID_FIELD_TYPES = new Set<FieldType>(['text', 'phone', 'date', 'time', 'select', 'address']);
const TIME_HH_MM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

function normalizeStrArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function validateBusinessConfig(
  body: unknown
): { ok: true; data: BusinessConfig } | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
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

  const supportedLanguages: SupportedLanguage[] = [];
  const seenLangs = new Set<SupportedLanguage>();
  for (const lang of b.supportedLanguages) {
    if (!VALID_LANGUAGES.has(lang)) {
      return { ok: false, error: `Unsupported language code: ${String(lang)}` };
    }
    if (!seenLangs.has(lang)) {
      seenLangs.add(lang);
      supportedLanguages.push(lang);
    }
  }

  // Services validation
  if (b.services !== undefined && !Array.isArray(b.services)) {
    return { ok: false, error: 'Services must be a list.' };
  }
  const seenServiceIds = new Set<string>();
  const sanitizedServices = (b.services || []).map((srv, idx) => ({
    idx,
    srv,
  }));
  for (const { idx, srv } of sanitizedServices) {
    if (!srv || typeof srv !== 'object') {
      return { ok: false, error: `Service #${idx + 1} is invalid.` };
    }
    if (!isNonEmptyString(srv.name)) {
      return { ok: false, error: `Service #${idx + 1} must have a non-empty name.` };
    }
    const sid = isNonEmptyString(srv.id) ? srv.id.trim() : `srv_${idx + 1}`;
    if (seenServiceIds.has(sid)) {
      return { ok: false, error: `Duplicate service ID "${sid}".` };
    }
    seenServiceIds.add(sid);
  }

  // Operating hours validation
  if (b.operatingHours !== undefined && !Array.isArray(b.operatingHours)) {
    return { ok: false, error: 'Operating hours must be a list.' };
  }
  const sanitizedHours: OperatingHour[] = [];
  for (let i = 0; i < (b.operatingHours || []).length; i += 1) {
    const oh = (b.operatingHours || [])[i];
    if (!oh || typeof oh !== 'object' || !isNonEmptyString(oh.day)) {
      return { ok: false, error: `Operating hour entry #${i + 1} must specify a day.` };
    }
    const closed = Boolean(oh.closed);
    const open = typeof oh.open === 'string' ? oh.open.trim() : '';
    const close = typeof oh.close === 'string' ? oh.close.trim() : '';

    if (!closed) {
      if (!TIME_HH_MM_RE.test(open) || !TIME_HH_MM_RE.test(close)) {
        return {
          ok: false,
          error: `Operating hours for ${oh.day.trim()} must use valid HH:MM open and close times.`,
        };
      }
      if (open >= close) {
        return {
          ok: false,
          error: `Operating hours for ${oh.day.trim()} must have an opening time earlier than closing time.`,
        };
      }
    }

    sanitizedHours.push({
      day: oh.day.trim(),
      open: open || '09:00',
      close: close || '18:00',
      closed,
    });
  }

  // FAQs validation
  if (b.faqs !== undefined && !Array.isArray(b.faqs)) {
    return { ok: false, error: 'FAQs must be a list.' };
  }
  const seenFaqIds = new Set<string>();
  for (let i = 0; i < (b.faqs || []).length; i += 1) {
    const faq = (b.faqs || [])[i];
    if (!faq || typeof faq !== 'object') {
      return { ok: false, error: `FAQ #${i + 1} is invalid.` };
    }
    if (!isNonEmptyString(faq.question)) {
      return { ok: false, error: `FAQ #${i + 1} must have a non-empty question.` };
    }
    if (!isNonEmptyString(faq.answer)) {
      return { ok: false, error: `FAQ "${faq.question.trim()}" must have a non-empty answer.` };
    }
    const fid = isNonEmptyString(faq.id) ? faq.id.trim() : `faq_${i + 1}`;
    if (seenFaqIds.has(fid)) {
      return { ok: false, error: `Duplicate FAQ ID "${fid}".` };
    }
    seenFaqIds.add(fid);
  }

  // Request types & fields validation
  if (!Array.isArray(b.requestTypes) || b.requestTypes.length === 0) {
    return { ok: false, error: 'Configure at least one customer request type.' };
  }

  const seenRequestTypeIds = new Set<string>();
  const sanitizedRequestTypes: RequestTypeConfig[] = [];

  for (let rtIdx = 0; rtIdx < b.requestTypes.length; rtIdx += 1) {
    const rt = b.requestTypes[rtIdx];
    if (!rt || typeof rt !== 'object') {
      return { ok: false, error: `Request type #${rtIdx + 1} is invalid.` };
    }
    if (!isNonEmptyString(rt.id)) {
      return { ok: false, error: `Request type #${rtIdx + 1} must have a non-empty ID.` };
    }
    const rtId = rt.id.trim();
    if (seenRequestTypeIds.has(rtId)) {
      return { ok: false, error: `Duplicate request type ID "${rtId}". Each request type must have a unique ID.` };
    }
    seenRequestTypeIds.add(rtId);

    if (!isNonEmptyString(rt.name)) {
      return { ok: false, error: `Request type #${rtIdx + 1} must have a name.` };
    }
    const rtName = rt.name.trim();

    if (!Array.isArray(rt.fields) || rt.fields.length === 0) {
      return { ok: false, error: `Request type "${rtName}" must include at least one information field.` };
    }

    const seenFieldKeys = new Set<string>();
    const sanitizedFields = [];

    for (let fIdx = 0; fIdx < rt.fields.length; fIdx += 1) {
      const f = rt.fields[fIdx];
      if (!f || typeof f !== 'object') {
        return { ok: false, error: `Field #${fIdx + 1} in "${rtName}" is invalid.` };
      }
      if (!isNonEmptyString(f.key)) {
        return { ok: false, error: `Every field in "${rtName}" must have a non-empty key.` };
      }
      const fKey = f.key.trim();
      if (seenFieldKeys.has(fKey)) {
        return {
          ok: false,
          error: `Duplicate field key "${fKey}" in "${rtName}". Field keys must be unique within a request type.`,
        };
      }
      seenFieldKeys.add(fKey);

      if (!isNonEmptyString(f.label)) {
        return { ok: false, error: `Every field in "${rtName}" must have a label.` };
      }
      const fLabel = f.label.trim();

      if (!VALID_FIELD_TYPES.has(f.type)) {
        return { ok: false, error: `Invalid field type "${String(f.type)}" for "${fLabel}" in "${rtName}".` };
      }

      if (typeof f.required !== 'boolean') {
        return { ok: false, error: `Field "${fLabel}" in "${rtName}" must specify whether it is required.` };
      }

      // Check prompts for enabled languages (and require English prompt if English is enabled, etc.)
      const promptEn = typeof f.promptEn === 'string' ? f.promptEn.trim() : '';
      const promptHi = typeof f.promptHi === 'string' ? f.promptHi.trim() : '';
      const promptHinglish = typeof f.promptHinglish === 'string' ? f.promptHinglish.trim() : '';
      const promptMr = typeof f.promptMr === 'string' ? f.promptMr.trim() : '';

      if (seenLangs.has('en') && !promptEn) {
        return { ok: false, error: `Field "${fLabel}" in "${rtName}" requires an English prompt.` };
      }
      if (seenLangs.has('hi') && !promptHi) {
        return { ok: false, error: `Field "${fLabel}" in "${rtName}" requires a Hindi prompt.` };
      }
      if (seenLangs.has('hinglish') && !promptHinglish) {
        return { ok: false, error: `Field "${fLabel}" in "${rtName}" requires a Hinglish prompt.` };
      }
      if (seenLangs.has('mr') && !promptMr) {
        return { ok: false, error: `Field "${fLabel}" in "${rtName}" requires a Marathi prompt.` };
      }

      const rawOptions = normalizeStrArray(f.options);
      if (f.type === 'select') {
        if (rawOptions.length === 0) {
          return {
            ok: false,
            error: `Select field "${fLabel}" in "${rtName}" must define at least one option.`,
          };
        }
        const seenOpts = new Set<string>();
        for (const opt of rawOptions) {
          const normOpt = opt.toLowerCase();
          if (seenOpts.has(normOpt)) {
            return {
              ok: false,
              error: `Select field "${fLabel}" in "${rtName}" contains duplicate option "${opt}".`,
            };
          }
          seenOpts.add(normOpt);
        }
      }

      sanitizedFields.push({
        key: fKey,
        label: fLabel,
        type: f.type,
        required: f.required,
        placeholder: typeof f.placeholder === 'string' ? f.placeholder.trim() : '',
        options: f.type === 'select' ? rawOptions : rawOptions,
        promptEn,
        promptHi,
        promptHinglish,
        ...(promptMr ? { promptMr } : {}),
      });
    }

    sanitizedRequestTypes.push({
      id: rtId,
      name: rtName,
      description: typeof rt.description === 'string' ? rt.description.trim() : '',
      keywords: normalizeStrArray(rt.keywords),
      confirmationLabel: isNonEmptyString(rt.confirmationLabel)
        ? rt.confirmationLabel.trim()
        : rtName,
      fields: sanitizedFields,
    });
  }

  // Escalation rules validation
  const defaultEscalation: EscalationRulesConfig = {
    allowCustomerEscalation: true,
    triggerKeywords: ['human', 'owner', 'staff', 'callback'],
    autoEscalateUrgentKeywords: ['urgent', 'emergency'],
    escalateAfterHours: false,
    callbackSlaText: 'Within 30 minutes during business hours',
    escalationMessageEn: 'Our team has been notified and will contact you shortly.',
    escalationMessageHi: 'हमारी टीम को सूचित कर दिया गया है और वे शीघ्र ही आपसे संपर्क करेंगे।',
    escalationMessageHinglish: 'Hamari team ko notify kar diya gaya hai, aapko jaldi callback milega.',
    escalationMessageMr: 'आमच्या टीमला कळवण्यात आले आहे आणि ते लवकरच तुमच्याशी संपर्क साधतील.',
  };

  let sanitizedEscalation: EscalationRulesConfig = defaultEscalation;
  if (b.escalationRules !== undefined) {
    if (!b.escalationRules || typeof b.escalationRules !== 'object' || Array.isArray(b.escalationRules)) {
      return { ok: false, error: 'Escalation rules configuration is invalid.' };
    }
    const esc = b.escalationRules;
    if (!isNonEmptyString(esc.callbackSlaText)) {
      return { ok: false, error: 'Escalation callback SLA expectation cannot be empty.' };
    }
    const escEn = typeof esc.escalationMessageEn === 'string' ? esc.escalationMessageEn.trim() : '';
    const escHi = typeof esc.escalationMessageHi === 'string' ? esc.escalationMessageHi.trim() : '';
    const escHinglish = typeof esc.escalationMessageHinglish === 'string' ? esc.escalationMessageHinglish.trim() : '';
    const escMr = typeof esc.escalationMessageMr === 'string' ? esc.escalationMessageMr.trim() : '';

    if (seenLangs.has('en') && !escEn) {
      return { ok: false, error: 'English escalation response message is required.' };
    }
    if (seenLangs.has('hi') && !escHi) {
      return { ok: false, error: 'Hindi escalation response message is required.' };
    }
    if (seenLangs.has('hinglish') && !escHinglish) {
      return { ok: false, error: 'Hinglish escalation response message is required.' };
    }
    if (seenLangs.has('mr') && !escMr) {
      return { ok: false, error: 'Marathi escalation response message is required.' };
    }

    sanitizedEscalation = {
      allowCustomerEscalation: Boolean(esc.allowCustomerEscalation),
      triggerKeywords: normalizeStrArray(esc.triggerKeywords),
      autoEscalateUrgentKeywords: normalizeStrArray(esc.autoEscalateUrgentKeywords),
      escalateAfterHours: Boolean(esc.escalateAfterHours),
      callbackSlaText: esc.callbackSlaText.trim(),
      escalationMessageEn: escEn || defaultEscalation.escalationMessageEn,
      escalationMessageHi: escHi || defaultEscalation.escalationMessageHi,
      escalationMessageHinglish: escHinglish || defaultEscalation.escalationMessageHinglish,
      ...(escMr ? { escalationMessageMr: escMr } : seenLangs.has('mr') ? { escalationMessageMr: defaultEscalation.escalationMessageMr } : {}),
    };
  }

  const sanitized: BusinessConfig = {
    id: isNonEmptyString(b.id) ? b.id.trim() : '',
    name: b.name.trim(),
    category: typeof b.category === 'string' ? b.category.trim() : 'Small Business',
    tagline: typeof b.tagline === 'string' ? b.tagline.trim() : '',
    description: b.description.trim(),
    address: typeof b.address === 'string' ? b.address.trim() : '',
    phone: typeof b.phone === 'string' ? b.phone.trim() : '',
    supportedLanguages,
    operatingHours: sanitizedHours,
    services: (b.services || []).map((srv, idx) => ({
      id: isNonEmptyString(srv.id) ? srv.id.trim() : `srv_${idx + 1}`,
      name: srv.name.trim(),
      description: typeof srv.description === 'string' ? srv.description.trim() : '',
      duration: typeof srv.duration === 'string' ? srv.duration.trim() : '',
      price: typeof srv.price === 'string' ? srv.price.trim() : '',
      keywords: normalizeStrArray(srv.keywords),
    })),
    faqs: (b.faqs || []).map((faq, idx) => ({
      id: isNonEmptyString(faq.id) ? faq.id.trim() : `faq_${idx + 1}`,
      question: faq.question.trim(),
      answer: faq.answer.trim(),
      ...(typeof faq.answerHi === 'string' && faq.answerHi.trim()
        ? { answerHi: faq.answerHi.trim() }
        : {}),
      ...(typeof faq.answerHinglish === 'string' && faq.answerHinglish.trim()
        ? { answerHinglish: faq.answerHinglish.trim() }
        : {}),
      ...(typeof faq.answerMr === 'string' && faq.answerMr.trim()
        ? { answerMr: faq.answerMr.trim() }
        : {}),
      keywords: normalizeStrArray(faq.keywords),
    })),
    requestTypes: sanitizedRequestTypes,
    escalationRules: sanitizedEscalation,
    updatedAt: new Date().toISOString(),
  };

  return { ok: true, data: sanitized };
}
