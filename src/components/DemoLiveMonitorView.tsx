import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  MessageSquare,
  PhoneCall,
  QrCode,
  Radio,
  RotateCcw,
  Smartphone,
  XCircle,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import type {
  ChatMessage,
  ConversationSession,
  DemoWorkspace,
  ServiceRequestRecord,
  SupportedLanguage,
} from '../types';
import { buildQrSvgPath } from '../utils/qrSvg';

interface DemoLiveMonitorViewProps {
  token: string;
  customerKey?: string | null;
  initialWorkspace: DemoWorkspace;
  initialSession: ConversationSession | null;
  initialRequests: ServiceRequestRecord[];
  onExitWorkspace: () => void;
  onStartNewSetup: () => void;
}

const LANGUAGE_LABELS: Record<SupportedLanguage, string> = {
  en: 'English',
  hi: 'हिन्दी',
  hinglish: 'Hinglish',
  mr: 'मराठी',
};

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function shortenId(val: string | null | undefined): string {
  if (!val) return 'none';
  if (val.length <= 14) return val;
  return `${val.slice(0, 6)}…${val.slice(-4)}`;
}

export function DemoLiveMonitorView({
  token,
  customerKey = null,
  initialWorkspace,
  initialSession,
  initialRequests,
  onExitWorkspace,
  onStartNewSetup,
}: DemoLiveMonitorViewProps) {
  const [workspace, setWorkspace] = useState<DemoWorkspace>(initialWorkspace);
  const [session, setSession] = useState<ConversationSession | null>(initialSession);
  const [requests, setRequests] = useState<ServiceRequestRecord[]>(initialRequests);
  const [sseStatus, setSseStatus] = useState<
    'connecting' | 'connected' | 'reconnecting' | 'expired' | 'closed'
  >('connecting');
  const [lastSeq, setLastSeq] = useState<number>(0);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [ending, setEnding] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [actionError, setActionError] = useState<string | null>(null);
  const [actingReqId, setActingReqId] = useState<string | null>(null);

  const effectiveCustomerKey = useMemo(() => {
    if (customerKey && customerKey.trim()) return customerKey.trim();
    if (typeof window !== 'undefined') {
      try {
        return window.sessionStorage.getItem(`bolodesk_demo_ck_${token}`) || '';
      } catch {
        return '';
      }
    }
    return '';
  }, [customerKey, token]);

  useEffect(() => {
    if (customerKey && customerKey.trim() && typeof window !== 'undefined') {
      try {
        window.sessionStorage.setItem(`bolodesk_demo_ck_${token}`, customerKey.trim());
      } catch {
        // Ignore storage quota errors
      }
    }
  }, [customerKey, token]);

  const mobileUrl = useMemo(() => {
    const ckParam = effectiveCustomerKey
      ? `&ck=${encodeURIComponent(effectiveCustomerKey)}`
      : '';
    if (typeof window === 'undefined') {
      return `/?demo=${encodeURIComponent(token)}&mode=customer${ckParam}`;
    }
    return `${window.location.origin}/?demo=${encodeURIComponent(token)}&mode=customer${ckParam}`;
  }, [effectiveCustomerKey, token]);

  const hostAccessNotice = useMemo(() => {
    if (typeof window === 'undefined') return null;
    const host = window.location.hostname;
    if (host.startsWith('ais-dev-')) {
      return 'You are currently on a private AI Studio preview URL (ais-dev-*). A separate phone may require Google sign-in on this host — for physical phone scanning, open BoloDesk via the Shared App URL (ais-pre-*) first.';
    }
    if (host === 'localhost' || host === '127.0.0.1') {
      return 'You are running on localhost. A separate physical phone cannot reach localhost — open via your LAN IP or deployed Shared App URL before scanning.';
    }
    return null;
  }, []);

  const qrSvg = useMemo(() => {
    try {
      return buildQrSvgPath(mobileUrl, 2);
    } catch {
      return null;
    }
  }, [mobileUrl]);

  useEffect(() => {
    setWorkspace(initialWorkspace);
    setSession(initialSession);
    setRequests(initialRequests);
  }, [initialWorkspace, initialSession, initialRequests]);

  useEffect(() => {
    let active = true;
    // Hydrate current workspace/session immediately on mount alongside SSE stream
    void api
      .getDemoWorkspace(token)
      .then((res) => {
        if (!active) return;
        setWorkspace(res.workspace);
        if (res.session) setSession(res.session);
        setRequests(res.requests);
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError && (err.status === 410 || err.status === 404)) {
          setSseStatus('expired');
        } else {
          setSyncError(err instanceof Error ? err.message : 'Initial sync failed.');
        }
      });

    const unsubscribe = api.subscribeDemoEvents(token, {
      onEvent: (ev) => {
        if (!active) return;
        setWorkspace(ev.workspace);
        if (ev.session !== undefined) {
          setSession((prev) => {
            if (!ev.session) return null;
            if (!prev || ev.session.id !== prev.id) return ev.session;
            const seen = new Set<string>();
            const mergedMessages: ChatMessage[] = [];
            for (const m of [...prev.messages, ...ev.session.messages]) {
              if (!seen.has(m.id)) {
                seen.add(m.id);
                mergedMessages.push(m);
              }
            }
            return {
              ...ev.session,
              messages: mergedMessages,
            };
          });
        }
        if (Array.isArray(ev.requests)) {
          setRequests(ev.requests);
        }
      },
      onStatusChange: (status) => {
        if (active) setSseStatus(status);
      },
      onDiagnostics: (diag) => {
        if (!active) return;
        if (diag.lastSeq > 0) setLastSeq(diag.lastSeq);
        setSyncError(diag.error);
      },
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [token]);

  // Countdown tick once workspace is ended
  useEffect(() => {
    if (workspace.status !== 'ended' || !workspace.expiresAt) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 500);
    return () => window.clearInterval(timer);
  }, [workspace.status, workspace.expiresAt]);

  const remainingSeconds = useMemo(() => {
    if (workspace.status !== 'ended' || !workspace.expiresAt) return null;
    const expMs = Date.parse(workspace.expiresAt);
    if (!Number.isFinite(expMs)) return 0;
    return Math.max(0, Math.ceil((expMs - nowMs) / 1000));
  }, [workspace.status, workspace.expiresAt, nowMs]);

  const isExpired = sseStatus === 'expired' || remainingSeconds === 0;
  const isEnded = workspace.status === 'ended' || isExpired;
  const business = workspace.confirmedBusiness || workspace.draftBusiness;

  const activeRequestType = useMemo(() => {
    if (!session?.activeRequestTypeId) return null;
    return business.requestTypes.find((rt) => rt.id === session.activeRequestTypeId) || null;
  }, [business.requestTypes, session?.activeRequestTypeId]);

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(mobileUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      setActionError('Unable to copy link automatically. Copy the URL text directly.');
    }
  };

  const handleEndDemo = async () => {
    if (ending || isEnded) return;
    setEnding(true);
    setActionError(null);
    try {
      const res = await api.endDemoWorkspace(token);
      setWorkspace(res.workspace);
    } catch (err) {
      if (err instanceof ApiError && err.status === 410) {
        setSseStatus('expired');
      } else {
        setActionError(err instanceof Error ? err.message : 'Unable to end demo session.');
      }
    } finally {
      setEnding(false);
    }
  };

  const handleDemoRequestAction = async (
    reqId: string,
    action: 'approve' | 'reject' | 'mark_callback'
  ) => {
    if (isEnded || actingReqId) return;
    setActingReqId(reqId);
    setActionError(null);
    try {
      const res = await api.performDemoRequestAction(token, reqId, action);
      setRequests((prev) => prev.map((r) => (r.id === res.request.id ? res.request : r)));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update demo request.');
    } finally {
      setActingReqId(null);
    }
  };

  if (isExpired) {
    return (
      <div className="max-w-[960px] mx-auto px-4 sm:px-8 py-12">
        <div className="bg-white border border-[#E6E1D6] rounded-xl p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-[#FEF2F2] text-[#B91C1C] flex items-center justify-center mx-auto">
            <Clock className="w-6 h-6" aria-hidden="true" />
          </div>
          <h1 className="text-xl font-semibold text-[#161B1A]">
            Temporary Demo Session Expired
          </h1>
          <p className="text-sm text-[#4B5553] max-w-md mx-auto">
            This demo workspace has ended and all temporary business data, transcripts, and demo
            requests have been removed after the 30-second expiry window.
          </p>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={onStartNewSetup}
              className="px-4 py-2 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg cursor-pointer"
            >
              Set Up Another Business by Voice
            </button>
            <button
              type="button"
              onClick={onExitWorkspace}
              className="px-4 py-2 text-sm font-medium text-[#161B1A] bg-white border border-[#E6E1D6] hover:border-[#0F766E] rounded-lg cursor-pointer"
            >
              Return to Arogya Care Desk
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1360px] mx-auto px-4 sm:px-8 py-6 sm:py-8 space-y-6">
      {/* Header Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 border-b border-[#E6E1D6]">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-[#161B1A]">
              {business.name}
            </h1>
            <span className="px-2.5 py-0.5 text-xs font-medium text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] rounded-md">
              Read-Only Live Monitor
            </span>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-medium rounded-md border ${
                sseStatus === 'connected'
                  ? 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]'
                  : 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]'
              }`}
            >
              <Radio className="w-3 h-3" aria-hidden="true" />
              {sseStatus === 'connected'
                ? 'Live Sync Connected'
                : sseStatus === 'reconnecting'
                  ? 'Reconnecting…'
                  : 'Connecting…'}
            </span>
          </div>
          <p className="mt-1 text-sm text-[#4B5553]">
            Customer voice interaction runs on mobile. This desktop view mirrors live transcript,
            captured details, and demo requests in real time without touching your microphone.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-[#727B78]">
            <span>Workspace: {shortenId(token)}</span>
            <span>·</span>
            <span>Conv: {shortenId(session?.id)}</span>
            <span>·</span>
            <span>Origin: {workspace.origin || 'pending'}</span>
            <span>·</span>
            <span>Stream: {sseStatus}</span>
            <span>·</span>
            <span>Last Seq: {lastSeq}</span>
            {syncError && (
              <>
                <span>·</span>
                <span className="text-[#B91C1C]">Sync note: {syncError}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {!isEnded ? (
            <button
              type="button"
              disabled={ending}
              onClick={handleEndDemo}
              className="px-4 py-2 text-sm font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] disabled:opacity-50 rounded-lg cursor-pointer"
            >
              {ending ? 'Ending Demo…' : 'End Demo Session'}
            </button>
          ) : (
            <div className="px-3.5 py-2 text-xs font-semibold text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-lg tabular-nums">
              Demo Ended · Purges in {remainingSeconds ?? 30}s
            </div>
          )}

          <button
            type="button"
            onClick={onExitWorkspace}
            className="px-3.5 py-2 text-xs font-medium text-[#4B5553] bg-white border border-[#E6E1D6] hover:text-[#161B1A] rounded-lg cursor-pointer"
          >
            Exit to Arogya Care
          </button>
        </div>
      </div>

      {workspace.status === 'ended' && (
        <div className="p-4 bg-[#FEF2F2] border border-[#FECACA] rounded-xl flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-[#991B1B] space-y-0.5">
            <p className="font-semibold">
              Demo session has ended (expires permanently in {remainingSeconds ?? 30} seconds).
            </p>
            <p>
              No new customer turns or request actions are accepted. Permanent Arogya Care data is
              untouched.
            </p>
          </div>
          <button
            type="button"
            onClick={onStartNewSetup}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            New Voice Setup
          </button>
        </div>
      )}

      {actionError && (
        <div className="p-3 bg-[#FEF2F2] border border-[#FECACA] rounded-lg text-xs text-[#B91C1C] flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Live Mirrored Conversation Transcript */}
        <section className="lg:col-span-7 bg-white border border-[#E6E1D6] rounded-xl flex flex-col min-h-[540px] max-h-[760px]">
          <div className="px-5 py-3.5 border-b border-[#E6E1D6] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-medium text-[#161B1A]">
              <MessageSquare className="w-4 h-4 text-[#0F766E]" aria-hidden="true" />
              <span>Live Customer Transcript</span>
            </div>
            {session && (
              <div className="flex items-center gap-2 text-xs text-[#4B5553]">
                <span>Language:</span>
                <span className="font-semibold text-[#0F766E]">
                  {LANGUAGE_LABELS[session.language]}
                </span>
                <span aria-hidden="true">·</span>
                <span className="capitalize">{session.state.replace('_', ' ')}</span>
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-5 space-y-4">
            {!session ? (
              <div className="h-full min-h-[320px] flex flex-col items-center justify-center text-center px-6 space-y-3">
                <Smartphone className="w-8 h-8 text-[#0F766E]" aria-hidden="true" />
                <p className="text-sm font-medium text-[#161B1A]">
                  Waiting for mobile customer to open the QR link…
                </p>
                <p className="text-xs text-[#4B5553] max-w-sm">
                  Scan the QR code on the right with a phone (or open the join URL on your mobile
                  browser). Every message, language change, and request will appear here live.
                </p>
              </div>
            ) : (
              session.messages.map((msg) => {
                const isCustomer = msg.role === 'customer';
                const isOwner = msg.role === 'owner';
                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isCustomer ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[85%] rounded-xl px-4 py-3 text-sm leading-relaxed whitespace-pre-line ${
                        isCustomer
                          ? 'bg-[#F0FDFA] border border-[#CCFBF1] text-[#161B1A]'
                          : isOwner
                            ? 'bg-[#FFFBEB] border border-[#FDE68A] text-[#161B1A]'
                            : 'bg-[#FAF8F4] border border-[#E6E1D6] text-[#161B1A]'
                      }`}
                    >
                      {msg.content}
                    </div>
                    <div className="mt-1 px-1 text-[11px] text-[#727B78] flex items-center gap-2 tabular-nums">
                      <span>
                        {isCustomer ? 'Customer (Mobile)' : isOwner ? 'Owner' : 'Front Desk'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{LANGUAGE_LABELS[msg.language]}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatTime(msg.timestamp)}</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="px-5 py-3 bg-[#FAF8F4] border-t border-[#E6E1D6] text-xs text-[#727B78]">
            Desktop observer mode is read-only. Customer voice/text controls remain exclusively on
            the mobile customer session.
          </div>
        </section>

        {/* Right: QR Join Card, Live Captured Fields, and Demo Inbox */}
        <aside className="lg:col-span-5 space-y-6">
          {/* QR & Join Link */}
          <div className="bg-white border border-[#E6E1D6] rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <QrCode className="w-4 h-4 text-[#0F766E]" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-[#161B1A]">Mobile Customer Join Link</h2>
            </div>

            <div className="flex flex-col sm:flex-row items-center gap-4">
              {qrSvg && (
                <div className="p-2.5 bg-white border border-[#E6E1D6] rounded-lg shrink-0">
                  <svg
                    viewBox={`0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}`}
                    className="w-36 h-36"
                    role="img"
                    aria-label="QR code for mobile customer demo"
                  >
                    <rect
                      x={0}
                      y={0}
                      width={qrSvg.viewBoxSize}
                      height={qrSvg.viewBoxSize}
                      fill="#FFFFFF"
                    />
                    <path d={qrSvg.pathData} fill="#161B1A" />
                  </svg>
                </div>
              )}

              <div className="min-w-0 flex-1 space-y-2.5 w-full">
                <p className="text-xs text-[#4B5553]">
                  Scan this QR code on your phone to start the customer voice desk for{' '}
                  <span className="font-medium text-[#161B1A]">{business.name}</span>.
                </p>
                <div className="p-2 bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg font-mono text-[11px] text-[#161B1A] break-all select-all">
                  {mobileUrl}
                </div>
                <button
                  type="button"
                  onClick={handleCopyUrl}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] hover:bg-[#CCFBF1] rounded-lg cursor-pointer"
                >
                  {copiedUrl ? (
                    <>
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Copied Link</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Copy Mobile Link</span>
                    </>
                  )}
                </button>
                {hostAccessNotice && (
                  <p className="text-[11px] text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-lg px-2.5 py-2">
                    {hostAccessNotice}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Live Captured Fields */}
          <div className="bg-white border border-[#E6E1D6] rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[#161B1A]">
              Live Captured Request Details
            </h2>
            {!session || !activeRequestType ? (
              <p className="text-xs text-[#727B78]">
                {session
                  ? 'Customer has not started a structured request workflow yet.'
                  : 'Waiting for customer conversation to start.'}
              </p>
            ) : (
              <dl className="divide-y divide-[#E6E1D6]">
                {activeRequestType.fields.map((f) => {
                  const val = session.collectedData[f.key];
                  return (
                    <div key={f.key} className="py-2 flex items-baseline justify-between gap-3">
                      <dt className="text-xs text-[#4B5553]">{f.label}</dt>
                      <dd
                        className={`text-xs font-medium text-right ${
                          val ? 'text-[#161B1A]' : 'text-[#727B78]'
                        }`}
                      >
                        {val || 'Pending'}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            )}
          </div>

          {/* Isolated Demo Owner Inbox */}
          <div className="bg-white border border-[#E6E1D6] rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#161B1A]">
                Temporary Demo Requests ({requests.length})
              </h2>
              <span className="text-[11px] text-[#727B78]">Isolated from Arogya Inbox</span>
            </div>

            {requests.length === 0 ? (
              <p className="text-xs text-[#727B78]">
                Confirmed or escalated requests from this demo session will appear here in real
                time.
              </p>
            ) : (
              <div className="space-y-3">
                {requests.map((req) => (
                  <div
                    key={req.id}
                    className="p-3.5 bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-[#161B1A]">
                          {req.requestTypeName} ·{' '}
                          <span className="font-mono">{req.id}</span>
                        </p>
                        <p className="text-[11px] text-[#4B5553]">
                          {req.customerName} · {req.customerPhone || 'Phone pending'}
                        </p>
                      </div>
                      <span className="px-2 py-0.5 text-[11px] font-medium bg-white border border-[#E6E1D6] rounded capitalize">
                        {req.status.replace('_', ' ')}
                      </span>
                    </div>

                    {req.status !== 'approved' && req.status !== 'rejected' && !isEnded && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          disabled={actingReqId === req.id}
                          onClick={() => handleDemoRequestAction(req.id, 'approve')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-[#15803D] hover:bg-[#166534] rounded-md cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={actingReqId === req.id}
                          onClick={() => handleDemoRequestAction(req.id, 'reject')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#57534E] bg-white border border-[#E6E1D6] hover:border-[#57534E] rounded-md cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                          Reject
                        </button>
                        {req.status !== 'escalated' && (
                          <button
                            type="button"
                            disabled={actingReqId === req.id}
                            onClick={() => handleDemoRequestAction(req.id, 'mark_callback')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#0F766E] bg-white border border-[#CCFBF1] hover:bg-[#F0FDFA] rounded-md cursor-pointer"
                          >
                            <PhoneCall className="w-3.5 h-3.5" aria-hidden="true" />
                            Callback
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
