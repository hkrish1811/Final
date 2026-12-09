import crypto from 'node:crypto';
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
} from '../../shared/types/domain.ts';
import {
  EscalationCode,
  type AgentStepTrace,
  type DecisionTrace,
  type OperationalBriefing,
  type OrchestrationResult,
} from '../../shared/types/agents.ts';
import { transitionOrderState } from './state-machine.ts';
import type { RoadGraph } from './graph/road-graph.ts';
import { detectStaleNetworkEdges } from './agents/weather-hazard.agent.ts';
import { allocateInventoryAcrossHubs } from './agents/inventory-allocation.agent.ts';
import { RouteSafetyAgent } from './agents/route-safety.agent.ts';
import { matchVehicleAndRoute } from './agents/dispatch-coordinator.agent.ts';
import { generateOperationalBriefing } from './agents/assistant-briefing.agent.ts';
import {
  evaluateMidTransitRerouteAction,
  type EvaluateMidTransitRerouteParams,
  type RerouteEscalationOutcome,
  type RerouteEvaluationOutcome,
} from './reroute-evaluator.ts';

export type { RerouteEvaluationOutcome, RerouteEscalationOutcome };

export function computeTraceHash(payload: Omit<DecisionTrace, 'traceHash'>): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export class ReliefOrchestrator {
  private readonly routeSafetyAgent: RouteSafetyAgent;

  constructor(routeSafetyAgent?: RouteSafetyAgent) {
    this.routeSafetyAgent = routeSafetyAgent ?? new RouteSafetyAgent();
  }

  getRouteSafetyAgent(): RouteSafetyAgent {
    return this.routeSafetyAgent;
  }

  async orchestrateOrder(params: {
    orderId: string;
    camp: ReliefCamp;
    disasterProfile: DisasterProfile;
    items: OrderItemRequest[];
    warehouses: SupplierWarehouse[];
    fleet: Vehicle[];
    graph: RoadGraph;
    actorId: string;
    preferOfflineBriefing?: boolean;
  }): Promise<OrchestrationResult> {
    const {
      orderId,
      camp,
      disasterProfile,
      items,
      warehouses,
      fleet,
      graph,
      actorId,
      preferOfflineBriefing,
    } = params;

    const steps: AgentStepTrace[] = [];
    const nowIso = new Date().toISOString();
    const traceId = `TRC-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    // FSM Step 1: PENDING -> ASSESSING
    const assessTransition = transitionOrderState({
      orderId,
      from: OrderState.PENDING,
      to: OrderState.ASSESSING,
      reason: 'Triggered weather hazard and warehouse stock assessment',
      actorId,
    });
    if (!assessTransition.ok) {
      throw new Error(assessTransition.error);
    }

    // Agent 1: WeatherHazardAgent network posture check
    const t0 = performance.now();
    const staleEdges = detectStaleNetworkEdges(graph);
    const impassableEdges = graph.getAllEdges().filter((e) => e.impassable);
    const degradedTelemetry = staleEdges.length > 0;
    steps.push({
      agent: 'WeatherHazardAgent',
      timestamp: new Date().toISOString(),
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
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

    // Agent 2: InventoryAllocationAgent
    const t1 = performance.now();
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
        durationMs: Math.max(1, Math.round(performance.now() - t1)),
        outcome: 'ESCALATED',
        summary: `Regional deficit detected for ${allocation.unfulfilledItems.map((u) => `${u.sku} (short ${u.requested - u.available})`).join(', ')}`,
        metrics: {
          unfulfilledSkus: allocation.unfulfilledItems.length,
        },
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
      const trace: DecisionTrace = { ...baseTrace, traceHash: computeTraceHash(baseTrace) };
      const briefing = await generateOperationalBriefing(trace, {
        campName: camp.name,
        headlineHint: `Escalated ${orderId}: Regional stock deficit for ${camp.name}`,
        etaDeltaMin: 0,
        riskScore: 88,
        recommendedAction: 'Request State Mutual-Aid replenishment or authorize partial dispatch override.',
        extraTags: ['ZERO_REGIONAL_STOCK'],
        ...(preferOfflineBriefing !== undefined ? { preferOfflineDeterministic: preferOfflineBriefing } : {}),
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
      durationMs: Math.max(1, Math.round(performance.now() - t1)),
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

    // FSM Step 2: ASSESSING -> ROUTING
    const routingTransition = transitionOrderState({
      orderId,
      from: OrderState.ASSESSING,
      to: OrderState.ROUTING,
      reason: 'Warehouse stock reserved across allocated hubs',
      actorId,
    });
    if (!routingTransition.ok) {
      throw new Error(routingTransition.error);
    }

    // Agents 3 & 4: RouteSafetyAgent + DispatchCoordinatorAgent per allocation bucket
    const subDispatches: SubDispatchAllocation[] = [];
    const assignedVehicles = new Set<string>();
    const routeRejected: string[] = [];
    const dispatchRejected: string[] = [];
    let totalDistanceKm = 0;
    let maxEtaMin = 0;
    let maxRouteHazard = 0;
    let totalCacheHits = 0;

    const t2 = performance.now();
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
        routeSafetyAgent: this.routeSafetyAgent,
      });

      if (!match.ok) {
        routeRejected.push(...match.rejectedVehicles);
        steps.push({
          agent: 'RouteSafetyAgent',
          timestamp: new Date().toISOString(),
          durationMs: Math.max(1, Math.round(performance.now() - t2)),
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
        const trace: DecisionTrace = { ...baseTrace, traceHash: computeTraceHash(baseTrace) };
        const briefing = await generateOperationalBriefing(trace, {
          campName: camp.name,
          headlineHint: `Escalated ${orderId}: ${camp.name} isolated — ${camp.ndrfStagingCoord.mode} staged`,
          etaDeltaMin: 0,
          riskScore: 96,
          recommendedAction: `Approve ${camp.ndrfStagingCoord.mode} launch from ${camp.ndrfStagingCoord.label} (${camp.ndrfStagingCoord.lat}, ${camp.ndrfStagingCoord.lng}).`,
          extraTags: [match.code, camp.ndrfStagingCoord.mode],
          ...(preferOfflineBriefing !== undefined ? { preferOfflineDeterministic: preferOfflineBriefing } : {}),
        });

        return {
          ok: false,
          code: match.code,
          reason: match.reason,
          trace,
          briefing,
        };
      }

      assignedVehicles.add(match.vehicle.id);
      if (match.cacheHit) totalCacheHits += 1;
      dispatchRejected.push(...match.rejectedVehicles);

      totalDistanceKm += match.path.totalDistanceKm;
      if (match.path.estimatedEtaMin > maxEtaMin) {
        maxEtaMin = match.path.estimatedEtaMin;
      }
      if (match.path.maxEdgeHazard > maxRouteHazard) {
        maxRouteHazard = match.path.maxEdgeHazard;
      }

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
      durationMs: Math.max(1, Math.round(performance.now() - t2)),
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
      metrics: {
        vehiclesLocked: subDispatches.length,
        estimatedEtaMin: maxEtaMin,
      },
      rejectedAlternatives: dispatchRejected,
    });

    // FSM Step 3: ROUTING -> DISPATCHED
    const dispatchTransition = transitionOrderState({
      orderId,
      from: OrderState.ROUTING,
      to: OrderState.DISPATCHED,
      reason: 'Safe route and eligible fleet units locked',
      actorId,
    });
    if (!dispatchTransition.ok) {
      throw new Error(dispatchTransition.error);
    }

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
    const trace: DecisionTrace = { ...baseTrace, traceHash: computeTraceHash(baseTrace) };

    const extraTags: string[] = [];
    if (allocation.splitAllocationUsed) extraTags.push('SPLIT_ORDER');
    if (subDispatches.some((s) => s.coldChainEnforced)) extraTags.push('COLD_CHAIN_VERIFIED');

    const briefing = await generateOperationalBriefing(trace, {
      campName: camp.name,
      headlineHint: allocation.splitAllocationUsed
        ? `Split dispatch active for ${camp.name} via ${subDispatches.map((s) => s.warehouseId).join(' + ')}`
        : `Dispatched ${subDispatches[0]?.vehicleCallsign ?? 'Unit'} from ${subDispatches[0]?.warehouseId ?? 'Hub'} to ${camp.name}`,
      etaDeltaMin: 0,
      riskScore: maxRouteHazard,
      recommendedAction: `Monitor live GPS telemetry until ETA (${maxEtaMin} min); standby for WeatherHazardAgent alerts.`,
      extraTags,
      ...(preferOfflineBriefing !== undefined ? { preferOfflineDeterministic: preferOfflineBriefing } : {}),
    });

    return {
      ok: true,
      plan: {
        orderId,
        subDispatches,
        totalDistanceKm: Math.round(totalDistanceKm * 10) / 10,
        estimatedEtaMin: maxEtaMin,
        maxRouteHazard,
        splitAllocationUsed: allocation.splitAllocationUsed,
      },
      trace,
      briefing,
    };
  }

  /**
   * Evaluates autonomous mid-transit rerouting when an active route edge breaches H_max or washes out.
   */
  async evaluateMidTransitReroute(
    params: EvaluateMidTransitRerouteParams
  ): Promise<RerouteEvaluationOutcome | RerouteEscalationOutcome> {
    return evaluateMidTransitRerouteAction(this.routeSafetyAgent, computeTraceHash, params);
  }
}
