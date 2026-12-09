import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BridgeStatus,
  DisasterProfile,
  OrderState,
  VehicleClass,
} from '../shared/types/domain.ts';
import { EscalationCode } from '../shared/types/agents.ts';
import { Role, type SessionUser } from '../shared/types/auth.ts';
import { DistrictStore } from '../server/repositories/district-store.ts';
import {
  runBridgeWashoutScenario,
  runLandslideIsolationScenario,
  runResourceContentionScenario,
  runSplitColdChainScenario,
  runStaleSensorScenario,
} from '../server/services/scenario-runner.service.ts';

const COMMANDER_ACTOR: SessionUser = {
  id: 'cmd-test-01',
  name: 'Dr. Kavya Subramanian',
  title: 'Incident Logistics Commander',
  role: Role.COMMANDER,
  district: 'Wayanad DEOC Sector-IV',
};

describe('ReliefOrchestrator 5-Scenario Integration & LRU Cache Invalidation', () => {
  let store: DistrictStore;

  beforeEach(async () => {
    store = new DistrictStore();
    await store.seedInitialOperations();
  });

  afterEach(() => {
    store.shutdown();
  });

  it('Scenario 1: Bridge washout on E-14 shifts convoy to REROUTING with valid upland detour proposal', async () => {
    const res = await runBridgeWashoutScenario({
      store,
      actor: COMMANDER_ACTOR,
      correlationId: 'test-sc1',
    });

    expect(res.order.state).toBe(OrderState.REROUTING);
    expect(res.order.rerouteProposal).toBeDefined();
    expect(res.order.rerouteProposal?.triggeredByEdgeId).toBe('E-14');
    expect(res.order.rerouteProposal?.proposedRouteEdgeIds).not.toContain('E-14');
    expect(res.order.rerouteProposal?.detourDeltaKm).toBeGreaterThan(0);
    expect(res.trace.traceHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('Scenario 2: Split cold-chain fulfilment allocates 200 insulin vials across WH-B + WH-C with refrigerated vans', async () => {
    const res = await runSplitColdChainScenario({
      store,
      actor: COMMANDER_ACTOR,
      correlationId: 'test-sc2',
    });

    expect(res.order.state).toBe(OrderState.DISPATCHED);
    const coldSubs = res.order.subDispatches.filter((s) => s.coldChainEnforced);
    expect(coldSubs.length).toBeGreaterThanOrEqual(2);

    const totalInsulin = coldSubs.reduce(
      (sum, sub) =>
        sum +
        sub.items
          .filter((item) => item.sku === 'INSULIN_VIALS')
          .reduce((acc, item) => acc + item.quantity, 0),
      0
    );
    expect(totalInsulin).toBe(200);

    for (const sub of coldSubs) {
      const veh = store.fleet.getVehicle(sub.vehicleId);
      expect(veh?.coldChainEquipped).toBe(true);
    }
  });

  it('Scenario 3: Landslide isolation on E-41 & E-42 escalates CAMP-5 with NDRF aerial staging coordinates', async () => {
    const res = await runLandslideIsolationScenario({
      store,
      actor: COMMANDER_ACTOR,
      correlationId: 'test-sc3',
    });

    expect(res.order.state).toBe(OrderState.ESCALATED);
    expect(res.order.escalation?.code).toBe(EscalationCode.NO_SAFE_TERRESTRIAL_ROUTE);
    expect(res.order.escalation?.stagingMode).toBeTruthy();
    expect(res.order.escalation?.stagingCoord.lat).toBeGreaterThan(10);
    expect(store.graph.getEdge('E-41')?.impassable).toBe(true);
    expect(store.graph.getEdge('E-42')?.impassable).toBe(true);
  });

  it('Scenario 4: Concurrent tarpaulin contention awards higher triage camp atomically with zero negative stock', async () => {
    const res = await runResourceContentionScenario({
      store,
      actor: COMMANDER_ACTOR,
      correlationId: 'test-sc4',
    });

    expect(res.orders).toHaveLength(2);
    const dispatched = res.orders.filter((o) => o.state === OrderState.DISPATCHED);
    const escalated = res.orders.filter((o) => o.state === OrderState.ESCALATED);
    expect(dispatched).toHaveLength(1);
    expect(escalated).toHaveLength(1);
    expect(dispatched[0]!.priorityTriageScore).toBeGreaterThan(escalated[0]!.priorityTriageScore);
    expect(escalated[0]!.escalation?.code).toBe(EscalationCode.ZERO_REGIONAL_STOCK);

    // Zero negative stock across all regional warehouses
    for (const wh of store.inventory.listAll()) {
      expect(wh.inventory.TARPAULIN_SHEETS.quantity).toBeGreaterThanOrEqual(0);
    }
  });

  it('Scenario 5: Stale weather sensor (>15m) triggers DEGRADED_TELEMETRY flag and +20 penalty across adjacent corridors', async () => {
    const res = await runStaleSensorScenario({
      store,
      actor: COMMANDER_ACTOR,
      correlationId: 'test-sc5',
    });

    expect(res.staleResult.ok).toBe(true);
    if (res.staleResult.ok) {
      expect(res.staleResult.degradedTelemetry).toBe(true);
      expect(res.staleResult.affectedEdgeIds.length).toBeGreaterThan(1);
    }
    expect(res.order.degradedTelemetry).toBe(true);
    expect(res.briefing.tags).toContain('DEGRADED_TELEMETRY');
  });

  it('evaluates mid-transit reroute escalation with DETOUR_SLA_BREACH when vehicle lacks 1.25x detour fuel reserve', async () => {
    const camp2 = store.fleet.getCamp('CAMP-2')!;
    const existingOrder = store.orders.listAllOrders()[0]!;
    const baseVehicle = store.fleet.listVehicles().find((v) => v.vehicleClass === VehicleClass.HIGH_CLEARANCE_4X4)!;
    const lowFuelVehicle = { ...baseVehicle, fuelRangeKm: 15 };

    store.graph.updateEdgeHazard('E-14', {
      hazardScore: 100,
      impassable: true,
      bridgeStatus: BridgeStatus.WASHED_OUT,
    });

    const outcome = await store.orchestrator.evaluateMidTransitReroute({
      order: existingOrder,
      camp: camp2,
      vehicle: lowFuelVehicle,
      breachedEdgeId: 'E-14',
      currentAnchorNodeId: 'J-04',
      graph: store.graph,
      actorId: COMMANDER_ACTOR.id,
      preferOfflineBriefing: true,
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe(EscalationCode.DETOUR_SLA_BREACH);
    expect(outcome.briefing.tags).toContain('DETOUR_SLA_BREACH');
  });

  it('serves repeated A* queries from epoch-keyed LRU cache and auto-invalidates when graph hazard mutates', () => {
    const routeSafety = store.orchestrator.getRouteSafetyAgent();
    routeSafety.clearCache();
    const before = routeSafety.getCacheStats();

    const first = routeSafety.findSafeRoute({
      graph: store.graph,
      originId: 'WH-A',
      destId: 'CAMP-1',
      vehicleClass: VehicleClass.HIGH_CLEARANCE_4X4,
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.cacheHit).toBe(false);

    const second = routeSafety.findSafeRoute({
      graph: store.graph,
      originId: 'WH-A',
      destId: 'CAMP-1',
      vehicleClass: VehicleClass.HIGH_CLEARANCE_4X4,
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.cacheHit).toBe(true);
    expect(routeSafety.getCacheStats().hits).toBe(before.hits + 1);

    // Mutate an edge hazard -> increments graph hazardEpoch -> invalidates cached entry automatically
    store.graph.updateEdgeHazard('E-01', { hazardScore: 44 });

    const third = routeSafety.findSafeRoute({
      graph: store.graph,
      originId: 'WH-A',
      destId: 'CAMP-1',
      vehicleClass: VehicleClass.HIGH_CLEARANCE_4X4,
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
    });
    expect(third.ok).toBe(true);
    if (!third.ok) return;
    expect(third.cacheHit).toBe(false);
    expect(routeSafety.getCacheStats().misses).toBe(before.misses + 2);
  });

  it('produces tamper-evident 64-char SHA-256 decision traces with all 4 autonomous agent steps', async () => {
    const camp1 = store.fleet.getCamp('CAMP-1')!;
    const res = await store.orchestrator.orchestrateOrder({
      orderId: 'ORD-TRACE-01',
      camp: camp1,
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
      items: [{ sku: 'ORS_PACKETS', quantity: 100 }],
      warehouses: store.inventory.listAll(),
      fleet: store.fleet.listVehicles(),
      graph: store.graph,
      actorId: COMMANDER_ACTOR.id,
      preferOfflineBriefing: true,
    });

    expect(res.ok).toBe(true);
    expect(res.trace.traceHash).toMatch(/^[a-f0-9]{64}$/);
    expect(res.trace.steps.map((s) => s.agent)).toEqual([
      'WeatherHazardAgent',
      'InventoryAllocationAgent',
      'RouteSafetyAgent',
      'DispatchCoordinatorAgent',
    ]);
  });
});
