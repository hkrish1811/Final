import {
  EscalationCode,
  type AgentStepTrace,
  type DecisionTrace,
  type OperationalBriefing,
} from '../../../shared/types/agents.ts';
import {
  OrderState,
  type DisasterProfile,
  type OrderItemRequest,
  type ReliefCamp,
  type ReliefOrder,
  type RerouteProposal,
  type SubDispatchAllocation,
  type SupplierWarehouse,
  type Vehicle,
} from '../../../shared/types/domain.ts';
import { Role, type SessionUser } from '../../../shared/types/auth.ts';
import { transitionOrderState } from '../../../server/engine/state-machine.ts';
import { detectStaleNetworkEdges } from '../../../server/engine/agents/weather-hazard.agent.ts';
import { allocateInventoryAcrossHubs } from '../../../server/engine/agents/inventory-allocation.agent.ts';
import type { RouteSafetyAgent } from '../../../server/engine/agents/route-safety.agent.ts';
import { matchVehicleAndRoute } from '../../../server/engine/agents/dispatch-coordinator.agent.ts';
import type { RoadGraph } from '../../../server/engine/graph/road-graph.ts';

export const DEMO_PERSONAS: Record<Role, SessionUser> = {
  [Role.COMMANDER]: {
    id: 'cmd-01',
    name: 'Dr. Kavya Subramanian',
    title: 'Incident Logistics Commander',
    role: Role.COMMANDER,
    district: 'Wayanad DEOC Sector-IV',
  },
  [Role.DISPATCHER]: {
    id: 'dsp-02',
    name: 'Arvind Menon',
    title: 'Fleet & Route Dispatcher',
    role: Role.DISPATCHER,
    district: 'Wayanad DEOC Sector-IV',
  },
  [Role.WAREHOUSE_OPERATOR]: {
    id: 'whs-03',
    name: 'Lakshmi Nair',
    title: 'Regional Warehouse Coordinator',
    role: Role.WAREHOUSE_OPERATOR,
    district: 'Wayanad DEOC Sector-IV',
  },
  [Role.AUDITOR]: {
    id: 'aud-04',
    name: 'Raghavendra Rao',
    title: 'Relief Compliance Auditor',
    role: Role.AUDITOR,
    district: 'Wayanad DEOC Sector-IV',
  },
};

export function deterministicHex64(input: string): string {
  const seeds = [
    0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f, 0x165667b1, 0xd3a2646c,
  ];
  return seeds
    .map((seed, idx) => {
      let h = seed >>> 0;
      for (let i = 0; i < input.length; i += 1) {
        h ^= input.charCodeAt(i) + idx * 31;
        h = Math.imul(h, 16777619) >>> 0;
      }
      return h.toString(16).padStart(8, '0');
    })
    .join('');
}

export function shortId(prefix: string): string {
  const rand = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0')
    .toUpperCase();
  return `${prefix}-${rand}`;
}

export function buildBrowserBriefing(
  trace: DecisionTrace,
  opts: {
    headline: string;
    etaDeltaMin: number;
    riskScore: number;
    recommendedAction: string;
    extraTags?: string[];
  }
): OperationalBriefing {
  const rejected = trace.steps.flatMap((s) => s.rejectedAlternatives).slice(0, 6);
  const rationale = trace.steps.map((s) => `${s.agent}: ${s.summary}.`).join(' ');
  const tags = new Set<string>(opts.extraTags ?? []);
  if (trace.degradedTelemetry) tags.add('DEGRADED_TELEMETRY');
  tags.add(trace.disasterProfile);

  const severity: OperationalBriefing['severity'] =
    opts.riskScore >= 85 ? 'CRITICAL' : opts.riskScore >= 55 ? 'WARNING' : 'INFO';

  return {
    id: shortId('BRF'),
    orderId: trace.orderId,
    traceId: trace.traceId,
    createdAt: new Date().toISOString(),
    source: 'DETERMINISTIC_FALLBACK',
    severity,
    headline: opts.headline,
    rationale,
    rejectedAlternatives: rejected,
    etaDeltaMin: opts.etaDeltaMin,
    riskScore: opts.riskScore,
    recommendedAction: opts.recommendedAction,
    tags: Array.from(tags),
  };
}

export function orchestrateInBrowser(params: {
  graph: RoadGraph;
  warehouses: SupplierWarehouse[];
  fleet: Vehicle[];
  routeSafety: RouteSafetyAgent;
  orderId: string;
  camp: ReliefCamp;
  disasterProfile: DisasterProfile;
  items: OrderItemRequest[];
  actorId: string;
}):
  | {
      ok: true;
      subDispatches: SubDispatchAllocation[];
      totalDistanceKm: number;
      estimatedEtaMin: number;
      maxRouteHazard: number;
      splitAllocationUsed: boolean;
      trace: DecisionTrace;
      briefing: OperationalBriefing;
    }
  | {
      ok: false;
      code: EscalationCode;
      reason: string;
      trace: DecisionTrace;
      briefing: OperationalBriefing;
    } {
  const { graph, warehouses, fleet, routeSafety, orderId, camp, disasterProfile, items, actorId } =
    params;
  const steps: AgentStepTrace[] = [];
  const nowIso = new Date().toISOString();
  const traceId = shortId('TRC');

  const assess = transitionOrderState({
    orderId,
    from: OrderState.PENDING,
    to: OrderState.ASSESSING,
    reason: 'Triggered weather hazard and warehouse stock assessment',
    actorId,
  });
  if (!assess.ok) throw new Error(assess.error);

  const staleEdges = detectStaleNetworkEdges(graph);
  const impassableEdges = graph.getAllEdges().filter((e) => e.impassable);
  const degradedTelemetry = staleEdges.length > 0;
  steps.push({
    agent: 'WeatherHazardAgent',
    timestamp: new Date().toISOString(),
    durationMs: 2,
    outcome: degradedTelemetry ? 'WARNING' : 'OK',
    summary: degradedTelemetry
      ? `DEGRADED_TELEMETRY detected on ${staleEdges.length} edges (+20 uncertainty penalty active); ${impassableEdges.length} impassable segments excluded`
      : `District telemetry nominal across 42 segments; ${impassableEdges.length} impassable road segments flagged`,
    metrics: {
      impassableEdges: impassableEdges.length,
      staleEdges: staleEdges.length,
      degradedTelemetry,
    },
    rejectedAlternatives: impassableEdges
      .slice(0, 4)
      .map((e) => `Edge ${e.id} (${e.from}-${e.to}): H=${e.hazardScore}, ${e.hazardReason}`),
  });

  const allocation = allocateInventoryAcrossHubs({
    warehouses,
    items,
    campNodeId: camp.nodeId,
    graph,
  });

  if (!allocation.ok) {
    steps.push({
      agent: 'InventoryAllocationAgent',
      timestamp: new Date().toISOString(),
      durationMs: 2,
      outcome: 'ESCALATED',
      summary: `Regional deficit detected for ${allocation.unfulfilledItems.map((u) => `${u.sku} (short ${u.requested - u.available})`).join(', ')}`,
      metrics: { unfulfilledSkus: allocation.unfulfilledItems.length },
      rejectedAlternatives: allocation.rejectedAlternatives,
    });

    const baseTrace: Omit<DecisionTrace, 'traceHash'> = {
      traceId,
      orderId,
      disasterProfile,
      createdAt: nowIso,
      fromState: OrderState.ASSESSING,
      toState: OrderState.ESCALATED,
      degradedTelemetry,
      steps,
    };
    const trace: DecisionTrace = {
      ...baseTrace,
      traceHash: deterministicHex64(JSON.stringify(baseTrace)),
    };
    const briefing = buildBrowserBriefing(trace, {
      headline: `Escalated ${orderId}: Regional stock deficit for ${camp.name}`,
      etaDeltaMin: 0,
      riskScore: 88,
      recommendedAction: 'Request State Mutual-Aid replenishment or authorize partial dispatch override.',
      extraTags: ['ZERO_REGIONAL_STOCK'],
    });
    return {
      ok: false,
      code: EscalationCode.ZERO_REGIONAL_STOCK,
      reason: `Insufficient regional warehouse stock for ${allocation.unfulfilledItems.map((u) => u.sku).join(', ')}`,
      trace,
      briefing,
    };
  }

  steps.push({
    agent: 'InventoryAllocationAgent',
    timestamp: new Date().toISOString(),
    durationMs: 2,
    outcome: 'OK',
    summary: allocation.splitAllocationUsed
      ? `Split-order allocation across ${allocation.buckets.length} hubs (${allocation.buckets.map((b) => `${b.warehouseId}${b.coldChainRequired ? ' [Cold-Chain]' : ''}`).join(' + ')})`
      : `Single-hub allocation locked at ${allocation.buckets[0]?.warehouseId ?? 'N/A'} (score ${allocation.buckets[0]?.avgSupplierScore ?? 0})`,
    metrics: {
      hubsAllocated: allocation.buckets.length,
      splitAllocationUsed: allocation.splitAllocationUsed,
    },
    rejectedAlternatives: allocation.rejectedAlternatives,
  });

  const routing = transitionOrderState({
    orderId,
    from: OrderState.ASSESSING,
    to: OrderState.ROUTING,
    reason: 'Warehouse stock reserved across allocated hubs',
    actorId,
  });
  if (!routing.ok) throw new Error(routing.error);

  const subDispatches: SubDispatchAllocation[] = [];
  const assignedVehicles = new Set<string>();
  const routeRejected: string[] = [];
  const dispatchRejected: string[] = [];
  let totalDistanceKm = 0;
  let maxEtaMin = 0;
  let maxRouteHazard = 0;
  let totalCacheHits = 0;

  for (let i = 0; i < allocation.buckets.length; i += 1) {
    const bucket = allocation.buckets[i];
    if (!bucket) continue;
    const warehouse = warehouses.find((w) => w.id === bucket.warehouseId);
    if (!warehouse) continue;

    const match = matchVehicleAndRoute({
      bucket,
      warehouse,
      destNodeId: camp.nodeId,
      disasterProfile,
      fleet,
      alreadyAssignedVehicleIds: assignedVehicles,
      graph,
      routeSafetyAgent: routeSafety,
    });

    if (!match.ok) {
      routeRejected.push(...match.rejectedVehicles);
      steps.push({
        agent: 'RouteSafetyAgent',
        timestamp: new Date().toISOString(),
        durationMs: 3,
        outcome: 'ESCALATED',
        summary: `${match.code}: ${match.reason}`,
        metrics: { escalationCode: match.code },
        rejectedAlternatives: routeRejected,
      });
      const baseTrace: Omit<DecisionTrace, 'traceHash'> = {
        traceId,
        orderId,
        disasterProfile,
        createdAt: nowIso,
        fromState: OrderState.ROUTING,
        toState: OrderState.ESCALATED,
        degradedTelemetry,
        steps,
      };
      const trace: DecisionTrace = {
        ...baseTrace,
        traceHash: deterministicHex64(JSON.stringify(baseTrace)),
      };
      const briefing = buildBrowserBriefing(trace, {
        headline: `Escalated ${orderId}: ${camp.name} isolated — ${camp.ndrfStagingCoord.mode} staged`,
        etaDeltaMin: 0,
        riskScore: 96,
        recommendedAction: `Approve ${camp.ndrfStagingCoord.mode} launch from ${camp.ndrfStagingCoord.label} (${camp.ndrfStagingCoord.lat}, ${camp.ndrfStagingCoord.lng}).`,
        extraTags: [match.code, camp.ndrfStagingCoord.mode],
      });
      return { ok: false, code: match.code, reason: match.reason, trace, briefing };
    }

    assignedVehicles.add(match.vehicle.id);
    if (match.cacheHit) totalCacheHits += 1;
    dispatchRejected.push(...match.rejectedVehicles);
    totalDistanceKm += match.path.totalDistanceKm;
    if (match.path.estimatedEtaMin > maxEtaMin) maxEtaMin = match.path.estimatedEtaMin;
    if (match.path.maxEdgeHazard > maxRouteHazard) maxRouteHazard = match.path.maxEdgeHazard;

    subDispatches.push({
      subDispatchId: `${orderId}-S${i + 1}`,
      warehouseId: bucket.warehouseId,
      warehouseName: bucket.warehouseName,
      vehicleId: match.vehicle.id,
      vehicleCallsign: match.vehicle.callsign,
      vehicleClass: match.vehicle.vehicleClass,
      coldChainEnforced: bucket.coldChainRequired,
      items: bucket.items,
      routeNodeIds: match.path.nodeIds,
      routeEdgeIds: match.path.edgeIds,
      distanceKm: match.path.totalDistanceKm,
      estimatedEtaMin: match.path.estimatedEtaMin,
      maxEdgeHazard: match.path.maxEdgeHazard,
      supplierScore: bucket.avgSupplierScore,
    });
  }

  steps.push({
    agent: 'RouteSafetyAgent',
    timestamp: new Date().toISOString(),
    durationMs: 3,
    outcome: maxRouteHazard >= 55 ? 'WARNING' : 'OK',
    summary: `Computed ${subDispatches.length} A* safe path(s) (${Math.round(totalDistanceKm * 10) / 10} km total, peak hazard ${maxRouteHazard}/100, LRU hits ${totalCacheHits})`,
    metrics: {
      subDispatches: subDispatches.length,
      totalDistanceKm: Math.round(totalDistanceKm * 10) / 10,
      maxRouteHazard,
      cacheHits: totalCacheHits,
    },
    rejectedAlternatives: routeRejected,
  });

  steps.push({
    agent: 'DispatchCoordinatorAgent',
    timestamp: new Date().toISOString(),
    durationMs: 2,
    outcome: 'OK',
    summary: `Locked fleet unit(s) ${subDispatches.map((s) => `${s.vehicleCallsign} (${s.vehicleClass})`).join(', ')} with >=1.25x round-trip fuel reserve`,
    metrics: { vehiclesLocked: subDispatches.length, estimatedEtaMin: maxEtaMin },
    rejectedAlternatives: dispatchRejected,
  });

  const dispatched = transitionOrderState({
    orderId,
    from: OrderState.ROUTING,
    to: OrderState.DISPATCHED,
    reason: 'Safe route and eligible fleet units locked',
    actorId,
  });
  if (!dispatched.ok) throw new Error(dispatched.error);

  const baseTrace: Omit<DecisionTrace, 'traceHash'> = {
    traceId,
    orderId,
    disasterProfile,
    createdAt: nowIso,
    fromState: OrderState.ROUTING,
    toState: OrderState.DISPATCHED,
    degradedTelemetry,
    steps,
  };
  const trace: DecisionTrace = {
    ...baseTrace,
    traceHash: deterministicHex64(JSON.stringify(baseTrace)),
  };

  const extraTags: string[] = [];
  if (allocation.splitAllocationUsed) extraTags.push('SPLIT_ORDER');
  if (subDispatches.some((s) => s.coldChainEnforced)) extraTags.push('COLD_CHAIN_VERIFIED');

  const briefing = buildBrowserBriefing(trace, {
    headline: allocation.splitAllocationUsed
      ? `Split dispatch active for ${camp.name} via ${subDispatches.map((s) => s.warehouseId).join(' + ')}`
      : `Dispatched ${subDispatches[0]?.vehicleCallsign ?? 'Unit'} from ${subDispatches[0]?.warehouseId ?? 'Hub'} to ${camp.name}`,
    etaDeltaMin: 0,
    riskScore: maxRouteHazard,
    recommendedAction: `Monitor live GPS telemetry until ETA (${maxEtaMin} min); standby for WeatherHazardAgent alerts.`,
    extraTags,
  });

  return {
    ok: true,
    subDispatches,
    totalDistanceKm: Math.round(totalDistanceKm * 10) / 10,
    estimatedEtaMin: maxEtaMin,
    maxRouteHazard,
    splitAllocationUsed: allocation.splitAllocationUsed,
    trace,
    briefing,
  };
}

export function evaluateRerouteInBrowser(params: {
  graph: RoadGraph;
  routeSafety: RouteSafetyAgent;
  order: ReliefOrder;
  camp: ReliefCamp;
  vehicle: Vehicle;
  breachedEdgeId: string;
  currentAnchorNodeId: string;
}):
  | { ok: true; proposal: RerouteProposal; trace: DecisionTrace; briefing: OperationalBriefing }
  | { ok: false; code: EscalationCode; reason: string; trace: DecisionTrace; briefing: OperationalBriefing } {
  const { graph, routeSafety, order, camp, vehicle, breachedEdgeId, currentAnchorNodeId } = params;
  const steps: AgentStepTrace[] = [];
  const traceId = shortId('TRC');
  const breachedEdge = graph.getEdge(breachedEdgeId);
  const degradedTelemetry = detectStaleNetworkEdges(graph).length > 0;

  steps.push({
    agent: 'WeatherHazardAgent',
    timestamp: new Date().toISOString(),
    durationMs: 2,
    outcome: 'ESCALATED',
    summary: `Hazard threshold breached on active edge ${breachedEdgeId} (H=${breachedEdge?.hazardScore ?? 100}, ${breachedEdge?.hazardReason ?? 'Culvert collapse'})`,
    metrics: { breachedEdgeId, hazardScore: breachedEdge?.hazardScore ?? 100 },
    rejectedAlternatives: [`Original corridor via ${breachedEdgeId} marked IMPASSABLE`],
  });

  const detour = routeSafety.findSafeRoute({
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
      durationMs: 2,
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
    const trace: DecisionTrace = {
      ...baseTrace,
      traceHash: deterministicHex64(JSON.stringify(baseTrace)),
    };
    const briefing = buildBrowserBriefing(trace, {
      headline: `Escalated ${order.id}: Vehicle ${vehicle.callsign} isolated after ${breachedEdgeId} washout`,
      etaDeltaMin: 0,
      riskScore: 95,
      recommendedAction: `Hold convoy at ${currentAnchorNodeId} and activate ${camp.ndrfStagingCoord.mode} staging.`,
      extraTags: ['VEHICLE_ISOLATED', camp.ndrfStagingCoord.mode],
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
  steps.push({
    agent: 'RouteSafetyAgent',
    timestamp: new Date().toISOString(),
    durationMs: 2,
    outcome: 'WARNING',
    summary: `Computed safe upland detour via [${detour.path.edgeIds.join(' -> ')}] (+${detourDeltaKm} km, max hazard ${detour.path.maxEdgeHazard}/100)`,
    metrics: {
      detourDistanceKm: detour.path.totalDistanceKm,
      detourDeltaKm,
      maxEdgeHazard: detour.path.maxEdgeHazard,
    },
    rejectedAlternatives: [`Primary bridge edge ${breachedEdgeId} washed out (H=100)`],
  });

  const proposal: RerouteProposal = {
    triggeredByEdgeId: breachedEdgeId,
    reason: breachedEdge?.hazardReason ?? `Culvert collapse on ${breachedEdgeId}`,
    proposedRouteNodeIds: detour.path.nodeIds,
    proposedRouteEdgeIds: detour.path.edgeIds,
    detourDeltaKm,
    newEtaMin: detour.path.estimatedEtaMin,
    maxEdgeHazard: detour.path.maxEdgeHazard,
    autoAcceptDeadlineIso: new Date(Date.now() + 30_000).toISOString(),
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
  const trace: DecisionTrace = {
    ...baseTrace,
    traceHash: deterministicHex64(JSON.stringify(baseTrace)),
  };
  const briefing = buildBrowserBriefing(trace, {
    headline: `Urgent Reroute ${order.id}: ${breachedEdgeId} washed out — +${detourDeltaKm} km upland detour proposed`,
    etaDeltaMin,
    riskScore: detour.path.maxEdgeHazard,
    recommendedAction:
      'Commander: approve upland detour immediately or let the 30-second autonomous safety countdown auto-accept.',
    extraTags: ['AUTONOMOUS_REROUTE', `EDGE_${breachedEdgeId}`],
  });
  return { ok: true, proposal, trace, briefing };
}
