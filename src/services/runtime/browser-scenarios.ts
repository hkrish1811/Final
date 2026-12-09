import {
  BridgeStatus,
  DisasterProfile,
  OrderState,
  SeverityTier,
  type AuditRecord,
  type OrderItemRequest,
  type ReliefCamp,
  type ReliefOrder,
  type Vehicle,
} from '../../../shared/types/domain.ts';
import {
  EscalationCode,
  type OperationalBriefing,
} from '../../../shared/types/agents.ts';
import type { SessionUser } from '../../../shared/types/auth.ts';
import type { RoadGraph } from '../../../server/engine/graph/road-graph.ts';
import { ingestWeatherTelemetry } from '../../../server/engine/agents/weather-hazard.agent.ts';
import { computePriorityTriageScore } from '../../../server/engine/agents/inventory-allocation.agent.ts';
import type { InventoryRepository } from '../../../server/repositories/inventory.repo.ts';
import type { FleetRepository } from '../../../server/repositories/fleet.repo.ts';
import type { OrderRepository } from '../../../server/repositories/order.repo.ts';
import { redactPii } from '../../../server/utils/pii-redactor.ts';
import { ApiError } from '../api-client.ts';
import type { TelemetryDeltaEvent } from '../../hooks/useTelemetryStream.ts';
import type {
  evaluateRerouteInBrowser,
  orchestrateInBrowser,
} from './browser-orchestrator.ts';

export type BrowserScenarioName =
  | 'BRIDGE_WASHOUT_REROUTE'
  | 'SPLIT_COLD_CHAIN_MEDICAL'
  | 'LANDSLIDE_ISOLATION_ESCALATION'
  | 'CONCURRENT_RESOURCE_CONTENTION'
  | 'STALE_SENSOR_FALLBACK'
  | 'RESET_DISTRICT';

export interface BrowserScenarioHost {
  graph: RoadGraph;
  inventory: InventoryRepository;
  fleet: FleetRepository;
  orders: OrderRepository;
  actor: SessionUser;
  orchestrate: (params: {
    orderId: string;
    camp: ReliefCamp;
    disasterProfile: DisasterProfile;
    items: OrderItemRequest[];
    actorId: string;
  }) => ReturnType<typeof orchestrateInBrowser>;
  evaluateReroute: (params: {
    order: ReliefOrder;
    camp: ReliefCamp;
    vehicle: Vehicle;
    breachedEdgeId: string;
    currentAnchorNodeId: string;
  }) => ReturnType<typeof evaluateRerouteInBrowser>;
  appendAudit: (params: {
    action: string;
    resourceId: string;
    previousState: string;
    nextState: string;
    summary: string;
    actorId?: string;
    role?: string;
    decisionTraceHash?: string;
    correlationId?: string;
  }) => AuditRecord;
  emit: (delta: Omit<TelemetryDeltaEvent, 'type' | 'timestamp'>) => void;
  scheduleAutoAccept: (orderId: string, delayMs: number, onExpire: () => void) => void;
  seedBaseline: () => void;
  toggleStaleTelemetry: (stale: boolean) => { stale: boolean; affectedEdges: string[] };
}

export async function runBrowserDemoScenario(
  host: BrowserScenarioHost,
  scenario: BrowserScenarioName
): Promise<{
  scenario: string;
  order?: ReliefOrder;
  briefing?: OperationalBriefing;
  message?: string;
}> {
  const { graph, inventory, fleet, orders, actor } = host;

  if (scenario === 'RESET_DISTRICT') {
    host.seedBaseline();
    host.appendAudit({
      action: 'DISTRICT_RESET',
      resourceId: 'DISTRICT-SECTOR-IV',
      previousState: 'SIMULATED',
      nextState: 'BASELINE_NOMINAL',
      summary: 'District topology, fleet, and warehouse stocks reset to clean baseline',
    });
    return { scenario, message: 'District operations reset to nominal baseline.' };
  }

  if (scenario === 'BRIDGE_WASHOUT_REROUTE') {
    graph.updateEdgeHazard('E-14', {
      hazardScore: 22,
      bridgeStatus: BridgeStatus.INTACT,
      impassable: false,
      sensorStale: false,
      hazardReason: 'Normal flow prior to flash-flood surge',
    });
    for (const eid of ['E-19', 'E-37', 'E-35', 'E-15', 'E-16', 'E-33']) {
      graph.updateEdgeHazard(eid, {
        hazardScore: 24,
        bridgeStatus: BridgeStatus.INTACT,
        impassable: false,
        sensorStale: false,
        hazardReason: 'Passable upland alternate corridor',
      });
    }
    const camp2 = fleet.getCamp('CAMP-2')!;
    const orderId = orders.nextOrderId();
    const nowIso = new Date().toISOString();
    const init = host.orchestrate({
      orderId,
      camp: camp2,
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
      items: [{ sku: 'WATER_PURIFICATION_KITS', quantity: 500 }],
      actorId: actor.id,
    });
    if (!init.ok) {
      throw new ApiError({
        type: 'about:blank',
        title: 'Scenario Setup Blocked',
        status: 409,
        detail: init.reason,
      });
    }
    inventory.reserveBuckets(
      init.subDispatches.map((s) => ({ warehouseId: s.warehouseId, items: s.items }))
    );
    const primarySub = init.subDispatches[0]!;
    if (!primarySub.routeEdgeIds.includes('E-14')) {
      primarySub.routeNodeIds = ['WH-A', 'J-01', 'J-02', 'J-04', 'J-08', 'CAMP-2'];
      primarySub.routeEdgeIds = ['E-01', 'E-08', 'E-11', 'E-14', 'E-35'];
      primarySub.distanceKm = 36.7;
    }
    const j04 = graph.getNode('J-04')!;
    const vehicle = fleet.assignVehicle({
      vehicleId: primarySub.vehicleId,
      orderId,
      routeEdgeIds: primarySub.routeEdgeIds,
      startNodeId: 'J-04',
      coord: { lat: j04.coord.lat, lng: j04.coord.lng },
      progressPct: 40,
    })!;

    const order: ReliefOrder = {
      id: orderId,
      campId: camp2.id,
      campName: camp2.name,
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
      severityTier: SeverityTier.CRITICAL,
      state: OrderState.DISPATCHED,
      items: [{ sku: 'WATER_PURIFICATION_KITS', quantity: 500 }],
      incidentNotes: 'Scenario 1: 500 water-purification kits 40% en route when E-14 culvert collapses.',
      priorityTriageScore: computePriorityTriageScore(camp2),
      createdAt: nowIso,
      updatedAt: nowIso,
      subDispatches: init.subDispatches,
      degradedTelemetry: false,
      overrideHistory: [],
    };

    ingestWeatherTelemetry(graph, {
      stationId: 'WS-KABINI-E14',
      edgeId: 'E-14',
      rainfallMmHr: 124,
      windSpeedKmHr: 68,
      waterloggingCm: 95,
      landslideAlert: false,
      bridgeStatus: BridgeStatus.WASHED_OUT,
      observedAt: new Date().toISOString(),
    });

    const reroute = host.evaluateReroute({
      order,
      camp: camp2,
      vehicle,
      breachedEdgeId: 'E-14',
      currentAnchorNodeId: 'J-04',
    });
    orders.saveTrace(reroute.trace);
    orders.saveBriefing(reroute.briefing);

    if (reroute.ok) {
      order.state = OrderState.REROUTING;
      order.rerouteProposal = reroute.proposal;
      order.latestBriefingId = reroute.briefing.id;
      order.updatedAt = new Date().toISOString();
      orders.saveOrder(order);
      fleet.updateVehicleTelemetry(vehicle.id, { status: 'REROUTING' });
      host.appendAudit({
        action: 'DEMO_BRIDGE_WASHOUT_REROUTE',
        resourceId: orderId,
        previousState: OrderState.DISPATCHED,
        nextState: OrderState.REROUTING,
        decisionTraceHash: reroute.trace.traceHash,
        summary: `Culvert washout on E-14 triggered autonomous detour (+${reroute.proposal.detourDeltaKm} km) for ${orderId}`,
      });

      host.scheduleAutoAccept(orderId, 30_000, () => {
        const live = orders.getOrder(orderId);
        if (!live || live.state !== OrderState.REROUTING || !live.rerouteProposal) return;
        live.state = OrderState.DISPATCHED;
        live.rerouteProposal.status = 'EXPIRED_AUTO_ACCEPTED';
        live.updatedAt = new Date().toISOString();
        if (live.subDispatches[0]) {
          live.subDispatches[0].routeNodeIds = [...live.rerouteProposal.proposedRouteNodeIds];
          live.subDispatches[0].routeEdgeIds = [...live.rerouteProposal.proposedRouteEdgeIds];
          live.subDispatches[0].estimatedEtaMin = live.rerouteProposal.newEtaMin;
          fleet.updateVehicleTelemetry(live.subDispatches[0].vehicleId, {
            status: 'EN_ROUTE',
            activeRouteEdgeIds: live.rerouteProposal.proposedRouteEdgeIds,
          });
        }
        orders.saveOrder(live);
        host.appendAudit({
          actorId: 'RouteSafetyAgent',
          role: 'SYSTEM',
          action: 'REROUTE_AUTO_ACCEPTED',
          resourceId: orderId,
          previousState: OrderState.REROUTING,
          nextState: OrderState.DISPATCHED,
          decisionTraceHash: reroute.trace.traceHash,
          summary: `30s countdown expired; autonomous upland detour auto-accepted for ${orderId}`,
        });
        host.emit({
          changedOrders: [live],
          changedVehicles: fleet.listVehicles().map((v) => redactPii(v)),
        });
      });
    }

    host.emit({ changedOrders: [order], latestBriefingId: reroute.briefing.id });
    return { scenario, order, briefing: reroute.briefing };
  }

  if (scenario === 'SPLIT_COLD_CHAIN_MEDICAL') {
    inventory.updateStock({ warehouseId: 'WH-B', sku: 'INSULIN_VIALS', quantity: 120 });
    inventory.updateStock({ warehouseId: 'WH-C', sku: 'INSULIN_VIALS', quantity: 80 });
    inventory.updateStock({ warehouseId: 'WH-A', sku: 'DRY_RATION_PACKS', quantity: 2600 });
    const whB = graph.getNode('WH-B')!;
    const whC = graph.getNode('WH-C')!;
    fleet.releaseVehicle('VEH-04', 'WH-B', { lat: whB.coord.lat, lng: whB.coord.lng });
    fleet.releaseVehicle('VEH-05', 'WH-C', { lat: whC.coord.lat, lng: whC.coord.lng });

    const camp3 = fleet.getCamp('CAMP-3')!;
    const orderId = orders.nextOrderId();
    const nowIso = new Date().toISOString();
    const result = await inventory.withAtomicLock(() =>
      host.orchestrate({
        orderId,
        camp: camp3,
        disasterProfile: DisasterProfile.MONSOON_FLOOD,
        items: [
          { sku: 'INSULIN_VIALS', quantity: 200 },
          { sku: 'DRY_RATION_PACKS', quantity: 1000 },
        ],
        actorId: actor.id,
      })
    );
    orders.saveTrace(result.trace);
    orders.saveBriefing(result.briefing);
    if (!result.ok) {
      throw new ApiError({
        type: 'about:blank',
        title: 'Cold-Chain Split Scenario Blocked',
        status: 409,
        detail: result.reason,
      });
    }
    inventory.reserveBuckets(
      result.subDispatches.map((s) => ({ warehouseId: s.warehouseId, items: s.items }))
    );
    for (const sub of result.subDispatches) {
      const origin = graph.getNode(sub.warehouseId);
      fleet.assignVehicle({
        vehicleId: sub.vehicleId,
        orderId,
        routeEdgeIds: sub.routeEdgeIds,
        startNodeId: sub.warehouseId,
        coord: origin ? { lat: origin.coord.lat, lng: origin.coord.lng } : { lat: 11.61, lng: 76.08 },
        progressPct: 18,
      });
    }
    const order: ReliefOrder = {
      id: orderId,
      campId: camp3.id,
      campName: camp3.name,
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
      severityTier: SeverityTier.CRITICAL,
      state: OrderState.DISPATCHED,
      items: [
        { sku: 'INSULIN_VIALS', quantity: 200 },
        { sku: 'DRY_RATION_PACKS', quantity: 1000 },
      ],
      incidentNotes: 'Scenario 2: Split-warehouse cold-chain fulfilment across WH-B, WH-C, WH-A.',
      priorityTriageScore: computePriorityTriageScore(camp3),
      createdAt: nowIso,
      updatedAt: nowIso,
      subDispatches: result.subDispatches,
      degradedTelemetry: result.trace.degradedTelemetry,
      overrideHistory: [],
      latestBriefingId: result.briefing.id,
    };
    orders.saveOrder(order);
    host.appendAudit({
      action: 'DEMO_SPLIT_COLD_CHAIN_MEDICAL',
      resourceId: orderId,
      previousState: OrderState.ROUTING,
      nextState: OrderState.DISPATCHED,
      decisionTraceHash: result.trace.traceHash,
      summary: `Synchronized split dispatch ${orderId} across ${result.subDispatches.map((s) => s.warehouseId).join(' + ')}`,
    });
    return { scenario, order, briefing: result.briefing };
  }

  if (scenario === 'LANDSLIDE_ISOLATION_ESCALATION') {
    for (const edgeId of ['E-41', 'E-42']) {
      ingestWeatherTelemetry(graph, {
        stationId: `WS-SLOPE-${edgeId}`,
        edgeId,
        rainfallMmHr: 146,
        windSpeedKmHr: 74,
        waterloggingCm: 55,
        landslideAlert: true,
        bridgeStatus: BridgeStatus.DEGRADED,
        observedAt: new Date().toISOString(),
      });
    }
    const camp5 = fleet.getCamp('CAMP-5')!;
    const orderId = orders.nextOrderId();
    const nowIso = new Date().toISOString();
    const result = host.orchestrate({
      orderId,
      camp: camp5,
      disasterProfile: DisasterProfile.LANDSLIDE,
      items: [
        { sku: 'MEDICAL_TRAUMA_KITS', quantity: 120 },
        { sku: 'WATER_PURIFICATION_KITS', quantity: 250 },
      ],
      actorId: actor.id,
    });
    orders.saveTrace(result.trace);
    orders.saveBriefing(result.briefing);

    const order: ReliefOrder = {
      id: orderId,
      campId: camp5.id,
      campName: camp5.name,
      disasterProfile: DisasterProfile.LANDSLIDE,
      severityTier: SeverityTier.CRITICAL,
      state: OrderState.ESCALATED,
      items: [
        { sku: 'MEDICAL_TRAUMA_KITS', quantity: 120 },
        { sku: 'WATER_PURIFICATION_KITS', quantity: 250 },
      ],
      incidentNotes:
        'Scenario 3: Major slope failure blocked E-41 & E-42 (H >= 85); NDRF air-drop staged.',
      priorityTriageScore: computePriorityTriageScore(camp5),
      createdAt: nowIso,
      updatedAt: nowIso,
      subDispatches: [],
      escalation: {
        code: !result.ok ? result.code : EscalationCode.NO_SAFE_TERRESTRIAL_ROUTE,
        reason: !result.ok
          ? result.reason
          : 'All hillside ingress paths exceeded landslide hazard threshold',
        stagingMode: camp5.ndrfStagingCoord.mode,
        stagingCoord: {
          lat: camp5.ndrfStagingCoord.lat,
          lng: camp5.ndrfStagingCoord.lng,
          label: camp5.ndrfStagingCoord.label,
        },
      },
      degradedTelemetry: result.trace.degradedTelemetry,
      overrideHistory: [],
      latestBriefingId: result.briefing.id,
    };
    orders.saveOrder(order);
    host.appendAudit({
      action: 'DEMO_LANDSLIDE_ESCALATION',
      resourceId: orderId,
      previousState: OrderState.ROUTING,
      nextState: OrderState.ESCALATED,
      decisionTraceHash: result.trace.traceHash,
      summary: `Camp ${camp5.name} isolated (E-41/E-42 H>=85); ${orderId} escalated for ${camp5.ndrfStagingCoord.mode}`,
    });
    return { scenario, order, briefing: result.briefing };
  }

  if (scenario === 'CONCURRENT_RESOURCE_CONTENTION') {
    inventory.updateStock({ warehouseId: 'WH-A', sku: 'TARPAULIN_SHEETS', quantity: 180 });
    inventory.updateStock({ warehouseId: 'WH-B', sku: 'TARPAULIN_SHEETS', quantity: 0 });
    inventory.updateStock({ warehouseId: 'WH-C', sku: 'TARPAULIN_SHEETS', quantity: 0 });
    inventory.updateStock({ warehouseId: 'WH-D', sku: 'TARPAULIN_SHEETS', quantity: 120 });

    const contenders = [fleet.getCamp('CAMP-2')!, fleet.getCamp('CAMP-6')!].sort(
      (a, b) => computePriorityTriageScore(b) - computePriorityTriageScore(a)
    );

    let winnerOrder: ReliefOrder | undefined;
    await inventory.withAtomicLock(() => {
      for (const camp of contenders) {
        const orderId = orders.nextOrderId();
        const nowIso = new Date().toISOString();
        const result = host.orchestrate({
          orderId,
          camp,
          disasterProfile: DisasterProfile.CYCLONE,
          items: [{ sku: 'TARPAULIN_SHEETS', quantity: 300 }],
          actorId: actor.id,
        });
        orders.saveTrace(result.trace);
        orders.saveBriefing(result.briefing);

        if (result.ok) {
          inventory.reserveBuckets(
            result.subDispatches.map((s) => ({ warehouseId: s.warehouseId, items: s.items }))
          );
          const ord: ReliefOrder = {
            id: orderId,
            campId: camp.id,
            campName: camp.name,
            disasterProfile: DisasterProfile.CYCLONE,
            severityTier: camp.severityTier,
            state: OrderState.DISPATCHED,
            items: [{ sku: 'TARPAULIN_SHEETS', quantity: 300 }],
            incidentNotes: `Triage score ${computePriorityTriageScore(camp)} won atomic tarpaulin lock.`,
            priorityTriageScore: computePriorityTriageScore(camp),
            createdAt: nowIso,
            updatedAt: nowIso,
            subDispatches: result.subDispatches,
            degradedTelemetry: result.trace.degradedTelemetry,
            overrideHistory: [],
            latestBriefingId: result.briefing.id,
          };
          orders.saveOrder(ord);
          winnerOrder = ord;
        } else {
          const ord: ReliefOrder = {
            id: orderId,
            campId: camp.id,
            campName: camp.name,
            disasterProfile: DisasterProfile.CYCLONE,
            severityTier: camp.severityTier,
            state: OrderState.ESCALATED,
            items: [{ sku: 'TARPAULIN_SHEETS', quantity: 300 }],
            incidentNotes: `Lower triage score ${computePriorityTriageScore(camp)} cleanly escalated without negative stock.`,
            priorityTriageScore: computePriorityTriageScore(camp),
            createdAt: nowIso,
            updatedAt: nowIso,
            subDispatches: [],
            escalation: {
              code: result.code,
              reason: result.reason,
              stagingMode: 'REGIONAL_MUTUAL_AID',
              stagingCoord: {
                lat: camp.ndrfStagingCoord.lat,
                lng: camp.ndrfStagingCoord.lng,
                label: camp.ndrfStagingCoord.label,
              },
            },
            degradedTelemetry: result.trace.degradedTelemetry,
            overrideHistory: [],
            latestBriefingId: result.briefing.id,
          };
          orders.saveOrder(ord);
        }
      }
    });

    host.appendAudit({
      action: 'ATOMIC_CONTENTION_RESOLVED',
      resourceId: winnerOrder?.id ?? 'TARPAULIN_SHEETS',
      previousState: 'CONTENDED',
      nextState: 'ALLOCATED_BY_TRIAGE',
      summary: `Atomic mutex allocated 300 tarpaulins to ${contenders[0]?.name} (score ${computePriorityTriageScore(contenders[0]!)}) over ${contenders[1]?.name}`,
    });

    return {
      scenario,
      ...(winnerOrder ? { order: winnerOrder } : {}),
      message: `${contenders[0]?.name} won atomic lock for 300 tarpaulins; ${contenders[1]?.name} cleanly escalated.`,
    };
  }

  // STALE_SENSOR_FALLBACK
  host.toggleStaleTelemetry(true);
  return { scenario, message: 'WS-2 telemetry degraded (+20 hazard penalty active).' };
}
