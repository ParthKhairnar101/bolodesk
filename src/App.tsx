import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from './api/client';
import { BusinessSetupView } from './components/BusinessSetupView';
import { CustomerVoiceDeskView } from './components/CustomerVoiceDeskView';
import { DemoLiveMonitorView } from './components/DemoLiveMonitorView';
import { OwnerInboxView } from './components/OwnerInboxView';
import { TopNav } from './components/TopNav';
import { VoiceBusinessSetupView } from './components/VoiceBusinessSetupView';
import type {
  ActiveScreen,
  BusinessConfig,
  ConversationSession,
  DemoWorkspace,
  ServiceRequestRecord,
  SupportedLanguage,
} from './types';

interface ActiveTempDemoState {
  token: string;
  customerKey: string | null;
  mode: 'monitor' | 'web';
  subScreen: 'desk' | 'inbox';
  workspace: DemoWorkspace;
  business: BusinessConfig;
  session: ConversationSession | null;
  requests: ServiceRequestRecord[];
}

export default function App() {
  const urlState = useMemo(() => {
    if (typeof window === 'undefined') {
      return {
        demoToken: null as string | null,
        customerKey: null as string | null,
        isCustomerMode: false,
        initialVoiceSetup: false,
      };
    }
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode');
    const role = params.get('role');
    const demo = params.get('demo')?.trim() || null;
    const customerKey = params.get('ck')?.trim() || null;
    return {
      demoToken: demo,
      customerKey,
      isCustomerMode: mode === 'customer' || role === 'customer',
      initialVoiceSetup: mode === 'voice-setup',
    };
  }, []);

  const isCustomerMode = urlState.isCustomerMode;
  const urlDemoToken = urlState.demoToken;
  const urlCustomerKey = urlState.customerKey;

  const [activeScreen, setActiveScreen] = useState<ActiveScreen>(
    urlState.initialVoiceSetup ? 'voice_setup' : 'desk'
  );
  const [business, setBusiness] = useState<BusinessConfig | null>(null);
  const [session, setSession] = useState<ConversationSession | null>(null);
  const [requests, setRequests] = useState<ServiceRequestRecord[]>([]);
  const [focusedRequestId, setFocusedRequestId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [demoExpiredNotice, setDemoExpiredNotice] = useState<string | null>(null);
  const [activeTempDemo, setActiveTempDemo] = useState<ActiveTempDemoState | null>(null);
  const [mobileDemoOrigin, setMobileDemoOrigin] = useState<'web' | 'mobile' | null>(null);
  const [tempDemoTickMs, setTempDemoTickMs] = useState(() => Date.now());

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setDemoExpiredNotice(null);
    try {
      if (urlDemoToken && isCustomerMode) {
        // Mobile / URL-based customer joining temporary demo workspace
        const res = await api.createDemoCustomerSession(urlDemoToken, 'mobile', {
          customerKey: urlCustomerKey,
        });
        setBusiness(res.business);
        setSession(res.session);
        setRequests(res.requests);
        setMobileDemoOrigin(res.workspace.origin || 'mobile');
      } else if (urlDemoToken && !isCustomerMode) {
        // Desktop observer URL (?demo=<token>)
        const res = await api.getDemoWorkspace(urlDemoToken);
        const targetBiz = res.workspace.confirmedBusiness || res.workspace.draftBusiness;
        setActiveTempDemo({
          token: res.workspace.token,
          customerKey: urlCustomerKey,
          mode: 'monitor',
          subScreen: 'desk',
          workspace: res.workspace,
          business: targetBiz,
          session: res.session,
          requests: res.requests,
        });
      } else if (isCustomerMode) {
        const convRes = await api.createConversation();
        setBusiness(convRes.business);
        setSession(convRes.session);
      } else {
        const [convRes, reqRes] = await Promise.all([
          api.createConversation(),
          api.listRequests('all'),
        ]);
        setBusiness(convRes.business);
        setSession(convRes.session);
        setRequests(reqRes.requests);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 410) {
        setDemoExpiredNotice(err.message);
      } else {
        setLoadError(err instanceof Error ? err.message : 'Unable to connect to BoloDesk server.');
      }
    } finally {
      setLoading(false);
    }
  }, [isCustomerMode, urlCustomerKey, urlDemoToken]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  // Countdown tick if web-only temp demo was ended
  useEffect(() => {
    if (!activeTempDemo || activeTempDemo.mode !== 'web' || activeTempDemo.workspace.status !== 'ended') {
      return;
    }
    const timer = window.setInterval(() => {
      setTempDemoTickMs(Date.now());
    }, 500);
    return () => window.clearInterval(timer);
  }, [activeTempDemo]);

  const refreshRequests = useCallback(async () => {
    const reqRes = await api.listRequests('all');
    setRequests(reqRes.requests);
  }, []);

  const refreshTempDemoRequests = useCallback(async (token: string) => {
    try {
      const res = await api.getDemoWorkspace(token);
      setActiveTempDemo((prev) =>
        prev && prev.token === token
          ? {
              ...prev,
              workspace: res.workspace,
              requests: res.requests,
              session: res.session || prev.session,
            }
          : prev
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 410) {
        setDemoExpiredNotice(err.message);
        setActiveTempDemo(null);
      }
    }
  }, []);

  const handleStartNewConversation = useCallback(
    async (language?: SupportedLanguage) => {
      if (urlDemoToken && isCustomerMode) {
        const res = await api.createDemoCustomerSession(urlDemoToken, 'mobile', {
          language,
          forceNew: true,
          customerKey: urlCustomerKey,
        });
        setBusiness(res.business);
        setSession(res.session);
        setMobileDemoOrigin(res.workspace.origin || 'mobile');
        return;
      }
      if (activeTempDemo && activeTempDemo.mode === 'web') {
        const res = await api.createDemoCustomerSession(activeTempDemo.token, 'web', {
          language,
          forceNew: true,
          customerKey: activeTempDemo.customerKey,
        });
        setActiveTempDemo((prev) =>
          prev
            ? {
                ...prev,
                workspace: res.workspace,
                business: res.business,
                session: res.session,
                requests: res.requests,
              }
            : null
        );
        return;
      }
      const convRes = await api.createConversation(language);
      setBusiness(convRes.business);
      setSession(convRes.session);
    },
    [activeTempDemo, isCustomerMode, urlCustomerKey, urlDemoToken]
  );

  const handleNavigate = useCallback(
    (screen: ActiveScreen, focusRequestId?: string) => {
      if (isCustomerMode) {
        setActiveScreen('desk');
        return;
      }
      if (focusRequestId) {
        setFocusedRequestId(focusRequestId);
      }
      if (activeTempDemo && activeTempDemo.mode === 'web' && (screen === 'desk' || screen === 'inbox')) {
        setActiveTempDemo((prev) => (prev ? { ...prev, subScreen: screen } : null));
        if (screen === 'inbox') {
          void refreshTempDemoRequests(activeTempDemo.token);
        }
        return;
      }
      if (activeTempDemo) {
        setActiveTempDemo(null);
      }
      setActiveScreen(screen);
      if (screen === 'inbox') {
        refreshRequests().catch(() => {});
      }
    },
    [activeTempDemo, isCustomerMode, refreshRequests, refreshTempDemoRequests]
  );

  const handlePrimaryAction = useCallback(() => {
    if (activeTempDemo && activeTempDemo.mode === 'web') {
      if (activeTempDemo.subScreen === 'desk') {
        void handleStartNewConversation(activeTempDemo.session?.language);
      } else {
        setActiveTempDemo((prev) => (prev ? { ...prev, subScreen: 'desk' } : null));
      }
      return;
    }
    if (activeScreen === 'desk') {
      handleStartNewConversation(session?.language).catch(() => {});
    } else {
      if (activeTempDemo) setActiveTempDemo(null);
      setActiveScreen('desk');
    }
  }, [activeScreen, activeTempDemo, handleStartNewConversation, session?.language]);

  const handleRequestCreated = useCallback((newReq: ServiceRequestRecord) => {
    setRequests((prev) => {
      const exists = prev.some((r) => r.id === newReq.id);
      if (exists) {
        return prev.map((r) => (r.id === newReq.id ? newReq : r));
      }
      return [newReq, ...prev];
    });
  }, []);

  const handleTempDemoRequestCreated = useCallback((newReq: ServiceRequestRecord) => {
    setActiveTempDemo((prev) => {
      if (!prev) return null;
      const exists = prev.requests.some((r) => r.id === newReq.id);
      const nextReqs = exists
        ? prev.requests.map((r) => (r.id === newReq.id ? newReq : r))
        : [newReq, ...prev.requests];
      return { ...prev, requests: nextReqs };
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

  const handleLaunchWebDemo = useCallback(async (ws: DemoWorkspace, customerKey: string) => {
    const res = await api.createDemoCustomerSession(ws.token, 'web', { customerKey });
    setDemoExpiredNotice(null);
    setActiveTempDemo({
      token: res.workspace.token,
      customerKey,
      mode: 'web',
      subScreen: 'desk',
      workspace: res.workspace,
      business: res.business,
      session: res.session,
      requests: res.requests,
    });
  }, []);

  const handleOpenLiveMonitor = useCallback((ws: DemoWorkspace, customerKey: string) => {
    setDemoExpiredNotice(null);
    setActiveTempDemo({
      token: ws.token,
      customerKey,
      mode: 'monitor',
      subScreen: 'desk',
      workspace: ws,
      business: ws.confirmedBusiness || ws.draftBusiness,
      session: null,
      requests: [],
    });
  }, []);

  const handleEndWebDemo = useCallback(async () => {
    if (!activeTempDemo) return;
    try {
      const res = await api.endDemoWorkspace(activeTempDemo.token);
      setActiveTempDemo((prev) =>
        prev ? { ...prev, workspace: res.workspace } : null
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 410) {
        setDemoExpiredNotice(err.message);
        setActiveTempDemo(null);
      }
    }
  }, [activeTempDemo]);

  const handleExitTempDemo = useCallback(() => {
    setActiveTempDemo(null);
    setDemoExpiredNotice(null);
    setActiveScreen('desk');
    void loadWorkspace();
  }, [loadWorkspace]);

  const pendingInboxCount = useMemo(
    () =>
      requests.filter(
        (r) => r.status === 'pending' || r.status === 'escalated' || r.status === 'needs_info'
      ).length,
    [requests]
  );

  const currentScreen: ActiveScreen = isCustomerMode ? 'desk' : activeScreen;

  // Check if Web-Only demo expired after 30s countdown
  const webDemoRemainingSec = useMemo(() => {
    if (!activeTempDemo || activeTempDemo.mode !== 'web' || activeTempDemo.workspace.status !== 'ended' || !activeTempDemo.workspace.expiresAt) {
      return null;
    }
    const expMs = Date.parse(activeTempDemo.workspace.expiresAt);
    if (!Number.isFinite(expMs)) return 0;
    return Math.max(0, Math.ceil((expMs - tempDemoTickMs) / 1000));
  }, [activeTempDemo, tempDemoTickMs]);

  return (
    <div
      className={
        isCustomerMode
          ? 'h-[100dvh] overflow-hidden bg-[#FAF8F4] text-[#161B1A] flex flex-col'
          : 'min-h-screen bg-[#FAF8F4] text-[#161B1A] flex flex-col'
      }
    >
      {!isCustomerMode && (
        <TopNav
          activeScreen={
            activeTempDemo
              ? activeTempDemo.mode === 'web'
                ? activeTempDemo.subScreen
                : 'voice_setup'
              : currentScreen
          }
          onNavigate={(screen) => handleNavigate(screen)}
          onPrimaryAction={handlePrimaryAction}
          pendingInboxCount={
            activeTempDemo && activeTempDemo.mode === 'web'
              ? activeTempDemo.requests.filter(
                  (r) => r.status === 'pending' || r.status === 'escalated' || r.status === 'needs_info'
                ).length
              : pendingInboxCount
          }
        />
      )}

      <main className={isCustomerMode ? 'flex-1 min-h-0 flex flex-col overflow-hidden' : 'flex-1'}>
        {loading ? (
          <div className={isCustomerMode ? 'p-4 flex-1 flex items-center justify-center' : 'max-w-[1360px] mx-auto px-4 sm:px-8 py-12'}>
            <div className="bg-white border border-[#E6E1D6] rounded-xl p-8 text-center w-full max-w-md">
              <p className="text-sm text-[#4B5553]">Loading BoloDesk…</p>
            </div>
          </div>
        ) : demoExpiredNotice || webDemoRemainingSec === 0 ? (
          <div className={isCustomerMode ? 'p-4 flex-1 flex items-center justify-center' : 'max-w-[1360px] mx-auto px-4 sm:px-8 py-12'}>
            <div className="bg-white border border-[#E6E1D6] rounded-xl p-8 max-w-lg mx-auto text-center space-y-4">
              <h1 className="text-lg font-semibold text-[#161B1A]">Demo Session Ended</h1>
              <p className="text-sm text-[#4B5553]">
                {demoExpiredNotice ||
                  'This temporary demo workspace has ended and all temporary data has expired cleanly.'}
              </p>
              {!isCustomerMode && (
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTempDemo(null);
                      setDemoExpiredNotice(null);
                      setActiveScreen('voice_setup');
                    }}
                    className="px-4 py-2 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg cursor-pointer"
                  >
                    Start New Voice Setup
                  </button>
                  <button
                    type="button"
                    onClick={handleExitTempDemo}
                    className="px-4 py-2 text-sm font-medium text-[#161B1A] bg-white border border-[#E6E1D6] rounded-lg cursor-pointer"
                  >
                    Return to Arogya Care
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : activeTempDemo?.mode === 'monitor' ? (
          <DemoLiveMonitorView
            token={activeTempDemo.token}
            customerKey={activeTempDemo.customerKey}
            initialWorkspace={activeTempDemo.workspace}
            initialSession={activeTempDemo.session}
            initialRequests={activeTempDemo.requests}
            onExitWorkspace={handleExitTempDemo}
            onStartNewSetup={() => {
              setActiveTempDemo(null);
              setActiveScreen('voice_setup');
            }}
          />
        ) : activeTempDemo?.mode === 'web' ? (
          <div>
            {/* Isolated Web-Only Temp Demo Banner */}
            <div className="bg-[#F0FDFA] border-b border-[#CCFBF1] px-4 sm:px-8 py-2.5">
              <div className="max-w-[1360px] mx-auto flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-2 text-[#115E59]">
                  <span className="font-semibold">Temporary Web Demo Workspace</span>
                  <span aria-hidden="true">·</span>
                  <span>{activeTempDemo.business.name}</span>
                  {webDemoRemainingSec !== null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-semibold text-[#B91C1C] tabular-nums">
                        Ended — expires in {webDemoRemainingSec}s
                      </span>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleNavigate('desk')}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      activeTempDemo.subScreen === 'desk'
                        ? 'bg-[#0F766E] text-white'
                        : 'bg-white text-[#115E59] border border-[#CCFBF1]'
                    }`}
                  >
                    Demo Voice Desk
                  </button>
                  <button
                    type="button"
                    onClick={() => handleNavigate('inbox')}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      activeTempDemo.subScreen === 'inbox'
                        ? 'bg-[#0F766E] text-white'
                        : 'bg-white text-[#115E59] border border-[#CCFBF1]'
                    }`}
                  >
                    Demo Requests ({activeTempDemo.requests.length})
                  </button>
                  <button
                    type="button"
                    onClick={handleExitTempDemo}
                    className="px-2.5 py-1 rounded-md font-medium text-[#4B5553] bg-white border border-[#E6E1D6] cursor-pointer"
                  >
                    Exit Demo
                  </button>
                </div>
              </div>
            </div>

            {activeTempDemo.subScreen === 'desk' ? (
              <CustomerVoiceDeskView
                business={activeTempDemo.business}
                session={activeTempDemo.session}
                demoToken={activeTempDemo.token}
                demoCustomerKey={activeTempDemo.customerKey}
                demoOrigin={activeTempDemo.workspace.origin || 'web'}
                onEndDemo={
                  activeTempDemo.workspace.status === 'ended' ? undefined : handleEndWebDemo
                }
                onDemoExpired={(msg) => setDemoExpiredNotice(msg)}
                onSessionChange={(nextSession) =>
                  setActiveTempDemo((prev) =>
                    prev ? { ...prev, session: nextSession } : null
                  )
                }
                onRequestCreated={handleTempDemoRequestCreated}
                onNavigate={handleNavigate}
                onStartNewConversation={handleStartNewConversation}
              />
            ) : (
              <OwnerInboxView
                requests={activeTempDemo.requests}
                businessName={`${activeTempDemo.business.name} (Temporary Demo)`}
                focusedRequestId={focusedRequestId}
                onRequestsUpdated={(nextReqs) =>
                  setActiveTempDemo((prev) =>
                    prev ? { ...prev, requests: nextReqs } : null
                  )
                }
                onRefresh={() => refreshTempDemoRequests(activeTempDemo.token)}
                onPerformAction={(reqId, action, note) =>
                  api.performDemoRequestAction(activeTempDemo.token, reqId, action, note)
                }
              />
            )}
          </div>
        ) : loadError || !business ? (
          <div className={isCustomerMode ? 'p-4 flex-1 flex items-center justify-center' : 'max-w-[1360px] mx-auto px-4 sm:px-8 py-12'}>
            <div className="bg-white border border-[#E6E1D6] rounded-xl p-8 max-w-lg mx-auto text-center space-y-4">
              <h1 className="text-lg font-semibold text-[#161B1A]">Unable to Load Workspace</h1>
              <p className="text-sm text-[#4B5553]">
                {loadError || 'Business configuration could not be loaded.'}
              </p>
              <button
                type="button"
                onClick={loadWorkspace}
                className="px-4 py-2.5 min-h-[44px] text-sm font-medium text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg cursor-pointer"
              >
                Retry Connection
              </button>
            </div>
          </div>
        ) : currentScreen === 'voice_setup' ? (
          <VoiceBusinessSetupView
            onLaunchWebDemo={handleLaunchWebDemo}
            onOpenLiveMonitor={handleOpenLiveMonitor}
            onCancelToDefault={() => setActiveScreen('desk')}
          />
        ) : currentScreen === 'desk' ? (
          <CustomerVoiceDeskView
            business={business}
            session={session}
            isCustomerMode={isCustomerMode}
            demoToken={urlDemoToken && isCustomerMode ? urlDemoToken : null}
            demoCustomerKey={urlDemoToken && isCustomerMode ? urlCustomerKey : null}
            demoOrigin={urlDemoToken && isCustomerMode ? mobileDemoOrigin || 'mobile' : null}
            onDemoExpired={
              urlDemoToken && isCustomerMode ? (msg) => setDemoExpiredNotice(msg) : undefined
            }
            onSessionChange={setSession}
            onRequestCreated={handleRequestCreated}
            onNavigate={handleNavigate}
            onStartNewConversation={handleStartNewConversation}
            onLaunchMobileMonitor={handleOpenLiveMonitor}
          />
        ) : currentScreen === 'inbox' ? (
          <OwnerInboxView
            requests={requests}
            businessName={business.name}
            focusedRequestId={focusedRequestId}
            onRequestsUpdated={setRequests}
            onRefresh={refreshRequests}
          />
        ) : (
          <BusinessSetupView
            business={business}
            onBusinessSaved={handleBusinessSaved}
            onOpenVoiceSetup={() => setActiveScreen('voice_setup')}
          />
        )}
      </main>
    </div>
  );
}

