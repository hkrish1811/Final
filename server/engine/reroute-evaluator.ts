import crypto from 'node:crypto';
import {
  EscalationCode,
  type AgentStepTrace,
  type DecisionTrace,
  type OperationalBriefing,
} from '../../shared/types/agents.ts';
import {
  OrderState,
  type ReliefCamp,
  type ReliefOrder,
  type RerouteProposal,
  type Vehicle,
} from '../../shared/types/domain.ts';
import { generateOperationalBriefing } from './agents/assistant-briefing.agent.ts';
import type { RouteSafetyAgent } from './agents/route-safety.agent.ts';
import { detectStaleNetworkEdges } from './agents/weather-hazard.agent.ts';
import type { RoadGraph } from './graph/road-graph.ts';

export interface RerouteEvaluationOutcome {
  ok: true;
  proposal: RerouteProposal;
  trace: DecisionTrace;
  briefing: OperationalBriefing;
}

export interface RerouteEscalationOutcome {
  ok: false;
  code: EscalationCode;
  reason: string;
  trace: DecisionTrace;
  briefing: OperationalBriefing;
}

export interface EvaluateMidTransitRerouteParams {
  order: ReliefOrder;
  camp: ReliefCamp;
  vehicle: Vehicle;
  breachedEdgeId: string;
  currentAnchorNodeId: string;
  graph: RoadGraph;
  actorId: string;
  preferOfflineBriefing?: boolean;
}

/**
 * Evaluates autonomous mid-transit rerouting when an active corridor breaches H_max
 * or suffers a bridge washout, checking both safe-path existence and 1.25x fuel SLA.
 */
export async function evaluateMidTransitRerouteAction(
  routeSafetyAgent: RouteSafetyAgent,
  computeTraceHash: (payload: Omit<DecisionTrace, 'traceHash'>) => string,
  params: EvaluateMidTransitRerouteParams
): Promise<RerouteEvaluationOutcome | RerouteEscalationOutcome> {
  const {
    order,
    camp,
    vehicle,
    breachedEdgeId,
    currentAnchorNodeId,
    graph,
    actorId,
    preferOfflineBriefing,
  } = params;

  const steps: AgentStepTrace[] = [];
  const traceId = `TRC-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const breachedEdge = graph.getEdge(breachedEdgeId);
  const degradedTelemetry = detectStaleNetworkEdges(graph).length > 0;

  steps.push({
    agent: 'WeatherHazardAgent',
    timestamp: new Date().toISOString(),
    durationMs: 2,
    outcome: 'ESCALATED',
    summary: `Hazard threshold breached on active edge ${breachedEdgeId} (H=${breachedEdge?.hazardScore ?? 100}, ${breachedEdge?.hazardReason ?? 'Culvert collapse'})`,
    metrics: {
      breachedEdgeId,
      hazardScore: breachedEdge?.hazardScore ?? 100,
    },
    rejectedAlternatives: [`Original corridor via ${breachedEdgeId} marked IMPASSABLE`],
  });

  const t1 = performance.now();
  const detour = routeSafetyAgent.findSafeRoute({
    graph,
    originId: currentAnchorNodeId,
    destId: camp.nodeId,
    vehicleClass: vehicle.vehicleClass,
    disasterProfile: order.disasterProfile,
    excludedEdgeIds: new Set([breachedEdgeId]),
  });

  const originalSub =
    order.subDispatches.find((s) => s.vehicleId === vehicle.id) ?? order.subDispatches[0];
  const remainingOriginalKm = originalSub ? originalSub.distanceKm * 0.6 : 12;

  if (!detour.ok) {
    steps.push({
      agent: 'RouteSafetyAgent',
      timestamp: new Date().toISOString(),
      durationMs: Math.max(1, Math.round(performance.now() - t1)),
      outcome: 'ESCALATED',
      summary: `Vehicle ${vehicle.callsign} isolated near ${currentAnchorNodeId}; no safe detour to ${camp.name}`,
      metrics: { blockedCount: detour.blockedEdgeIds.length },
      rejectedAlternatives: detour.blockedEdgeIds.map((id) => `Blocked detour edge ${id}`),
    });

    const baseTrace: Omit<DecisionTrace, 'traceHash'> = {
      traceId,
      orderId: order.id,
      disasterProfile: order.disasterProfile,
      createdAt: new Date().toISOString(),
      fromState: OrderState.REROUTING,
      toState: OrderState.ESCALATED,
      degradedTelemetry,
      steps,
    };
    const trace: DecisionTrace = { ...baseTrace, traceHash: computeTraceHash(baseTrace) };
    const briefing = await generateOperationalBriefing(trace, {
      campName: camp.name,
      headlineHint: `Escalated ${order.id}: Vehicle ${vehicle.callsign} isolated after ${breachedEdgeId} washout`,
      etaDeltaMin: 0,
      riskScore: 95,
      recommendedAction: `Hold convoy at ${currentAnchorNodeId} and activate ${camp.ndrfStagingCoord.mode} staging.`,
      extraTags: ['VEHICLE_ISOLATED', camp.ndrfStagingCoord.mode],
      ...(preferOfflineBriefing !== undefined
        ? { preferOfflineDeterministic: preferOfflineBriefing }
        : {}),
    });

    return {
      ok: false,
      code: EscalationCode.NO_SAFE_TERRESTRIAL_ROUTE,
      reason: `No safe detour available from ${currentAnchorNodeId} to ${camp.name}`,
      trace,
      briefing,
    };
  }

  const detourDeltaKm = Math.max(
    1.2,
    Math.round((detour.path.totalDistanceKm - remainingOriginalKm) * 10) / 10
  );
  const requiredFuelKm = Math.round(detour.path.totalDistanceKm * 2 * 1.25 * 10) / 10;

  if (vehicle.fuelRangeKm < requiredFuelKm) {
    steps.push({
      agent: 'DispatchCoordinatorAgent',
      timestamp: new Date().toISOString(),
      durationMs: 1,
      outcome: 'ESCALATED',
      summary: `Detour violates fuel SLA: requires ${requiredFuelKm}km reserve vs ${vehicle.fuelRangeKm}km remaining`,
      metrics: { requiredFuelKm, fuelRangeKm: vehicle.fuelRangeKm },
      rejectedAlternatives: [`Detour path [${detour.path.edgeIds.join(' -> ')}] exceeds fuel margin`],
    });

    const baseTrace: Omit<DecisionTrace, 'traceHash'> = {
      traceId,
      orderId: order.id,
      disasterProfile: order.disasterProfile,
      createdAt: new Date().toISOString(),
      fromState: OrderState.REROUTING,
      toState: OrderState.ESCALATED,
      degradedTelemetry,
      steps,
    };
    const trace: DecisionTrace = { ...baseTrace, traceHash: computeTraceHash(baseTrace) };
    const briefing = await generateOperationalBriefing(trace, {
      campName: camp.name,
      headlineHint: `Escalated ${order.id}: Detour breaches fuel SLA for ${vehicle.callsign}`,
      etaDeltaMin: 0,
      riskScore: 86,
      recommendedAction: 'Dispatch relief fuel tender or transfer cargo at nearest safe junction.',
      extraTags: ['DETOUR_SLA_BREACH'],
      ...(preferOfflineBriefing !== undefined
        ? { preferOfflineDeterministic: preferOfflineBriefing }
        : {}),
    });

    return {
      ok: false,
      code: EscalationCode.DETOUR_SLA_BREACH,
      reason: `Detour requires ${requiredFuelKm}km fuel reserve; vehicle has ${vehicle.fuelRangeKm}km`,
      trace,
      briefing,
    };
  }

  steps.push({
    agent: 'RouteSafetyAgent',
    timestamp: new Date().toISOString(),
    durationMs: Math.max(1, Math.round(performance.now() - t1)),
    outcome: 'WARNING',
    summary: `Computed safe upland detour via [${detour.path.edgeIds.join(' -> ')}] (+${detourDeltaKm} km, max hazard ${detour.path.maxEdgeHazard}/100)`,
    metrics: {
      detourDistanceKm: detour.path.totalDistanceKm,
      detourDeltaKm,
      maxEdgeHazard: detour.path.maxEdgeHazard,
    },
    rejectedAlternatives: [`Primary bridge edge ${breachedEdgeId} washed out (H=100)`],
  });

  const autoAcceptDeadlineIso = new Date(Date.now() + 30_000).toISOString();
  const proposal: RerouteProposal = {
    triggeredByEdgeId: breachedEdgeId,
    reason: breachedEdge?.hazardReason ?? `Culvert collapse on ${breachedEdgeId}`,
    proposedRouteNodeIds: detour.path.nodeIds,
    proposedRouteEdgeIds: detour.path.edgeIds,
    detourDeltaKm,
    newEtaMin: detour.path.estimatedEtaMin,
    maxEdgeHazard: detour.path.maxEdgeHazard,
    autoAcceptDeadlineIso,
    status: 'AWAITING_APPROVAL',
  };

  const etaDeltaMin = Math.max(8, Math.round((detourDeltaKm / 26) * 60));

  const baseTrace: Omit<DecisionTrace, 'traceHash'> = {
    traceId,
    orderId: order.id,
    disasterProfile: order.disasterProfile,
    createdAt: new Date().toISOString(),
    fromState: OrderState.DISPATCHED,
    toState: OrderState.REROUTING,
    degradedTelemetry,
    steps,
  };
  const trace: DecisionTrace = { ...baseTrace, traceHash: computeTraceHash(baseTrace) };

  const briefing = await generateOperationalBriefing(trace, {
    campName: camp.name,
    headlineHint: `Urgent Reroute ${order.id}: ${breachedEdgeId} washed out — +${detourDeltaKm} km upland detour proposed`,
    etaDeltaMin,
    riskScore: detour.path.maxEdgeHazard,
    recommendedAction:
      'Commander: approve upland detour immediately or let the 30-second autonomous safety countdown auto-accept.',
    extraTags: ['AUTONOMOUS_REROUTE', `EDGE_${breachedEdgeId}`],
    ...(preferOfflineBriefing !== undefined
      ? { preferOfflineDeterministic: preferOfflineBriefing }
      : {}),
  });

  void actorId;

  return { ok: true, proposal, trace, briefing };
}
