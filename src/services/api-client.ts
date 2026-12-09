import type {
  AuditRecord,
  DisasterProfile,
  OrderItemRequest,
  ReliefCamp,
  ReliefOrder,
  RoadEdge,
  RoadNode,
  SeverityTier,
  SkuCode,
  SlaMetrics,
  SupplierWarehouse,
  Vehicle,
  WeatherRadarFeed,
} from '../../shared/types/domain.ts';
import type { DecisionTrace, OperationalBriefing } from '../../shared/types/agents.ts';
import type { Role, SessionUser } from '../../shared/types/auth.ts';
import type { BrowserRuntime } from './browser-runtime.ts';

let browserRuntimePromise: Promise<BrowserRuntime> | null = null;

/**
 * Dynamically loads the standalone browser multi-agent runtime ONLY when
 * the Express API backend is unreachable (e.g., static Netlify / GitHub Pages).
 */
export function loadBrowserRuntime(): Promise<BrowserRuntime> {
  if (!browserRuntimePromise) {
    browserRuntimePromise = import('./browser-runtime.ts').then((mod) => mod.getBrowserRuntime());
  }
  return browserRuntimePromise;
}

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  errors?: string[];
  correlationId?: string;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly problem: ProblemDetails;

  constructor(problem: ProblemDetails) {
    super(problem.detail || problem.title);
    this.status = problem.status;
    this.problem = problem;
  }
}

export interface HubScoreRow {
  warehouseId: string;
  warehouseName: string;
  totalScore: number;
  allocatedQty: number;
  rejectedReason?: string;
}

export interface HubScoreGroup {
  sku: SkuCode;
  requestedQty: number;
  rows: HubScoreRow[];
}

export interface DashboardSnapshot {
  nodes: RoadNode[];
  edges: RoadEdge[];
  warehouses: SupplierWarehouse[];
  camps: ReliefCamp[];
  fleet: Vehicle[];
  orders: ReliefOrder[];
  briefings: OperationalBriefing[];
  recentTraces: DecisionTrace[];
  latestHubScores: HubScoreGroup[];
  fleetHeld: boolean;
  routeCacheStats: { size: number; hits: number; misses: number };
}

export interface PaginatedResponse<T> {
  items: T[];
  nextCursor: string | null;
  total: number;
}

let staticRuntimeActive = false;
const modeListeners = new Set<(isStatic: boolean) => void>();

export function isStaticRuntimeMode(): boolean {
  return staticRuntimeActive;
}

export function subscribeRuntimeMode(listener: (isStatic: boolean) => void): () => void {
  modeListeners.add(listener);
  return () => {
    modeListeners.delete(listener);
  };
}

function activateStaticRuntime(): void {
  if (staticRuntimeActive) return;
  staticRuntimeActive = true;
  for (const fn of modeListeners) {
    try {
      fn(true);
    } catch {
      // ignore
    }
  }
}

async function callWithStaticFallback<T>(
  url: string,
  init: RequestInit | undefined,
  localHandler: (runtime: BrowserRuntime) => Promise<T> | T
): Promise<T> {
  if (staticRuntimeActive) {
    const runtime = await loadBrowserRuntime();
    return await localHandler(runtime);
  }

  let response: Response;
  try {
    response = await fetch(url, {
      credentials: 'include',
      ...init,
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'AegisGrid-Client',
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    // Network error / offline / static host without API server
    activateStaticRuntime();
    const runtime = await loadBrowserRuntime();
    return await localHandler(runtime);
  }

  const contentType = response.headers.get('content-type') ?? '';
  const isJson = contentType.includes('application/json') || contentType.includes('application/problem+json');

  // On Netlify Drop or static CDNs, /api/v1/* returns HTML (index.html SPA rewrite or 404 HTML page)
  if (!isJson) {
    activateStaticRuntime();
    const runtime = await loadBrowserRuntime();
    return await localHandler(runtime);
  }

  if (!response.ok) {
    let problem: ProblemDetails;
    try {
      problem = (await response.json()) as ProblemDetails;
    } catch {
      problem = {
        type: 'about:blank',
        title: response.statusText || 'Request Failed',
        status: response.status,
        detail: `HTTP ${response.status} error while calling ${url}`,
      };
    }
    throw new ApiError(problem);
  }

  return (await response.json()) as T;
}

export const apiClient = {
  getSession(): Promise<{ user: SessionUser; personas: SessionUser[] }> {
    return callWithStaticFallback(
      '/api/v1/auth/me',
      { method: 'GET' },
      (rt) => rt.getSession()
    );
  },

  switchRole(role: Role): Promise<{ user: SessionUser; personas: SessionUser[] }> {
    return callWithStaticFallback(
      '/api/v1/auth/session',
      { method: 'POST', body: JSON.stringify({ role }) },
      (rt) => rt.switchRole(role)
    );
  },

  getDashboard(): Promise<DashboardSnapshot> {
    return callWithStaticFallback(
      '/api/v1/dashboard',
      { method: 'GET' },
      (rt) => rt.getDashboard()
    );
  },

  getOrderTraces(orderId: string): Promise<{ order: ReliefOrder; traces: DecisionTrace[] }> {
    return callWithStaticFallback(
      `/api/v1/orders/${encodeURIComponent(orderId)}/traces`,
      { method: 'GET' },
      (rt) => rt.getOrderTraces(orderId)
    );
  },

  createAndDispatchOrder(payload: {
    campId: string;
    disasterProfile: DisasterProfile;
    severityTier: SeverityTier;
    items: OrderItemRequest[];
    incidentNotes: string;
  }): Promise<{ order: ReliefOrder; trace: DecisionTrace; briefing: OperationalBriefing }> {
    return callWithStaticFallback(
      '/api/v1/orders/dispatch',
      { method: 'POST', body: JSON.stringify(payload) },
      (rt) => rt.createAndDispatchOrder(payload)
    );
  },

  overrideOrder(
    orderId: string,
    payload: {
      action:
        | 'ACCEPT_REROUTE'
        | 'FORCE_MANUAL_ROUTE'
        | 'APPROVE_ESCALATION_AIRDROP'
        | 'MARK_DELIVERED';
      overrideReason: string;
      manualEdgeIds?: string[];
    }
  ): Promise<{ order: ReliefOrder }> {
    return callWithStaticFallback(
      `/api/v1/orders/${encodeURIComponent(orderId)}/override`,
      { method: 'POST', body: JSON.stringify(payload) },
      (rt) => rt.overrideOrder(orderId, payload)
    );
  },

  runDemoScenario(
    scenario:
      | 'BRIDGE_WASHOUT_REROUTE'
      | 'SPLIT_COLD_CHAIN_MEDICAL'
      | 'LANDSLIDE_ISOLATION_ESCALATION'
      | 'CONCURRENT_RESOURCE_CONTENTION'
      | 'STALE_SENSOR_FALLBACK'
      | 'RESET_DISTRICT'
  ): Promise<{ scenario: string; order?: ReliefOrder; briefing?: OperationalBriefing; message?: string }> {
    return callWithStaticFallback(
      '/api/v1/simulate/scenario',
      { method: 'POST', body: JSON.stringify({ scenario }) },
      (rt) => rt.runDemoScenario(scenario)
    );
  },

  getInventory(): Promise<{ warehouses: SupplierWarehouse[] }> {
    return callWithStaticFallback(
      '/api/v1/inventory',
      { method: 'GET' },
      (rt) => rt.getInventory()
    );
  },

  updateInventory(
    warehouseId: string,
    payload: { sku: SkuCode; quantity: number; requiresColdChain?: boolean; reason: string }
  ): Promise<{ warehouse: SupplierWarehouse }> {
    return callWithStaticFallback(
      `/api/v1/inventory/${encodeURIComponent(warehouseId)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      (rt) => rt.updateInventory(warehouseId, payload)
    );
  },

  getAuditLogs(params: {
    cursor?: string;
    limit?: number;
    search?: string;
  }): Promise<PaginatedResponse<AuditRecord>> {
    const qs = new URLSearchParams();
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.cursor) qs.set('cursor', params.cursor);
    if (params.search) qs.set('search', params.search);
    return callWithStaticFallback(
      `/api/v1/audit?${qs.toString()}`,
      { method: 'GET' },
      (rt) => rt.getAuditLogs(params)
    );
  },

  getAuditExportData(search?: string): Promise<AuditExportBundle> {
    const qs = new URLSearchParams();
    if (search && search.trim().length > 0) qs.set('search', search.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return callWithStaticFallback(
      `/api/v1/audit/export${suffix}`,
      { method: 'GET' },
      (rt) => rt.getAuditExportData(search)
    );
  },

  getWeatherRadar(): Promise<WeatherRadarFeed> {
    return callWithStaticFallback(
      '/api/v1/telemetry/radar',
      { method: 'GET' },
      (rt) => rt.getWeatherRadar()
    );
  },

  simulateEdgeHazard(payload: {
    edgeId: string;
    hazardScore: number;
  }): Promise<{ edge: RoadEdge; triggeredReroutes: string[] }> {
    return callWithStaticFallback(
      '/api/v1/telemetry/edge-hazard',
      { method: 'POST', body: JSON.stringify(payload) },
      (rt) => rt.simulateEdgeHazard(payload)
    );
  },

  toggleStaleTelemetry(stale: boolean): Promise<{ stale: boolean; affectedEdges: string[] }> {
    return callWithStaticFallback(
      '/api/v1/simulate/stale-toggle',
      { method: 'POST', body: JSON.stringify({ stale }) },
      (rt) => rt.toggleStaleTelemetry(stale)
    );
  },

  overrideFleetHold(payload: {
    action: 'HOLD_FLEET' | 'RESUME_FLEET';
    overrideReason: string;
  }): Promise<{ fleetHeld: boolean; affectedVehicles: string[] }> {
    return callWithStaticFallback(
      '/api/v1/fleet/override',
      { method: 'POST', body: JSON.stringify(payload) },
      (rt) => rt.overrideFleetHold(payload)
    );
  },
};

export interface AuditExportBundle {
  generatedAt: string;
  filterQuery: string;
  district: string;
  exportedBy: {
    actorId: string;
    role: string;
  };
  slaMetrics: SlaMetrics;
  decisionTraces: DecisionTrace[];
  auditLogs: AuditRecord[];
}
