import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  HelpCircle,
  MessageCircle,
  PhoneCall,
  RefreshCw,
  Search,
  XCircle,
} from 'lucide-react';
import { api } from '../api/client';
import type { RequestStatus, ServiceRequestRecord, SupportedLanguage } from '../types';

const INBOX_POLL_INTERVAL_MS = 3000;

interface OwnerInboxViewProps {
  requests: ServiceRequestRecord[];
  businessName: string;
  focusedRequestId: string | null;
  onRequestsUpdated: (requests: ServiceRequestRecord[]) => void;
  onRefresh: () => Promise<void>;
  onPerformAction?: (
    requestId: string,
    action: 'approve' | 'reject' | 'request_info' | 'mark_callback',
    note?: string
  ) => Promise<{ request: ServiceRequestRecord }>;
}

const STATUS_META: Record<
  RequestStatus,
  { label: string; colorClass: string }
> = {
  pending: { label: 'Pending Review', colorClass: 'text-[#B45309]' },
  needs_info: { label: 'Needs Info', colorClass: 'text-[#0369A1]' },
  escalated: { label: 'Human Follow-up', colorClass: 'text-[#B91C1C]' },
  approved: { label: 'Approved', colorClass: 'text-[#15803D]' },
  rejected: { label: 'Rejected', colorClass: 'text-[#57534E]' },
};

const LANG_LABEL: Record<SupportedLanguage, string> = {
  en: 'English',
  hi: 'हिन्दी',
  hinglish: 'Hinglish',
  mr: 'मराठी',
};

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function StatusIcon({ status }: { status: RequestStatus }) {
  if (status === 'approved') return <CheckCircle2 className="w-3.5 h-3.5 text-[#15803D]" aria-hidden="true" />;
  if (status === 'escalated') return <AlertTriangle className="w-3.5 h-3.5 text-[#B91C1C]" aria-hidden="true" />;
  if (status === 'needs_info') return <HelpCircle className="w-3.5 h-3.5 text-[#0369A1]" aria-hidden="true" />;
  if (status === 'rejected') return <XCircle className="w-3.5 h-3.5 text-[#57534E]" aria-hidden="true" />;
  return <Clock className="w-3.5 h-3.5 text-[#B45309]" aria-hidden="true" />;
}

export function OwnerInboxView({
  requests,
  businessName,
  focusedRequestId,
  onRequestsUpdated,
  onRefresh,
  onPerformAction,
}: OwnerInboxViewProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | RequestStatus>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(focusedRequestId || requests[0]?.id || null);
  const [ownerNote, setOwnerNote] = useState('');
  const [infoPrompt, setInfoPrompt] = useState('');
  const [showInfoPromptBox, setShowInfoPromptBox] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const pollInFlightRef = useRef(false);

  const runGuardedRefresh = useCallback(
    async (showSpinner: boolean) => {
      if (pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      if (showSpinner) {
        setRefreshing(true);
      }
      try {
        await onRefresh();
      } catch {
        // Keep current list on transient background poll failure
      } finally {
        pollInFlightRef.current = false;
        if (showSpinner) {
          setRefreshing(false);
        }
      }
    },
    [onRefresh]
  );

  // Poll incoming requests every 3s while Owner Inbox is mounted and active
  useEffect(() => {
    const timer = window.setInterval(() => {
      void runGuardedRefresh(false);
    }, INBOX_POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
    };
  }, [runGuardedRefresh]);

  useEffect(() => {
    if (focusedRequestId) {
      setSelectedId(focusedRequestId);
      setStatusFilter('all');
    }
  }, [focusedRequestId]);

  const counts = useMemo(() => {
    const map: Record<string, number> = {
      all: requests.length,
      pending: 0,
      escalated: 0,
      needs_info: 0,
      approved: 0,
      rejected: 0,
    };
    for (const r of requests) {
      map[r.status] = (map[r.status] || 0) + 1;
    }
    return map;
  }, [requests]);

  const filteredRequests = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return requests.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (!q) return true;
      return (
        r.id.toLowerCase().includes(q) ||
        r.customerName.toLowerCase().includes(q) ||
        r.customerPhone.toLowerCase().includes(q) ||
        r.requestTypeName.toLowerCase().includes(q)
      );
    });
  }, [requests, statusFilter, searchQuery]);

  const selectedRequest = useMemo(() => {
    return (
      filteredRequests.find((r) => r.id === selectedId) ||
      requests.find((r) => r.id === selectedId) ||
      filteredRequests[0] ||
      null
    );
  }, [filteredRequests, requests, selectedId]);

  const handleAction = async (
    action: 'approve' | 'reject' | 'request_info' | 'mark_callback',
    noteValue?: string
  ) => {
    if (!selectedRequest || submitting) return;
    setSubmitting(true);
    setActionError(null);
    setActionFeedback(null);
    try {
      const res = onPerformAction
        ? await onPerformAction(selectedRequest.id, action, noteValue)
        : await api.performRequestAction(selectedRequest.id, action, noteValue);
      const updatedList = requests.map((r) => (r.id === res.request.id ? res.request : r));
      onRequestsUpdated(updatedList);
      await runGuardedRefresh(false);
      setOwnerNote('');
      setInfoPrompt('');
      setShowInfoPromptBox(false);
      setActionFeedback(
        action === 'request_info'
          ? `Saved internal info request note for ${res.request.id} (manual customer contact required).`
          : `Updated ${res.request.id} to ${STATUS_META[res.request.status].label}.`
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update request.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleManualRefresh = async () => {
    await runGuardedRefresh(true);
  };

  const filterTabs: Array<{ id: 'all' | RequestStatus; label: string }> = [
    { id: 'all', label: `All (${counts.all})` },
    { id: 'pending', label: `Pending (${counts.pending})` },
    { id: 'escalated', label: `Follow-up (${counts.escalated})` },
    { id: 'needs_info', label: `Needs Info (${counts.needs_info})` },
    { id: 'approved', label: `Approved (${counts.approved})` },
    { id: 'rejected', label: `Rejected (${counts.rejected})` },
  ];

  return (
    <div className="max-w-[1360px] mx-auto px-4 sm:px-8 py-6 sm:py-8">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-[#E6E1D6]">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#161B1A]">
            Owner Request Inbox
          </h1>
          <p className="mt-1 text-sm text-[#4B5553]">
            Review customer submissions, transcripts, and callback escalations for {businessName}.
          </p>
        </div>

        <button
          type="button"
          onClick={handleManualRefresh}
          disabled={refreshing}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#161B1A] bg-white border border-[#E6E1D6] hover:border-[#0F766E] rounded-lg transition-colors self-start md:self-auto cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh Inbox
        </button>
      </div>

      {/* Filter Tabs + Search Bar */}
      <div className="mt-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div
          role="tablist"
          aria-label="Filter requests by status"
          className="flex items-center gap-1 p-1 bg-[#F3EFE7] border border-[#E6E1D6] rounded-lg overflow-x-auto"
        >
          {filterTabs.map((tab) => {
            const active = statusFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
                  active
                    ? 'bg-white text-[#0F766E] shadow-xs'
                    : 'text-[#4B5553] hover:text-[#161B1A]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="relative w-full lg:w-72">
          <Search
            className="w-4 h-4 text-[#727B78] absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search name, phone, or ID…"
            className="w-full pl-9 pr-3.5 py-2 text-sm bg-white border border-[#E6E1D6] rounded-lg text-[#161B1A] placeholder:text-[#727B78] focus:outline-none focus:border-[#0F766E]"
          />
        </div>
      </div>

      {/* Master-Detail Grid */}
      <div className="mt-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left List */}
        <section
          aria-label="Submitted requests list"
          className="lg:col-span-5 bg-white border border-[#E6E1D6] rounded-xl overflow-hidden"
        >
          {filteredRequests.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm font-medium text-[#161B1A]">No requests match this view</p>
              <p className="mt-1 text-xs text-[#727B78]">
                Submit a request from the Customer Voice Desk or switch status filters.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-[#E6E1D6]">
              {filteredRequests.map((req) => {
                const isSelected = selectedRequest?.id === req.id;
                const statusInfo = STATUS_META[req.status];
                return (
                  <li key={req.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedId(req.id);
                        setActionFeedback(null);
                        setActionError(null);
                        setShowInfoPromptBox(false);
                      }}
                      className={`w-full text-left px-5 py-4 transition-colors cursor-pointer ${
                        isSelected ? 'bg-[#F0FDFA]' : 'hover:bg-[#FAF8F4]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-sm font-semibold text-[#161B1A] truncate">
                          {req.customerName}
                        </span>
                        <span className="font-mono text-xs text-[#727B78] tabular-nums shrink-0">
                          {req.id}
                        </span>
                      </div>

                      <div className="mt-1 text-xs text-[#4B5553] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span>{req.requestTypeName}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{req.customerPhone}</span>
                      </div>

                      <div className="mt-2.5 flex items-center justify-between gap-3 text-xs">
                        <span className={`inline-flex items-center gap-1.5 font-medium ${statusInfo.colorClass}`}>
                          <StatusIcon status={req.status} />
                          {statusInfo.label}
                        </span>
                        <span className="text-[11px] text-[#727B78] tabular-nums">
                          {LANG_LABEL[req.language]} · {formatDateTime(req.updatedAt)}
                        </span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Right Detail Inspector */}
        <section
          aria-label="Request details and actions"
          className="lg:col-span-7 bg-white border border-[#E6E1D6] rounded-xl"
        >
          {!selectedRequest ? (
            <div className="p-10 text-center text-sm text-[#727B78]">
              Select a request from the list to inspect customer details and conversation history.
            </div>
          ) : (
            <div className="divide-y divide-[#E6E1D6]">
              {/* Detail Header */}
              <div className="p-6 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2.5 text-xs text-[#727B78] tabular-nums">
                    <span className="font-mono font-medium text-[#161B1A]">
                      {selectedRequest.id}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{selectedRequest.requestTypeName}</span>
                    <span aria-hidden="true">·</span>
                    <span>{LANG_LABEL[selectedRequest.language]}</span>
                  </div>
                  <h2 className="mt-1.5 text-xl font-semibold text-[#161B1A]">
                    {selectedRequest.customerName}
                  </h2>
                  <p className="mt-0.5 text-sm text-[#4B5553] font-mono tabular-nums">
                    {selectedRequest.customerPhone}
                  </p>
                </div>

                <div className="flex items-center gap-2 text-sm font-medium shrink-0">
                  <StatusIcon status={selectedRequest.status} />
                  <span className={STATUS_META[selectedRequest.status].colorClass}>
                    {STATUS_META[selectedRequest.status].label}
                  </span>
                </div>
              </div>

              {/* Escalation Banner if present */}
              {selectedRequest.escalationReason && (
                <div className="px-6 py-3.5 bg-[#FEF2F2] text-xs text-[#991B1B] flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <div>
                    <span className="font-semibold">Escalation Trigger: </span>
                    <span>{selectedRequest.escalationReason}</span>
                  </div>
                </div>
              )}

              {/* Collected Structured Fields */}
              <div className="p-6">
                <h3 className="text-sm font-semibold text-[#161B1A]">
                  Captured Request Details
                </h3>
                {Object.keys(selectedRequest.fields).length === 0 ? (
                  <p className="mt-2 text-xs text-[#727B78]">
                    No structured form fields captured before escalation. See transcript below.
                  </p>
                ) : (
                  <dl className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
                    {Object.entries(selectedRequest.fields).map(([key, value]) => (
                      <div key={key} className="py-1.5 border-b border-[#F3EFE7]">
                        <dt className="text-[11px] text-[#727B78] capitalize">
                          {key.replace(/_/g, ' ')}
                        </dt>
                        <dd className="mt-0.5 text-sm font-medium text-[#161B1A] tabular-nums">
                          {value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>

              {/* Owner Actions Panel */}
              <div className="p-6 bg-[#FAF8F4] space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[#161B1A]">Owner Actions</h3>
                  {selectedRequest.ownerNote && (
                    <span className="text-xs text-[#4B5553]">
                      Last note: {selectedRequest.ownerNote}
                    </span>
                  )}
                </div>

                {selectedRequest.status === 'approved' || selectedRequest.status === 'rejected' ? (
                  <p className="text-xs text-[#4B5553] bg-white border border-[#E6E1D6] rounded-lg px-3.5 py-2.5">
                    This request is finalized as{' '}
                    <span className="font-semibold text-[#161B1A]">
                      {STATUS_META[selectedRequest.status].label}
                    </span>
                    . Further status transitions are locked to keep the audit timeline consistent.
                  </p>
                ) : (
                  <>
                    <div>
                      <label htmlFor="owner-action-note" className="block text-xs text-[#4B5553] mb-1.5">
                        Optional internal note for approval, rejection, or callback
                      </label>
                      <input
                        id="owner-action-note"
                        type="text"
                        value={ownerNote}
                        onChange={(e) => setOwnerNote(e.target.value)}
                        placeholder="e.g., Confirmed 11:00 AM with Dr. Meera"
                        className="w-full px-3.5 py-2 text-sm bg-white border border-[#E6E1D6] rounded-lg text-[#161B1A] placeholder:text-[#727B78] focus:outline-none focus:border-[#0F766E]"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleAction('approve', ownerNote)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-45 rounded-lg transition-colors cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Approve Request
                      </button>

                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleAction('reject', ownerNote)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#161B1A] bg-white border border-[#E6E1D6] hover:border-[#B91C1C] hover:text-[#B91C1C] disabled:opacity-45 rounded-lg transition-colors cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        Reject
                      </button>

                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => setShowInfoPromptBox((v) => !v)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#161B1A] bg-white border border-[#E6E1D6] hover:border-[#0369A1] hover:text-[#0369A1] disabled:opacity-45 rounded-lg transition-colors cursor-pointer"
                      >
                        <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        Request Additional Info
                      </button>

                      <button
                        type="button"
                        disabled={submitting || selectedRequest.status === 'escalated'}
                        onClick={() => handleAction('mark_callback', ownerNote)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#161B1A] bg-white border border-[#E6E1D6] hover:border-[#B45309] hover:text-[#B45309] disabled:opacity-45 rounded-lg transition-colors cursor-pointer"
                      >
                        <PhoneCall className="w-3.5 h-3.5" aria-hidden="true" />
                        {selectedRequest.status === 'escalated'
                          ? 'Already Marked for Callback'
                          : 'Mark for Callback'}
                      </button>
                    </div>

                    {showInfoPromptBox && (
                      <div className="p-4 bg-white border border-[#E6E1D6] rounded-lg space-y-2.5">
                        <label htmlFor="info-request-prompt" className="block text-xs font-medium text-[#161B1A]">
                          Internal note: what additional information do you need to collect from the customer?
                        </label>
                        <p className="text-[11px] text-[#727B78]">
                          Internal status &amp; note only — BoloDesk does not send automated messages or calls to customers. Please contact the customer manually.
                        </p>
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            id="info-request-prompt"
                            type="text"
                            value={infoPrompt}
                            onChange={(e) => setInfoPrompt(e.target.value)}
                            placeholder="e.g., Please confirm exact preferred time between 5 PM and 7 PM."
                            className="flex-1 px-3 py-2 text-sm bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg text-[#161B1A]"
                          />
                          <button
                            type="button"
                            disabled={submitting || !infoPrompt.trim()}
                            onClick={() => handleAction('request_info', infoPrompt)}
                            className="px-4 py-2 text-xs font-medium text-white bg-[#0369A1] hover:opacity-90 disabled:opacity-45 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            Save Internal Info Note
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}

                {actionError && (
                  <p className="text-xs text-[#B91C1C]">{actionError}</p>
                )}
                {actionFeedback && (
                  <p className="text-xs text-[#15803D] font-medium">{actionFeedback}</p>
                )}
              </div>

              {/* Conversation History */}
              <div className="p-6">
                <h3 className="text-sm font-semibold text-[#161B1A] flex items-center gap-2">
                  <MessageCircle className="w-4 h-4 text-[#0F766E]" aria-hidden="true" />
                  Conversation History
                </h3>
                <div className="mt-4 space-y-3 max-h-[340px] overflow-y-auto pr-1">
                  {selectedRequest.transcript.map((msg) => (
                    <div
                      key={msg.id}
                      className="p-3.5 bg-[#FAF8F4] border border-[#E6E1D6] rounded-lg"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[#727B78] tabular-nums">
                        <span className="font-medium text-[#161B1A]">
                          {msg.role === 'customer'
                            ? 'Customer'
                            : msg.role === 'owner'
                              ? 'Business Owner'
                              : 'BoloDesk Assistant'}
                        </span>
                        <span>
                          {LANG_LABEL[msg.language]} · {formatDateTime(msg.timestamp)}
                        </span>
                      </div>
                      <p className="mt-1.5 text-xs text-[#161B1A] leading-relaxed whitespace-pre-line">
                        {msg.content}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Action Timeline */}
              <div className="p-6">
                <h3 className="text-sm font-semibold text-[#161B1A]">Request Timeline</h3>
                <ul className="mt-3 space-y-2">
                  {selectedRequest.timeline.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-baseline justify-between gap-4 text-xs"
                    >
                      <span className="text-[#161B1A]">
                        <span className="font-medium capitalize">
                          {item.action.replace(/_/g, ' ')}
                        </span>
                        <span className="text-[#4B5553]"> — {item.note}</span>
                      </span>
                      <span className="text-[11px] text-[#727B78] tabular-nums shrink-0">
                        {formatDateTime(item.timestamp)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
