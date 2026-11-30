import type {
  BusinessConfig,
  ConversationSession,
  ServiceRequestRecord,
  SupportedLanguage,
  VoiceStatus,
  VoiceSynthesizeResponse,
  VoiceTranscribeResponse,
} from '../types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
    ...init,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (data && typeof data.error === 'string' && data.error) || `Request failed (${res.status})`;
    throw new Error(message);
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
    conversationId?: string
  ): Promise<VoiceTranscribeResponse> {
    const form = new FormData();
    form.append('audio', audioBlob, 'recording.wav');
    form.append('languageHint', languageHint);
    if (conversationId) {
      form.append('conversationId', conversationId);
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
      throw new Error(message);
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
};
