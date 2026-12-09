import { describe, expect, it } from 'vitest';
import {
  BridgeStatus,
  OrderState,
} from '../shared/types/domain.ts';
import { DistrictStore } from '../server/repositories/district-store.ts';
import { ContinuousMonitorService } from '../server/services/continuous-monitor.service.ts';

describe('ContinuousMonitorService — Autonomous Weather & Vehicle GPS Monitoring', () => {
  it('advances en-route vehicle GPS coordinates and fuel reserve on each tick', async () => {
    const store = new DistrictStore();
    await store.seedInitialOperations();
    const monitor = new ContinuousMonitorService(store, {
      intervalMs: 5000,
      progressStepPct: 10,
    });

    const before = store.fleet.listVehicles().find((v) => v.status === 'EN_ROUTE')!;
    expect(before).toBeDefined();
    const prevPct = before.progressPct;
    const prevFuel = before.fuelRangeKm;

    const tick = await monitor.runTick();
    expect(tick.tickNumber).toBe(1);
    expect(tick.skippedDueToFleetHold).toBe(false);
    expect(tick.vehiclesUpdated).toBeGreaterThanOrEqual(1);

    const after = store.fleet.getVehicle(before.id)!;
    expect(after.progressPct).toBeCloseTo(prevPct + 10, 1);
    expect(after.fuelRangeKm).toBeLessThan(prevFuel);

    store.shutdown();
  });

  it('autonomously completes delivery via FSM and releases vehicle when progress reaches 100%', async () => {
    const store = new DistrictStore();
    await store.seedInitialOperations();
    const monitor = new ContinuousMonitorService(store, {
      intervalMs: 5000,
      progressStepPct: 60,
    });

    const activeOrder = store.orders.listAllOrders()[0]!;
    const activeVehId = activeOrder.subDispatches[0]!.vehicleId;

    const tick = await monitor.runTick();
    expect(tick.deliveriesCompleted).toContain(activeOrder.id);

    const updatedOrder = store.orders.getOrder(activeOrder.id)!;
    expect(updatedOrder.state).toBe(OrderState.DELIVERED);

    const releasedVehicle = store.fleet.getVehicle(activeVehId)!;
    expect(releasedVehicle.status).toBe('IDLE');
    expect(releasedVehicle.progressPct).toBe(0);

    const status = monitor.getStatus();
    expect(status.autonomousDeliveriesCompleted).toBe(1);

    store.shutdown();
  });

  it('autonomously detects newly washed-out corridor and triggers mid-transit REROUTING', async () => {
    const store = new DistrictStore();
    await store.seedInitialOperations();
    const monitor = new ContinuousMonitorService(store, {
      intervalMs: 5000,
      progressStepPct: 5,
    });

    const order = store.orders.listAllOrders()[0]!;
    const sub = order.subDispatches[0]!;
    const targetEdgeId = sub.routeEdgeIds[sub.routeEdgeIds.length - 1]!;

    // Simulate sudden bridge washout on the active route edge
    store.graph.updateEdgeHazard(targetEdgeId, {
      hazardScore: 98,
      impassable: true,
      bridgeStatus: BridgeStatus.WASHED_OUT,
      hazardReason: 'Flash flood washout detected by river gauge',
    });

    const tick = await monitor.runTick();
    expect(
      tick.reroutesTriggered.includes(order.id) || tick.escalationsTriggered.includes(order.id)
    ).toBe(true);

    const updatedOrder = store.orders.getOrder(order.id)!;
    expect([OrderState.REROUTING, OrderState.ESCALATED]).toContain(updatedOrder.state);

    store.shutdown();
  });

  it('pauses vehicle movement cleanly when district fleet hold is engaged', async () => {
    const store = new DistrictStore();
    await store.seedInitialOperations();
    store.fleetHeld = true;

    const monitor = new ContinuousMonitorService(store, { progressStepPct: 15 });
    const before = store.fleet.listVehicles().find((v) => v.status === 'EN_ROUTE')!;

    const tick = await monitor.runTick();
    expect(tick.skippedDueToFleetHold).toBe(true);
    expect(tick.vehiclesUpdated).toBe(0);

    const after = store.fleet.getVehicle(before.id)!;
    expect(after.progressPct).toBe(before.progressPct);

    store.shutdown();
  });

  it('detects stale telemetry sensors and reports clean start/stop lifecycle status', async () => {
    const store = new DistrictStore();
    await store.seedInitialOperations();
    const monitor = new ContinuousMonitorService(store, { intervalMs: 60_000 });

    // Mark one corridor sensor as 20 minutes stale
    store.graph.updateEdgeHazard('E-05', {
      lastSensorAt: new Date(Date.now() - 20 * 60_000).toISOString(),
    });

    expect(monitor.getStatus().running).toBe(false);
    monitor.start();
    expect(monitor.getStatus().running).toBe(true);

    const tick = await monitor.runTick();
    expect(tick.staleEdgeCount).toBeGreaterThanOrEqual(1);
    expect(monitor.getStatus().staleEdgesDetected).toBeGreaterThanOrEqual(1);

    monitor.stop();
    expect(monitor.getStatus().running).toBe(false);
    store.shutdown();
  });
});
