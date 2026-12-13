export type SupportedLanguage = 'en' | 'hi' | 'hinglish' | 'mr';

export type FieldType = 'text' | 'phone' | 'date' | 'time' | 'select' | 'address';

export type FieldLifecycleStatus =
  | 'missing'
  | 'proposed'
  | 'validated'
  | 'confirmed'
  | 'committed';

export interface OperatingHour {
  day: string;
  open: string;
  close: string;
  closed: boolean;
}

export interface ServiceItem {
  id: string;
  name: string;
  description: string;
  duration: string;
  price: string;
  keywords: string[];
}

export interface FaqItem {
  id: string;
  question: string;
  answer: string;
  answerHi?: string;
  answerHinglish?: string;
  answerMr?: string;
  keywords: string[];
}

export interface RequestFieldConfig {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  placeholder: string;
  options: string[];
  promptEn: string;
  promptHi: string;
  promptHinglish: string;
  promptMr?: string;
}

export interface RequestTypeConfig {
  id: string;
  name: string;
  description: string;
  keywords: string[];
  confirmationLabel: string;
  fields: RequestFieldConfig[];
}

export interface EscalationRulesConfig {
  allowCustomerEscalation: boolean;
  triggerKeywords: string[];
  autoEscalateUrgentKeywords: string[];
  escalateAfterHours: boolean;
  callbackSlaText: string;
  escalationMessageEn: string;
  escalationMessageHi: string;
  escalationMessageHinglish: string;
  escalationMessageMr?: string;
}

export interface BusinessConfig {
  id: string;
  name: string;
  category: string;
  tagline: string;
  description: string;
  address: string;
  phone: string;
  supportedLanguages: SupportedLanguage[];
  operatingHours: OperatingHour[];
  services: ServiceItem[];
  faqs: FaqItem[];
  requestTypes: RequestTypeConfig[];
  escalationRules: EscalationRulesConfig;
  updatedAt: string;
}

export type ConversationWorkflowState =
  | 'idle'
  | 'collecting_fields'
  | 'awaiting_confirmation'
  | 'submitted'
  | 'escalated';

export interface ChatMessage {
  id: string;
  role: 'customer' | 'assistant' | 'system' | 'owner';
  content: string;
  language: SupportedLanguage;
  timestamp: string;
  metadata?: {
    intent?: string;
    requestId?: string;
    escalationReason?: string;
    serviceName?: string;
    candidateServices?: string[];
  };
}

export interface ConversationSession {
  id: string;
  businessId: string;
  language: SupportedLanguage;
  state: ConversationWorkflowState;
  activeRequestTypeId: string | null;
  collectedData: Record<string, string>;
  fieldStates?: Record<string, FieldLifecycleStatus>;
  pendingFieldKey: string | null;
  pendingAddressDetailKey?: string | null;
  askedOptionalKeys: string[];
  messages: ChatMessage[];
  linkedRequestId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type RequestStatus =
  | 'pending'
  | 'needs_info'
  | 'escalated'
  | 'approved'
  | 'rejected';

export interface RequestActionLog {
  id: string;
  action: 'submitted' | 'approved' | 'rejected' | 'requested_info' | 'marked_callback' | 'escalated' | 'customer_reply';
  note: string;
  actor: 'customer' | 'assistant' | 'owner';
  timestamp: string;
}

export interface ServiceRequestRecord {
  id: string;
  businessId: string;
  conversationId: string;
  requestTypeId: string;
  requestTypeName: string;
  customerName: string;
  customerPhone: string;
  language: SupportedLanguage;
  status: RequestStatus;
  escalationReason: string | null;
  ownerNote: string | null;
  fields: Record<string, string>;
  transcript: ChatMessage[];
  timeline: RequestActionLog[];
  createdAt: string;
  updatedAt: string;
}

export type ActiveScreen = 'desk' | 'inbox' | 'setup' | 'voice_setup';

export interface VoiceStatus {
  configured: boolean;
  provider: string;
  sttModel: string;
  ttsModel: string;
  maxRecordingSeconds: number;
  supportedLanguages: SupportedLanguage[];
}

export interface VoiceTranscribeResponse {
  transcript: string;
  detectedLanguage: SupportedLanguage;
  sarvamLanguageCode: string | null;
  durationSeconds: number;
  modeUsed: 'transcribe' | 'codemix';
}

export interface VoiceSynthesizeResponse {
  audioBase64: string;
  mimeType: string;
  language: SupportedLanguage;
  targetLanguageCode: 'en-IN' | 'hi-IN' | 'mr-IN';
  speaker: string;
  model: string;
}

export type DemoWorkspaceStatus = 'draft' | 'confirmed' | 'active' | 'ended';
export type DemoSessionOrigin = 'web' | 'mobile';

export interface VoiceSetupMessage {
  id: string;
  role: 'owner' | 'assistant';
  content: string;
  language: SupportedLanguage;
  timestamp: string;
}

export interface SuggestedFaqItem {
  id: string;
  question: string;
  answer: string;
  answerHi?: string;
  answerHinglish?: string;
  answerMr?: string;
  keywords: string[];
}

export interface SuggestedFieldItem {
  id: string;
  workflowName: string;
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  options: string[];
}

export interface DemoPendingSuggestions {
  faqs: SuggestedFaqItem[];
  fields: SuggestedFieldItem[];
}

export interface DemoWorkspace {
  id: string;
  token: string;
  status: DemoWorkspaceStatus;
  origin: DemoSessionOrigin | null;
  setupLanguage: SupportedLanguage;
  draftBusiness: BusinessConfig;
  setupMessages: VoiceSetupMessage[];
  missingFields: string[];
  pendingSuggestions: DemoPendingSuggestions;
  confirmedBusiness: BusinessConfig | null;
  activeConversationId: string | null;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
  expiresAt: string | null;
  lastActivityAt: string;
}

export type DemoSSEEventType =
  | 'snapshot'
  | 'message.created'
  | 'language.changed'
  | 'session.updated'
  | 'request.created'
  | 'demo.ended';

export interface DemoSSEEvent {
  seq: number;
  type: DemoSSEEventType;
  token: string;
  timestamp: string;
  workspace: DemoWorkspace;
  session: ConversationSession | null;
  requests: ServiceRequestRecord[];
  latestMessage?: ChatMessage | null;
  request?: ServiceRequestRecord | null;
}

