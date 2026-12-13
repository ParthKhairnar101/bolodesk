import type {
  BusinessConfig,
  ConversationSession,
  DemoSessionOrigin,
  DemoSSEEvent,
  DemoWorkspace,
  ServiceRequestRecord,
  SupportedLanguage,
  VoiceStatus,
  VoiceSynthesizeResponse,
  VoiceTranscribeResponse,
} from '../types';

export class ApiError extends Error {
  public readonly status: number;
  public readonly expired: boolean;
  public readonly ended: boolean;
  public readonly code?: string;
  public readonly aiUnavailable: boolean;

  constructor(
    message: string,
    status: number,
    extra?: { expired?: boolean; ended?: boolean; code?: string; aiUnavailable?: boolean }
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.expired = Boolean(extra?.expired);
    this.ended = Boolean(extra?.ended);
    this.code = extra?.code;
    this.aiUnavailable = Boolean(extra?.aiUnavailable);
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      (data && typeof data.error === 'string' && data.error) || `Request failed (${res.status})`;
    throw new ApiError(message, res.status, {
      expired: Boolean(data?.expired),
      ended: Boolean(data?.ended),
      code: typeof data?.code === 'string' ? data.code : undefined,
      aiUnavailable: Boolean(data?.aiUnavailable),
    });
  }
  return data as T;
}

export const api = {
  getVoiceStatus(): Promise<VoiceStatus> {
    return requestJson('/api/voice/status');
  },

  async transcribeAudio(
    audioBlob: Blob,
    languageHint: SupportedLanguage | 'auto',
    conversationId?: string,
    demoToken?: string
  ): Promise<VoiceTranscribeResponse> {
    const form = new FormData();
    form.append('audio', audioBlob, 'recording.wav');
    form.append('languageHint', languageHint);
    if (conversationId && !demoToken) {
      form.append('conversationId', conversationId);
    }
    if (demoToken) {
      form.append('demoToken', demoToken);
    }

    const res = await fetch('/api/voice/transcribe', {
      method: 'POST',
      body: form,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message =
        (data && typeof data.error === 'string' && data.error) ||
        `Transcription failed (${res.status})`;
      throw new ApiError(message, res.status, {
        expired: Boolean(data?.expired),
        ended: Boolean(data?.ended),
      });
    }
    return data as VoiceTranscribeResponse;
  },

  synthesizeSpeech(text: string, language: SupportedLanguage): Promise<VoiceSynthesizeResponse> {
    return requestJson('/api/voice/synthesize', {
      method: 'POST',
      body: JSON.stringify({ text, language }),
    });
  },

  getBusiness(): Promise<{ business: BusinessConfig }> {
    return requestJson('/api/business');
  },

  listBusinesses(): Promise<{ businesses: BusinessConfig[]; activeBusinessId: string }> {
    return requestJson('/api/businesses');
  },

  saveBusiness(config: BusinessConfig): Promise<{ business: BusinessConfig }> {
    return requestJson('/api/business', {
      method: 'PUT',
      body: JSON.stringify(config),
    });
  },

  createBusiness(config: Omit<BusinessConfig, 'id' | 'updatedAt'>): Promise<{ business: BusinessConfig }> {
    return requestJson('/api/businesses', {
      method: 'POST',
      body: JSON.stringify(config),
    });
  },

  activateBusiness(id: string): Promise<{ business: BusinessConfig }> {
    return requestJson(`/api/businesses/${encodeURIComponent(id)}/activate`, {
      method: 'POST',
    });
  },

  resetSampleBusiness(): Promise<{ business: BusinessConfig }> {
    return requestJson('/api/business/reset-sample', {
      method: 'POST',
    });
  },

  createConversation(language?: SupportedLanguage): Promise<{ session: ConversationSession; business: BusinessConfig }> {
    return requestJson('/api/desk/conversations', {
      method: 'POST',
      body: JSON.stringify(language ? { language } : {}),
    });
  },

  getConversation(id: string): Promise<{ session: ConversationSession }> {
    return requestJson(`/api/desk/conversations/${encodeURIComponent(id)}`);
  },

  sendMessage(
    conversationId: string,
    message: string,
    options?: { requestTypeId?: string; action?: 'confirm' | 'cancel' }
  ): Promise<{ session: ConversationSession; request: ServiceRequestRecord | null }> {
    return requestJson(`/api/desk/conversations/${encodeURIComponent(conversationId)}/message`, {
      method: 'POST',
      body: JSON.stringify({
        message,
        requestTypeId: options?.requestTypeId,
        action: options?.action,
      }),
    });
  },

  switchLanguage(conversationId: string, language: SupportedLanguage): Promise<{ session: ConversationSession }> {
    return requestJson(`/api/desk/conversations/${encodeURIComponent(conversationId)}/language`, {
      method: 'POST',
      body: JSON.stringify({ language }),
    });
  },

  updateCollectedFields(
    conversationId: string,
    fields: Record<string, string>
  ): Promise<{ session: ConversationSession }> {
    return requestJson(`/api/desk/conversations/${encodeURIComponent(conversationId)}/fields`, {
      method: 'POST',
      body: JSON.stringify({ fields }),
    });
  },

  escalateConversation(
    conversationId: string,
    reason?: string,
    note?: string
  ): Promise<{ session: ConversationSession; request: ServiceRequestRecord | null }> {
    return requestJson(`/api/desk/conversations/${encodeURIComponent(conversationId)}/escalate`, {
      method: 'POST',
      body: JSON.stringify({ reason, note }),
    });
  },

  listRequests(status = 'all'): Promise<{ requests: ServiceRequestRecord[]; businessName: string }> {
    const qs = status && status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
    return requestJson(`/api/requests${qs}`);
  },

  performRequestAction(
    requestId: string,
    action: 'approve' | 'reject' | 'request_info' | 'mark_callback',
    note?: string
  ): Promise<{ request: ServiceRequestRecord }> {
    return requestJson(`/api/requests/${encodeURIComponent(requestId)}/action`, {
      method: 'POST',
      body: JSON.stringify({ action, note }),
    });
  },

  // Temporary Demo Workspace & Guided Voice Business Setup API
  createDemoWorkspace(
    language?: SupportedLanguage
  ): Promise<{ workspace: DemoWorkspace; customerKey: string }> {
    return requestJson('/api/demo/workspaces', {
      method: 'POST',
      body: JSON.stringify(language ? { language } : {}),
    });
  },

  getDemoWorkspace(token: string): Promise<{
    workspace: DemoWorkspace;
    session: ConversationSession | null;
    requests: ServiceRequestRecord[];
  }> {
    return requestJson(`/api/demo/workspaces/${encodeURIComponent(token)}`);
  },

  switchDemoSetupLanguage(
    token: string,
    language: SupportedLanguage
  ): Promise<{ workspace: DemoWorkspace }> {
    return requestJson(`/api/demo/workspaces/${encodeURIComponent(token)}/setup/language`, {
      method: 'POST',
      body: JSON.stringify({ language }),
    });
  },

  sendDemoSetupTurn(token: string, message: string): Promise<{ workspace: DemoWorkspace }> {
    return requestJson(`/api/demo/workspaces/${encodeURIComponent(token)}/setup/turn`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    });
  },

  acceptDemoSuggestion(
    token: string,
    payload: {
      kind: 'faq' | 'field';
      id: string;
      question?: string;
      answer?: string;
      label?: string;
      required?: boolean;
    }
  ): Promise<{ workspace: DemoWorkspace }> {
    return requestJson(
      `/api/demo/workspaces/${encodeURIComponent(token)}/setup/suggestions/accept`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  dismissDemoSuggestion(
    token: string,
    kind: 'faq' | 'field',
    id: string
  ): Promise<{ workspace: DemoWorkspace }> {
    return requestJson(
      `/api/demo/workspaces/${encodeURIComponent(token)}/setup/suggestions/dismiss`,
      {
        method: 'POST',
        body: JSON.stringify({ kind, id }),
      }
    );
  },

  saveDemoDraft(
    token: string,
    draftBusiness: BusinessConfig
  ): Promise<{ workspace: DemoWorkspace; validation: { ok: boolean; error?: string } }> {
    return requestJson(`/api/demo/workspaces/${encodeURIComponent(token)}/draft`, {
      method: 'PUT',
      body: JSON.stringify({ draftBusiness }),
    });
  },

  confirmDemoSetup(
    token: string,
    draftBusiness?: BusinessConfig
  ): Promise<{ workspace: DemoWorkspace }> {
    return requestJson(`/api/demo/workspaces/${encodeURIComponent(token)}/confirm`, {
      method: 'POST',
      body: JSON.stringify(draftBusiness ? { draftBusiness } : {}),
    });
  },

  openDemoLiveMonitor(token: string): Promise<{
    workspace: DemoWorkspace;
    session: ConversationSession | null;
    requests: ServiceRequestRecord[];
  }> {
    return requestJson(`/api/demo/workspaces/${encodeURIComponent(token)}/monitor`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  createDemoCustomerSession(
    token: string,
    origin: DemoSessionOrigin,
    options?: { language?: SupportedLanguage; forceNew?: boolean; customerKey?: string | null }
  ): Promise<{
    workspace: DemoWorkspace;
    business: BusinessConfig;
    session: ConversationSession;
    requests: ServiceRequestRecord[];
  }> {
    return requestJson(`/api/demo/workspaces/${encodeURIComponent(token)}/customer/session`, {
      method: 'POST',
      headers: options?.customerKey
        ? { 'x-bolodesk-customer-key': options.customerKey }
        : undefined,
      body: JSON.stringify({
        origin,
        language: options?.language,
        forceNew: options?.forceNew,
      }),
    });
  },

  sendDemoCustomerMessage(
    token: string,
    message: string,
    options?: {
      conversationId?: string;
      requestTypeId?: string;
      action?: 'confirm' | 'cancel';
      customerKey?: string | null;
    }
  ): Promise<{
    session: ConversationSession;
    request: ServiceRequestRecord | null;
    workspace: DemoWorkspace;
  }> {
    return requestJson(`/api/demo/workspaces/${encodeURIComponent(token)}/customer/message`, {
      method: 'POST',
      headers: options?.customerKey
        ? { 'x-bolodesk-customer-key': options.customerKey }
        : undefined,
      body: JSON.stringify({
        message,
        conversationId: options?.conversationId,
        requestTypeId: options?.requestTypeId,
        action: options?.action,
      }),
    });
  },

  switchDemoCustomerLanguage(
    token: string,
    language: SupportedLanguage,
    conversationId?: string,
    customerKey?: string | null
  ): Promise<{ session: ConversationSession; workspace: DemoWorkspace }> {
    return requestJson(`/api/demo/workspaces/${encodeURIComponent(token)}/customer/language`, {
      method: 'POST',
      headers: customerKey ? { 'x-bolodesk-customer-key': customerKey } : undefined,
      body: JSON.stringify({ language, conversationId }),
    });
  },

  updateDemoCollectedFields(
    token: string,
    fields: Record<string, string>,
    conversationId?: string,
    customerKey?: string | null
  ): Promise<{ session: ConversationSession; workspace: DemoWorkspace }> {
    return requestJson(`/api/demo/workspaces/${encodeURIComponent(token)}/customer/fields`, {
      method: 'POST',
      headers: customerKey ? { 'x-bolodesk-customer-key': customerKey } : undefined,
      body: JSON.stringify({ fields, conversationId }),
    });
  },

  escalateDemoConversation(
    token: string,
    reason?: string,
    note?: string,
    conversationId?: string,
    customerKey?: string | null
  ): Promise<{
    session: ConversationSession;
    request: ServiceRequestRecord | null;
    workspace: DemoWorkspace;
  }> {
    return requestJson(`/api/demo/workspaces/${encodeURIComponent(token)}/customer/escalate`, {
      method: 'POST',
      headers: customerKey ? { 'x-bolodesk-customer-key': customerKey } : undefined,
      body: JSON.stringify({ reason, note, conversationId }),
    });
  },

  performDemoRequestAction(
    token: string,
    requestId: string,
    action: 'approve' | 'reject' | 'request_info' | 'mark_callback',
    note?: string
  ): Promise<{ request: ServiceRequestRecord }> {
    return requestJson(
      `/api/demo/workspaces/${encodeURIComponent(token)}/requests/${encodeURIComponent(requestId)}/action`,
      {
        method: 'POST',
        body: JSON.stringify({ action, note }),
      }
    );
  },

  endDemoWorkspace(token: string): Promise<{ workspace: DemoWorkspace }> {
    return requestJson(`/api/demo/workspaces/${encodeURIComponent(token)}/end`, {
      method: 'POST',
    });
  },

  subscribeDemoEvents(
    token: string,
    handlers: {
      onEvent: (event: DemoSSEEvent) => void;
      onStatusChange?: (
        status: 'connecting' | 'connected' | 'reconnecting' | 'expired' | 'closed'
      ) => void;
      onDiagnostics?: (diag: { lastSeq: number; error: string | null }) => void;
    }
  ): () => void {
    let closed = false;
    let lastSeq = 0;
    let openedOnce = false;
    let fallbackTimer: number | null = null;

    const clearFallbackTimer = () => {
      if (fallbackTimer !== null) {
        window.clearInterval(fallbackTimer);
        fallbackTimer = null;
      }
    };

    const syncFromSnapshotRest = async () => {
      if (closed) return;
      try {
        const res = await this.getDemoWorkspace(token);
        if (closed) return;
        handlers.onDiagnostics?.({ lastSeq, error: null });
        handlers.onEvent({
          seq: lastSeq,
          type: 'snapshot',
          token,
          timestamp: new Date().toISOString(),
          workspace: res.workspace,
          session: res.session,
          requests: res.requests,
        });
      } catch (err) {
        if (closed) return;
        if (err instanceof ApiError && (err.status === 410 || err.status === 404)) {
          closed = true;
          clearFallbackTimer();
          source.close();
          handlers.onDiagnostics?.({ lastSeq, error: err.message });
          handlers.onStatusChange?.('expired');
          return;
        }
        handlers.onDiagnostics?.({
          lastSeq,
          error: err instanceof Error ? err.message : 'Unable to sync demo state.',
        });
      }
    };

    handlers.onStatusChange?.('connecting');
    handlers.onDiagnostics?.({ lastSeq: 0, error: null });

    const source = new EventSource(
      `/api/demo/workspaces/${encodeURIComponent(token)}/events`
    );

    const handleFrame = (raw: MessageEvent) => {
      if (closed) return;
      try {
        const parsed = JSON.parse(raw.data) as DemoSSEEvent;
        if (
          parsed.type !== 'snapshot' &&
          typeof parsed.seq === 'number' &&
          parsed.seq <= lastSeq
        ) {
          return;
        }
        if (typeof parsed.seq === 'number' && parsed.seq > 0) {
          lastSeq = parsed.seq;
        }
        clearFallbackTimer();
        handlers.onStatusChange?.('connected');
        handlers.onDiagnostics?.({ lastSeq, error: null });
        handlers.onEvent(parsed);
      } catch {
        // Ignore malformed SSE payload
      }
    };

    const eventTypes = [
      'snapshot',
      'message.created',
      'language.changed',
      'session.updated',
      'request.created',
      'demo.ended',
    ];
    for (const evType of eventTypes) {
      source.addEventListener(evType, handleFrame as EventListener);
    }

    source.onopen = () => {
      if (closed) return;
      clearFallbackTimer();
      handlers.onStatusChange?.('connected');
      handlers.onDiagnostics?.({ lastSeq, error: null });
      if (openedOnce) {
        void syncFromSnapshotRest();
      }
      openedOnce = true;
    };

    source.onerror = () => {
      if (closed) return;
      handlers.onStatusChange?.('reconnecting');
      void syncFromSnapshotRest();
      if (fallbackTimer === null && typeof window !== 'undefined') {
        fallbackTimer = window.setInterval(() => {
          void syncFromSnapshotRest();
        }, 3000);
      }
    };

    return () => {
      closed = true;
      clearFallbackTimer();
      source.close();
      handlers.onStatusChange?.('closed');
    };
  },
};

