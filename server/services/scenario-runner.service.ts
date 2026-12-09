import {
  BridgeStatus,
  DisasterProfile,
  OrderState,
  SeverityTier,
  type ReliefOrder,
} from '../../shared/types/domain.ts';
import type { SessionUser } from '../../shared/types/auth.ts';
import { computePriorityTriageScore } from '../engine/agents/inventory-allocation.agent.ts';
import { ingestWeatherTelemetry } from '../engine/agents/weather-hazard.agent.ts';
import { transitionOrderState } from '../engine/state-machine.ts';
import { ProblemError } from '../middleware/error.handler.ts';
import type { DistrictStore } from '../repositories/district-store.ts';

export interface ScenarioContext {
  store: DistrictStore;
  actor: SessionUser;
  correlationId: string;
}

export async function runBridgeWashoutScenario(ctx: ScenarioContext) {
  const { store, actor, correlationId } = ctx;
  store.graph.updateEdgeHazard('E-14', {
    hazardScore: 22,
    bridgeStatus: BridgeStatus.INTACT,
    impassable: false,
    sensorStale: false,
    hazardReason: 'Normal flow prior to flash-flood surge',
  });
  for (const eid of ['E-19', 'E-37', 'E-35', 'E-15', 'E-16', 'E-33']) {
    store.graph.updateEdgeHazard(eid, {
      hazardScore: 24,
      bridgeStatus: BridgeStatus.INTACT,
      impassable: false,
      sensorStale: false,
      hazardReason: 'Passable upland alternate corridor',
    });
  }

  const camp2 = store.fleet.getCamp('CAMP-2');
  if (!camp2) throw new ProblemError(500, 'Seed Missing', 'CAMP-2 not found');

  const orderId = store.orders.nextOrderId();
  const nowIso = new Date().toISOString();

  const initialDispatch = await store.orchestrator.orchestrateOrder({
    orderId,
    camp: camp2,
    disasterProfile: DisasterProfile.MONSOON_FLOOD,
    items: [{ sku: 'WATER_PURIFICATION_KITS', quantity: 500 }],
    warehouses: store.inventory.listAll(),
    fleet: store.fleet.listVehicles(),
    graph: store.graph,
    actorId: actor.id,
    preferOfflineBriefing: true,
  });

  if (!initialDispatch.ok) {
    throw new ProblemError(409, 'Scenario Setup Blocked', initialDispatch.reason);
  }

  store.inventory.reserveBuckets(
    initialDispatch.plan.subDispatches.map((s) => ({
      warehouseId: s.warehouseId,
      items: s.items,
    }))
  );

  const primarySub = initialDispatch.plan.subDispatches[0]!;
  if (!primarySub.routeEdgeIds.includes('E-14')) {
    primarySub.routeNodeIds = ['WH-A', 'J-01', 'J-02', 'J-04', 'J-08', 'CAMP-2'];
    primarySub.routeEdgeIds = ['E-01', 'E-08', 'E-11', 'E-14', 'E-35'];
    primarySub.distanceKm = 36.7;
  }

  const j04Node = store.graph.getNode('J-04')!;
  const vehicle = store.fleet.assignVehicle({
    vehicleId: primarySub.vehicleId,
    orderId,
    routeEdgeIds: primarySub.routeEdgeIds,
    startNodeId: 'J-04',
    coord: { lat: j04Node.coord.lat, lng: j04Node.coord.lng },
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
    subDispatches: initialDispatch.plan.subDispatches,
    degradedTelemetry: false,
    overrideHistory: [],
  };

  const weatherResult = ingestWeatherTelemetry(store.graph, {
    stationId: 'WS-KABINI-E14',
    edgeId: 'E-14',
    rainfallMmHr: 124,
    windSpeedKmHr: 68,
    waterloggingCm: 95,
    landslideAlert: false,
    bridgeStatus: BridgeStatus.WASHED_OUT,
    observedAt: new Date().toISOString(),
  });

  const edge14 = store.graph.getEdge('E-14');
  if (edge14) store.queueEdgeDelta(edge14);

  const fsm = transitionOrderState({
    orderId,
    from: OrderState.DISPATCHED,
    to: OrderState.REROUTING,
    reason: 'Culvert collapse alert on E-14 during mid-transit convoy',
    actorId: 'WeatherHazardAgent',
  });
  if (!fsm.ok) throw new ProblemError(409, 'FSM Error', fsm.error);

  const reroute = await store.orchestrator.evaluateMidTransitReroute({
    order,
    camp: camp2,
    vehicle,
    breachedEdgeId: 'E-14',
    currentAnchorNodeId: 'J-04',
    graph: store.graph,
    actorId: actor.id,
  });

  store.orders.saveTrace(reroute.trace);
  store.orders.saveBriefing(reroute.briefing);

  if (reroute.ok) {
    order.state = OrderState.REROUTING;
    order.rerouteProposal = reroute.proposal;
    order.latestBriefingId = reroute.briefing.id;
    order.updatedAt = new Date().toISOString();
    store.orders.saveOrder(order);

    const vRerouting = store.fleet.updateVehicleTelemetry(vehicle.id, { status: 'REROUTING' });
    if (vRerouting) store.queueVehicleDelta(vRerouting);

    store.audit.append({
      correlationId,
      actorId: actor.id,
      role: actor.role,
      action: 'DEMO_BRIDGE_WASHOUT_REROUTE',
      resourceId: orderId,
      previousState: OrderState.DISPATCHED,
      nextState: OrderState.REROUTING,
      decisionTraceHash: reroute.trace.traceHash,
      summary: `Culvert washout on E-14 triggered autonomous detour (+${reroute.proposal.detourDeltaKm} km) for ${orderId}`,
    });

    store.queueOrderDelta(order, {
      level: 'URGENT',
      message: `URGENT: Edge E-14 culvert washed out! ${orderId} shifted to REROUTING (+${reroute.proposal.detourDeltaKm} km safe detour, 30s auto-accept).`,
      orderId,
    });

    store.scheduleAutoAcceptReroute(orderId, 30_000, () => {
      const live = store.orders.getOrder(orderId);
      if (!live || live.state !== OrderState.REROUTING || !live.rerouteProposal) return;
      live.state = OrderState.DISPATCHED;
      live.rerouteProposal.status = 'EXPIRED_AUTO_ACCEPTED';
      live.updatedAt = new Date().toISOString();
      if (live.subDispatches[0]) {
        live.subDispatches[0].routeNodeIds = [...live.rerouteProposal.proposedRouteNodeIds];
        live.subDispatches[0].routeEdgeIds = [...live.rerouteProposal.proposedRouteEdgeIds];
        live.subDispatches[0].estimatedEtaMin = live.rerouteProposal.newEtaMin;
        const veh = store.fleet.updateVehicleTelemetry(live.subDispatches[0].vehicleId, {
          status: 'EN_ROUTE',
          activeRouteEdgeIds: live.rerouteProposal.proposedRouteEdgeIds,
        });
        if (veh) store.queueVehicleDelta(veh);
      }
      store.orders.saveOrder(live);
      store.audit.append({
        correlationId: `auto-${orderId}`,
        actorId: 'RouteSafetyAgent',
        role: 'SYSTEM',
        action: 'REROUTE_AUTO_ACCEPTED',
        resourceId: orderId,
        previousState: OrderState.REROUTING,
        nextState: OrderState.DISPATCHED,
        decisionTraceHash: reroute.trace.traceHash,
        summary: `30s countdown expired; autonomous upland detour auto-accepted for ${orderId}`,
      });
      store.queueOrderDelta(live, {
        level: 'INFO',
        message: `Detour auto-accepted for ${orderId}; convoy resuming along upland route.`,
        orderId,
      });
    });
  }

  return {
    scenario: 'BRIDGE_WASHOUT_REROUTE',
    order,
    weatherResult,
    trace: reroute.trace,
    briefing: reroute.briefing,
  };
}

export async function runSplitColdChainScenario(ctx: ScenarioContext) {
  const { store, actor, correlationId } = ctx;
  store.inventory.updateStock({ warehouseId: 'WH-B', sku: 'INSULIN_VIALS', quantity: 120 });
  store.inventory.updateStock({ warehouseId: 'WH-C', sku: 'INSULIN_VIALS', quantity: 80 });
  store.inventory.updateStock({ warehouseId: 'WH-A', sku: 'DRY_RATION_PACKS', quantity: 2600 });

  const whBNode = store.graph.getNode('WH-B')!;
  const whCNode = store.graph.getNode('WH-C')!;
  store.fleet.releaseVehicle('VEH-04', 'WH-B', { lat: whBNode.coord.lat, lng: whBNode.coord.lng });
  store.fleet.releaseVehicle('VEH-05', 'WH-C', { lat: whCNode.coord.lat, lng: whCNode.coord.lng });

  const camp3 = store.fleet.getCamp('CAMP-3')!;
  const orderId = store.orders.nextOrderId();
  const nowIso = new Date().toISOString();

  const result = await store.inventory.withAtomicLock(() =>
    store.orchestrator.orchestrateOrder({
      orderId,
      camp: camp3,
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
      items: [
        { sku: 'INSULIN_VIALS', quantity: 200 },
        { sku: 'DRY_RATION_PACKS', quantity: 1000 },
      ],
      warehouses: store.inventory.listAll(),
      fleet: store.fleet.listVehicles(),
      graph: store.graph,
      actorId: actor.id,
    })
  );

  store.orders.saveTrace(result.trace);
  store.orders.saveBriefing(result.briefing);

  if (!result.ok) {
    throw new ProblemError(409, 'Cold-Chain Split Scenario Blocked', result.reason);
  }

  store.inventory.reserveBuckets(
    result.plan.subDispatches.map((s) => ({ warehouseId: s.warehouseId, items: s.items }))
  );

  for (const sub of result.plan.subDispatches) {
    const origin = store.graph.getNode(sub.warehouseId);
    const assigned = store.fleet.assignVehicle({
      vehicleId: sub.vehicleId,
      orderId,
      routeEdgeIds: sub.routeEdgeIds,
      startNodeId: sub.warehouseId,
      coord: origin ? { lat: origin.coord.lat, lng: origin.coord.lng } : { lat: 11.61, lng: 76.08 },
      progressPct: 18,
    });
    if (assigned) store.queueVehicleDelta(assigned);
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
    incidentNotes:
      'Scenario 2: Split-warehouse cold-chain fulfilment (Hub B 120 + Hub C 80 insulin vials via refrigerated vans; Hub A 1,000 dry rations).',
    priorityTriageScore: computePriorityTriageScore(camp3),
    createdAt: nowIso,
    updatedAt: nowIso,
    subDispatches: result.plan.subDispatches,
    degradedTelemetry: result.trace.degradedTelemetry,
    overrideHistory: [],
    latestBriefingId: result.briefing.id,
  };

  store.orders.saveOrder(order);
  store.audit.append({
    correlationId,
    actorId: actor.id,
    role: actor.role,
    action: 'DEMO_SPLIT_COLD_CHAIN_MEDICAL',
    resourceId: orderId,
    previousState: OrderState.ROUTING,
    nextState: OrderState.DISPATCHED,
    decisionTraceHash: result.trace.traceHash,
    summary: `Synchronized split dispatch ${orderId} across ${result.plan.subDispatches.map((s) => s.warehouseId).join(' + ')} with strict cold-chain enforcement`,
  });

  store.queueOrderDelta(order, {
    level: 'INFO',
    message: `Split Cold-Chain Dispatch ${orderId} active across ${result.plan.subDispatches.length} hubs for ${camp3.name}.`,
    orderId,
  });

  return {
    scenario: 'SPLIT_COLD_CHAIN_MEDICAL',
    order,
    trace: result.trace,
    briefing: result.briefing,
  };
}

export async function runLandslideIsolationScenario(ctx: ScenarioContext) {
  const { store, actor, correlationId } = ctx;
  for (const edgeId of ['E-41', 'E-42']) {
    ingestWeatherTelemetry(store.graph, {
      stationId: `WS-SLOPE-${edgeId}`,
      edgeId,
      rainfallMmHr: 146,
      windSpeedKmHr: 74,
      waterloggingCm: 55,
      landslideAlert: true,
      bridgeStatus: BridgeStatus.DEGRADED,
      observedAt: new Date().toISOString(),
    });
    const e = store.graph.getEdge(edgeId);
    if (e) store.queueEdgeDelta(e);
  }

  const camp5 = store.fleet.getCamp('CAMP-5')!;
  const orderId = store.orders.nextOrderId();
  const nowIso = new Date().toISOString();

  const result = await store.orchestrator.orchestrateOrder({
    orderId,
    camp: camp5,
    disasterProfile: DisasterProfile.LANDSLIDE,
    items: [
      { sku: 'MEDICAL_TRAUMA_KITS', quantity: 120 },
      { sku: 'WATER_PURIFICATION_KITS', quantity: 250 },
    ],
    warehouses: store.inventory.listAll(),
    fleet: store.fleet.listVehicles(),
    graph: store.graph,
    actorId: actor.id,
  });

  store.orders.saveTrace(result.trace);
  store.orders.saveBriefing(result.briefing);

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
      'Scenario 3: Major slope failure blocked E-41 & E-42 (H >= 85); terrestrial access severed, NDRF air-drop staged.',
    priorityTriageScore: computePriorityTriageScore(camp5),
    createdAt: nowIso,
    updatedAt: nowIso,
    subDispatches: [],
    escalation: {
      code: !result.ok ? result.code : 'NO_SAFE_TERRESTRIAL_ROUTE',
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

  store.orders.saveOrder(order);
  store.audit.append({
    correlationId,
    actorId: actor.id,
    role: actor.role,
    action: 'DEMO_LANDSLIDE_ESCALATION',
    resourceId: orderId,
    previousState: OrderState.ROUTING,
    nextState: OrderState.ESCALATED,
    decisionTraceHash: result.trace.traceHash,
    summary: `Camp ${camp5.name} terrestrially isolated (E-41/E-42 H>=85); ${orderId} escalated with NDRF ${camp5.ndrfStagingCoord.mode} coordinates`,
  });

  store.queueOrderDelta(order, {
    level: 'URGENT',
    message: `ESCALATED: ${camp5.name} isolated by landslides (E-41/E-42). NDRF ${camp5.ndrfStagingCoord.mode} staged at ${camp5.ndrfStagingCoord.label}.`,
    orderId,
  });

  return {
    scenario: 'LANDSLIDE_ISOLATION_ESCALATION',
    order,
    trace: result.trace,
    briefing: result.briefing,
  };
}

export async function runResourceContentionScenario(ctx: ScenarioContext) {
  const { store, actor } = ctx;
  store.inventory.updateStock({ warehouseId: 'WH-A', sku: 'TARPAULIN_SHEETS', quantity: 180 });
  store.inventory.updateStock({ warehouseId: 'WH-B', sku: 'TARPAULIN_SHEETS', quantity: 0 });
  store.inventory.updateStock({ warehouseId: 'WH-C', sku: 'TARPAULIN_SHEETS', quantity: 0 });
  store.inventory.updateStock({ warehouseId: 'WH-D', sku: 'TARPAULIN_SHEETS', quantity: 120 });

  const campHigh = store.fleet.getCamp('CAMP-2')!;
  const campLow = store.fleet.getCamp('CAMP-6')!;
  const contenders = [campHigh, campLow].sort(
    (a, b) => computePriorityTriageScore(b) - computePriorityTriageScore(a)
  );

  const createdOrders: ReliefOrder[] = [];
  await store.inventory.withAtomicLock(async () => {
    for (const camp of contenders) {
      const orderId = store.orders.nextOrderId();
      const nowIso = new Date().toISOString();
      const result = await store.orchestrator.orchestrateOrder({
        orderId,
        camp,
        disasterProfile: DisasterProfile.CYCLONE,
        items: [{ sku: 'TARPAULIN_SHEETS', quantity: 300 }],
        warehouses: store.inventory.listAll(),
        fleet: store.fleet.listVehicles(),
        graph: store.graph,
        actorId: actor.id,
      });
      store.orders.saveTrace(result.trace);
      store.orders.saveBriefing(result.briefing);

      if (result.ok) {
        store.inventory.reserveBuckets(
          result.plan.subDispatches.map((s) => ({ warehouseId: s.warehouseId, items: s.items }))
        );
        const ord: ReliefOrder = {
          id: orderId,
          campId: camp.id,
          campName: camp.name,
          disasterProfile: DisasterProfile.CYCLONE,
          severityTier: camp.severityTier,
          state: OrderState.DISPATCHED,
          items: [{ sku: 'TARPAULIN_SHEETS', quantity: 300 }],
          incidentNotes: `Scenario 4 winner: Triage score ${computePriorityTriageScore(camp)} won atomic tarpaulin lock.`,
          priorityTriageScore: computePriorityTriageScore(camp),
          createdAt: nowIso,
          updatedAt: nowIso,
          subDispatches: result.plan.subDispatches,
          degradedTelemetry: result.trace.degradedTelemetry,
          overrideHistory: [],
          latestBriefingId: result.briefing.id,
        };
        store.orders.saveOrder(ord);
        store.queueOrderDelta(ord);
        createdOrders.push(ord);
      } else {
        const ord: ReliefOrder = {
          id: orderId,
          campId: camp.id,
          campName: camp.name,
          disasterProfile: DisasterProfile.CYCLONE,
          severityTier: camp.severityTier,
          state: OrderState.ESCALATED,
          items: [{ sku: 'TARPAULIN_SHEETS', quantity: 300 }],
          incidentNotes: `Scenario 4 contention: Lower triage score ${computePriorityTriageScore(camp)} cleanly escalated without negative stock.`,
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
        store.orders.saveOrder(ord);
        store.queueOrderDelta(ord);
        createdOrders.push(ord);
      }
    }
  });

  return { scenario: 'CONCURRENT_RESOURCE_CONTENTION', orders: createdOrders };
}

export async function runStaleSensorScenario(ctx: ScenarioContext) {
  const { store, actor } = ctx;
  const staleTimestamp = new Date(Date.now() - 22 * 60 * 1000).toISOString();
  const staleResult = ingestWeatherTelemetry(store.graph, {
    stationId: 'WS-KABINI-04',
    edgeId: 'E-11',
    rainfallMmHr: 32,
    windSpeedKmHr: 28,
    waterloggingCm: 18,
    landslideAlert: false,
    bridgeStatus: BridgeStatus.INTACT,
    observedAt: staleTimestamp,
  });

  if (staleResult.ok) {
    for (const eid of staleResult.affectedEdgeIds) {
      const e = store.graph.getEdge(eid);
      if (e) store.queueEdgeDelta(e);
    }
  }

  const camp1 = store.fleet.getCamp('CAMP-1')!;
  const orderId = store.orders.nextOrderId();
  const nowIso = new Date().toISOString();
  const orch = await store.orchestrator.orchestrateOrder({
    orderId,
    camp: camp1,
    disasterProfile: DisasterProfile.MONSOON_FLOOD,
    items: [{ sku: 'ORS_PACKETS', quantity: 300 }],
    warehouses: store.inventory.listAll(),
    fleet: store.fleet.listVehicles(),
    graph: store.graph,
    actorId: actor.id,
  });
  store.orders.saveTrace(orch.trace);
  store.orders.saveBriefing(orch.briefing);

  const order: ReliefOrder = {
    id: orderId,
    campId: camp1.id,
    campName: camp1.name,
    disasterProfile: DisasterProfile.MONSOON_FLOOD,
    severityTier: SeverityTier.HIGH,
    state: orch.ok ? OrderState.DISPATCHED : OrderState.ESCALATED,
    items: [{ sku: 'ORS_PACKETS', quantity: 300 }],
    incidentNotes:
      'Scenario 5: Weather station WS-KABINI-04 offline >15m (+20 uncertainty penalty active).',
    priorityTriageScore: computePriorityTriageScore(camp1),
    createdAt: nowIso,
    updatedAt: nowIso,
    subDispatches: orch.ok ? orch.plan.subDispatches : [],
    degradedTelemetry: true,
    overrideHistory: [],
    latestBriefingId: orch.briefing.id,
  };
  store.orders.saveOrder(order);
  store.queueOrderDelta(order, {
    level: 'URGENT',
    message:
      'DEGRADED_TELEMETRY: Station WS-KABINI-04 offline 22m; +20 hazard penalty applied to neighbouring edges.',
    orderId,
  });

  return {
    scenario: 'STALE_SENSOR_FALLBACK',
    staleResult,
    order,
    briefing: orch.briefing,
  };
}
