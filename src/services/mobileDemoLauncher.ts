import type {
  BusinessConfig,
  ConversationSession,
  DemoWorkspace,
  ServiceRequestRecord,
  SupportedLanguage,
} from '../types';

export interface MobileDemoLaunchResult {
  workspace: DemoWorkspace;
  customerKey: string;
  session: ConversationSession | null;
  requests: ServiceRequestRecord[];
}

export type MobileDemoLaunchErrorCode =
  | 'already_in_flight'
  | 'already_launched'
  | 'invalid_workspace'
  | 'confirm_failed'
  | 'monitor_failed';

export class MobileDemoLaunchError extends Error {
  readonly code: MobileDemoLaunchErrorCode;

  constructor(code: MobileDemoLaunchErrorCode, message: string) {
    super(message);
    this.name = 'MobileDemoLaunchError';
    this.code = code;
  }
}

/**
 * Copies the currently active (permanent) business configuration into a draft for a
 * temporary demo workspace. Every piece of configuration is preserved verbatim —
 * business details, services, prices, FAQs and localized answers, supported languages,
 * operating hours, request types and fields, and escalation settings — while the
 * business id is replaced with the freshly generated temporary workspace business id,
 * so the permanent business (e.g. biz_arogya_dental) is never reused or modified.
 */
export function buildDemoDraftFromBusiness(
  activeBusiness: BusinessConfig,
  tempBusinessId: string
): BusinessConfig {
  if (!tempBusinessId || tempBusinessId === activeBusiness.id) {
    throw new MobileDemoLaunchError(
      'invalid_workspace',
      'Temporary demo business id is missing or reuses the permanent business id.'
    );
  }
  const draft = structuredClone(activeBusiness);
  draft.id = tempBusinessId;
  draft.updatedAt = new Date().toISOString();
  return draft;
}

export interface MobileDemoLauncherDeps {
  createDemoWorkspace: (
    language?: SupportedLanguage
  ) => Promise<{ workspace: DemoWorkspace; customerKey: string }>;
  confirmDemoSetup: (
    token: string,
    draftBusiness?: BusinessConfig
  ) => Promise<{ workspace: DemoWorkspace }>;
  openDemoLiveMonitor: (
    token: string
  ) => Promise<{
    workspace: DemoWorkspace;
    session: ConversationSession | null;
    requests: ServiceRequestRecord[];
  }>;
}

export interface MobileDemoLauncher {
  launch(
    activeBusiness: BusinessConfig,
    language?: SupportedLanguage
  ): Promise<MobileDemoLaunchResult>;
  reset(): void;
  isLaunching(): boolean;
  hasLaunched(): boolean;
}

/**
 * Sequences createDemoWorkspace -> confirmDemoSetup (with a full copy of the active
 * business config) -> openDemoLiveMonitor for the "Launch Mobile Demo + Live Monitor"
 * action on the default customer desk. Guarantees at most one launch at a time and
 * one launched workspace per launcher instance until reset().
 */
export function createMobileDemoLauncher(deps: MobileDemoLauncherDeps): MobileDemoLauncher {
  let inFlight = false;
  let launched = false;

  const launch = async (
    activeBusiness: BusinessConfig,
    language?: SupportedLanguage
  ): Promise<MobileDemoLaunchResult> => {
    if (inFlight) {
      throw new MobileDemoLaunchError(
        'already_in_flight',
        'A mobile demo launch is already in progress.'
      );
    }
    if (launched) {
      throw new MobileDemoLaunchError(
        'already_launched',
        'A mobile demo workspace has already been launched. Exit the demo before launching a new one.'
      );
    }

    inFlight = true;
    try {
      const created = await deps.createDemoWorkspace(language);
      const workspace = created?.workspace;
      const customerKey = typeof created?.customerKey === 'string' ? created.customerKey : '';
      if (
        !workspace ||
        !workspace.token ||
        workspace.status !== 'draft' ||
        !workspace.draftBusiness?.id ||
        !customerKey
      ) {
        throw new MobileDemoLaunchError(
          'invalid_workspace',
          'Demo workspace creation returned an invalid response.'
        );
      }
      if (workspace.draftBusiness.id === activeBusiness.id) {
        throw new MobileDemoLaunchError(
          'invalid_workspace',
          'Temporary demo workspace must not reuse the permanent business id.'
        );
      }

      const draft = buildDemoDraftFromBusiness(activeBusiness, workspace.draftBusiness.id);
      const confirmedRes = await deps.confirmDemoSetup(workspace.token, draft);
      const confirmedWorkspace = confirmedRes?.workspace;
      if (
        !confirmedWorkspace ||
        confirmedWorkspace.status !== 'confirmed' ||
        !confirmedWorkspace.confirmedBusiness ||
        confirmedWorkspace.confirmedBusiness.id !== workspace.draftBusiness.id
      ) {
        throw new MobileDemoLaunchError(
          'confirm_failed',
          'The business configuration could not be confirmed for the temporary demo workspace.'
        );
      }

      const monitorRes = await deps.openDemoLiveMonitor(workspace.token);
      if (!monitorRes?.workspace || monitorRes.workspace.status !== 'confirmed') {
        throw new MobileDemoLaunchError(
          'monitor_failed',
          'The Live Monitor could not be opened for the temporary demo workspace.'
        );
      }

      launched = true;
      return {
        workspace: monitorRes.workspace,
        customerKey,
        session: monitorRes.session ?? null,
        requests: monitorRes.requests ?? [],
      };
    } finally {
      inFlight = false;
    }
  };

  return {
    launch,
    reset: () => {
      launched = false;
    },
    isLaunching: () => inFlight,
    hasLaunched: () => launched,
  };
}
