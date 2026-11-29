import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api/client';
import { BusinessSetupView } from './components/BusinessSetupView';
import { CustomerVoiceDeskView } from './components/CustomerVoiceDeskView';
import { OwnerInboxView } from './components/OwnerInboxView';
import { TopNav } from './components/TopNav';
import type {
  ActiveScreen,
  BusinessConfig,
  ConversationSession,
  ServiceRequestRecord,
  SupportedLanguage,
} from './types';

export default function App() {
  const [activeScreen, setActiveScreen] = useState<ActiveScreen>('desk');
  const [business, setBusiness] = useState<BusinessConfig | null>(null);
  const [session, setSession] = useState<ConversationSession | null>(null);
  const [requests, setRequests] = useState<ServiceRequestRecord[]>([]);
  const [focusedRequestId, setFocusedRequestId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [convRes, reqRes] = await Promise.all([
        api.createConversation(),
        api.listRequests('all'),
      ]);
      setBusiness(convRes.business);
      setSession(convRes.session);
      setRequests(reqRes.requests);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to connect to BoloDesk server.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  const refreshRequests = useCallback(async () => {
    const reqRes = await api.listRequests('all');
    setRequests(reqRes.requests);
  }, []);

  const handleStartNewConversation = useCallback(async (language?: SupportedLanguage) => {
    const convRes = await api.createConversation(language);
    setBusiness(convRes.business);
    setSession(convRes.session);
  }, []);

  const handleNavigate = useCallback(
    (screen: ActiveScreen, focusRequestId?: string) => {
      if (focusRequestId) {
        setFocusedRequestId(focusRequestId);
      }
      setActiveScreen(screen);
      if (screen === 'inbox') {
        refreshRequests().catch(() => {});
      }
    },
    [refreshRequests]
  );

  const handlePrimaryAction = useCallback(() => {
    if (activeScreen === 'desk') {
      handleStartNewConversation(session?.language).catch(() => {});
    } else {
      setActiveScreen('desk');
    }
  }, [activeScreen, handleStartNewConversation, session?.language]);

  const handleRequestCreated = useCallback((newReq: ServiceRequestRecord) => {
    setRequests((prev) => {
      const exists = prev.some((r) => r.id === newReq.id);
      if (exists) {
        return prev.map((r) => (r.id === newReq.id ? newReq : r));
      }
      return [newReq, ...prev];
    });
  }, []);

  const handleBusinessSaved = useCallback(
    async (updated: BusinessConfig) => {
      setBusiness(updated);
      const preferredLang = updated.supportedLanguages.includes(session?.language || 'en')
        ? session?.language
        : updated.supportedLanguages[0];
      await handleStartNewConversation(preferredLang);
      await refreshRequests();
    },
    [handleStartNewConversation, refreshRequests, session?.language]
  );

  const pendingInboxCount = useMemo(
    () =>
      requests.filter(
        (r) => r.status === 'pending' || r.status === 'escalated' || r.status === 'needs_info'
      ).length,
    [requests]
  );

  return (
    <div className="min-h-screen bg-[#FAF8F4] text-[#161B1A] flex flex-col">
      <TopNav
        activeScreen={activeScreen}
        onNavigate={(screen) => handleNavigate(screen)}
        onPrimaryAction={handlePrimaryAction}
        pendingInboxCount={pendingInboxCount}
      />

      <main className="flex-1">
        {loading ? (
          <div className="max-w-[1360px] mx-auto px-4 sm:px-8 py-12">
            <div className="bg-white border border-[#E6E1D6] rounded-xl p-10 text-center">
              <p className="text-sm text-[#4B5553]">Loading BoloDesk workspace…</p>
            </div>
          </div>
        ) : loadError || !business ? (
          <div className="max-w-[1360px] mx-auto px-4 sm:px-8 py-12">
            <div className="bg-white border border-[#E6E1D6] rounded-xl p-8 max-w-lg mx-auto text-center space-y-4">
              <h1 className="text-lg font-semibold text-[#161B1A]">Unable to Load Workspace</h1>
              <p className="text-sm text-[#4B5553]">
                {loadError || 'Business configuration could not be loaded.'}
              </p>
              <button
                type="button"
                onClick={loadWorkspace}
                className="px-4 py-2 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg cursor-pointer"
              >
                Retry Connection
              </button>
            </div>
          </div>
        ) : activeScreen === 'desk' ? (
          <CustomerVoiceDeskView
            business={business}
            session={session}
            onSessionChange={setSession}
            onRequestCreated={handleRequestCreated}
            onNavigate={handleNavigate}
            onStartNewConversation={handleStartNewConversation}
          />
        ) : activeScreen === 'inbox' ? (
          <OwnerInboxView
            requests={requests}
            businessName={business.name}
            focusedRequestId={focusedRequestId}
            onRequestsUpdated={setRequests}
            onRefresh={refreshRequests}
          />
        ) : (
          <BusinessSetupView business={business} onBusinessSaved={handleBusinessSaved} />
        )}
      </main>
    </div>
  );
}
