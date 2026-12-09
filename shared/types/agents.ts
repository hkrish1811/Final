import type {
  DisasterProfile,
  OrderState,
  SubDispatchAllocation,
} from './domain.ts';

export enum EscalationCode {
  ZERO_REGIONAL_STOCK = 'ZERO_REGIONAL_STOCK',
  NO_SAFE_TERRESTRIAL_ROUTE = 'NO_SAFE_TERRESTRIAL_ROUTE',
  NO_ELIGIBLE_VEHICLE = 'NO_ELIGIBLE_VEHICLE',
  INSUFFICIENT_FUEL_RESERVE = 'INSUFFICIENT_FUEL_RESERVE',
  DETOUR_SLA_BREACH = 'DETOUR_SLA_BREACH',
  COLD_CHAIN_UNAVAILABLE = 'COLD_CHAIN_UNAVAILABLE',
}

export type AgentName =
  | 'WeatherHazardAgent'
  | 'InventoryAllocationAgent'
  | 'RouteSafetyAgent'
  | 'DispatchCoordinatorAgent'
  | 'AssistantBriefingAgent';

export interface AgentStepTrace {
  agent: AgentName;
  timestamp: string;
  durationMs: number;
  outcome: 'OK' | 'WARNING' | 'ESCALATED';
  summary: string;
  metrics: Record<string, string | number | boolean>;
  rejectedAlternatives: string[];
}

export interface DecisionTrace {
  traceId: string;
  orderId: string;
  disasterProfile: DisasterProfile;
  createdAt: string;
  fromState: OrderState;
  toState: OrderState;
  degradedTelemetry: boolean;
  steps: AgentStepTrace[];
  traceHash: string;
}

export interface OperationalBriefing {
  id: string;
  orderId: string;
  traceId: string;
  createdAt: string;
  source: 'GEMINI_FLASH' | 'DETERMINISTIC_FALLBACK';
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  headline: string;
  rationale: string;
  rejectedAlternatives: string[];
  riskScore: number;
  etaDeltaMin: number;
  recommendedAction: string;
  tags: string[];
}

export interface DispatchPlan {
  orderId: string;
  subDispatches: SubDispatchAllocation[];
  totalDistanceKm: number;
  estimatedEtaMin: number;
  maxRouteHazard: number;
  splitAllocationUsed: boolean;
}

export type OrchestrationResult =
  | {
      ok: true;
      plan: DispatchPlan;
      trace: DecisionTrace;
      briefing: OperationalBriefing;
    }
  | {
      ok: false;
      code: EscalationCode;
      reason: string;
      trace: DecisionTrace;
      briefing: OperationalBriefing;
    };
