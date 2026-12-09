import {
  BridgeStatus,
  OrderState,
  type ReliefOrder,
  type Vehicle,
} from '../../shared/types/domain.ts';
import { detectStaleNetworkEdges } from '../engine/agents/weather-hazard.agent.ts';
import { transitionOrderState } from '../engine/state-machine.ts';
import type { DistrictStore } from '../repositories/district-store.ts';
import { logger } from '../utils/logger.ts';

export interface MonitorTickSummary {
  tickNumber: number;
  timestamp: string;
  skippedDueToFleetHold: boolean;
  vehiclesUpdated: number;
  deliveriesCompleted: string[];
  reroutesTriggered: string[];
  escalationsTriggered: string[];
  staleEdgeCount: number;
}

export interface ContinuousMonitorStatus {
  running: boolean;
  intervalMs: number;
  tickCount: number;
  lastTickAt: string | null;
  monitoredVehicles: number;
  staleEdgesDetected: number;
  autonomousReroutesTriggered: number;
  autonomousDeliveriesCompleted: number;
}

/**
 * Continuously monitors district weather hazards, sensor freshness, and en-route
 * vehicle GPS locations, autonomously coordinating mid-transit reroutes and
 * delivery completions across the multi-agent engine.
 */
export class ContinuousMonitorService {
  private timer: NodeJS.Timeout | null = null;
  private tickCount = 0;
  private lastTickAt: string | null = null;
  private staleEdgesDetected = 0;
  private autonomousReroutesTriggered = 0;
  private autonomousDeliveriesCompleted = 0;
  private readonly intervalMs: number;
  private readonly progressStepPct: number;

  constructor(
    private readonly store: DistrictStore,
    opts?: { intervalMs?: number; progressStepPct?: number }
  ) {
    this.intervalMs = opts?.intervalMs ?? 2500;
    this.progressStepPct = opts?.progressStepPct ?? 2.5;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runTick().catch((err: unknown) => {
        logger.error('Continuous monitor tick failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, this.intervalMs);
    this.timer.unref();
    logger.info('Continuous weather & vehicle monitor started', {
      intervalMs: this.intervalMs,
    });
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getStatus(): ContinuousMonitorStatus {
    const activeVehicles = this.store.fleet
      .listVehicles()
      .filter((v) => v.status === 'EN_ROUTE').length;
    return {
      running: this.timer !== null,
      intervalMs: this.intervalMs,
      tickCount: this.tickCount,
      lastTickAt: this.lastTickAt,
      monitoredVehicles: activeVehicles,
      staleEdgesDetected: this.staleEdgesDetected,
      autonomousReroutesTriggered: this.autonomousReroutesTriggered,
      autonomousDeliveriesCompleted: this.autonomousDeliveriesCompleted,
    };
  }

  /**
   * Executes one deterministic monitoring cycle:
   * 1. Scans weather telemetry freshness across all corridors.
   * 2. Checks active convoy routes for newly breached road hazards / washed-out bridges.
   * 3. Advances en-route vehicle GPS locations and completes arrived orders via the FSM.
   */
  async runTick(nowMs: number = Date.now()): Promise<MonitorTickSummary> {
    this.tickCount += 1;
    const timestamp = new Date(nowMs).toISOString();
    this.lastTickAt = timestamp;

    const staleEdges = detectStaleNetworkEdges(this.store.graph, nowMs);
    this.staleEdgesDetected = staleEdges.length;

    const summary: MonitorTickSummary = {
      tickNumber: this.tickCount,
      timestamp,
      skippedDueToFleetHold: this.store.fleetHeld,
      vehiclesUpdated: 0,
      deliveriesCompleted: [],
      reroutesTriggered: [],
      escalationsTriggered: [],
      staleEdgeCount: staleEdges.length,
    };

    if (this.store.fleetHeld) {
      return summary;
    }

    const dispatchedOrders = this.store.orders
      .listAllOrders()
      .filter((o) => o.state === OrderState.DISPATCHED);

    for (const order of dispatchedOrders) {
      const hazardOutcome = await this.evaluateActiveOrderHazards(order);
      if (hazardOutcome === 'REROUTED') {
        summary.reroutesTriggered.push(order.id);
        continue;
      }
      if (hazardOutcome === 'ESCALATED') {
        summary.escalationsTriggered.push(order.id);
        continue;
      }

      const { updatedCount, allArrived } = this.advanceOrderVehicles(order);
      summary.vehiclesUpdated += updatedCount;

      if (allArrived && order.subDispatches.length > 0) {
        this.completeAutonomousDelivery(order, timestamp);
        summary.deliveriesCompleted.push(order.id);
      }
    }

    return summary;
  }

  private async evaluateActiveOrderHazards(
    order: ReliefOrder
  ): Promise<'CLEAR' | 'REROUTED' | 'ESCALATED'> {
    const camp = this.store.fleet.getCamp(order.campId);
    if (!camp) return 'CLEAR';

    for (const sub of order.subDispatches) {
      const vehicle = this.store.fleet.getVehicle(sub.vehicleId);
      if (!vehicle || vehicle.status !== 'EN_ROUTE') continue;

      const breachedEdgeId = this.findBreachedEdge(sub.routeEdgeIds, vehicle);
      if (!breachedEdgeId) continue;

      const anchorNodeId = vehicle.currentNodeId || sub.warehouseId;
      const result = await this.store.orchestrator.evaluateMidTransitReroute({
        order,
        camp,
        vehicle,
        breachedEdgeId,
        currentAnchorNodeId: anchorNodeId,
        graph: this.store.graph,
        actorId: 'system-monitor',
        preferOfflineBriefing: true,
      });

      this.store.orders.saveTrace(result.trace);
      this.store.orders.saveBriefing(result.briefing);

      if (result.ok) {
        const trans = transitionOrderState({
          orderId: order.id,
          from: order.state,
          to: OrderState.REROUTING,
          reason: `Autonomous corridor breach detected on ${breachedEdgeId}`,
          actorId: 'system-monitor',
        });
        if (!trans.ok) return 'CLEAR';

        const updatedOrder: ReliefOrder = {
          ...order,
          state: OrderState.REROUTING,
          updatedAt: trans.meta.transitionedAt,
          latestBriefingId: result.briefing.id,
          rerouteProposal: result.proposal,
        };
        this.store.orders.saveOrder(updatedOrder);
        this.store.fleet.updateVehicleTelemetry(vehicle.id, { status: 'REROUTING' });
        this.store.queueOrderDelta(updatedOrder, {
          level: 'URGENT',
          message: `Autonomous monitor detected hazard on ${breachedEdgeId}; detour proposed for ${order.id}.`,
          orderId: order.id,
        });
        this.store.audit.append({
          correlationId: `mon-tick-${this.tickCount}`,
          actorId: 'system-monitor',
          role: 'SYSTEM',
          action: 'AUTONOMOUS_HAZARD_REROUTE',
          resourceId: order.id,
          previousState: OrderState.DISPATCHED,
          nextState: OrderState.REROUTING,
          decisionTraceHash: result.trace.traceHash,
          summary: `Continuous monitor rerouted ${vehicle.callsign} around breached corridor ${breachedEdgeId}`,
        });
        this.autonomousReroutesTriggered += 1;
        return 'REROUTED';
      }

      // Enforce strict FSM path: DISPATCHED -> REROUTING -> ESCALATED
      const step1 = transitionOrderState({
        orderId: order.id,
        from: order.state,
        to: OrderState.REROUTING,
        reason: `Corridor ${breachedEdgeId} breached; evaluating ground detour`,
        actorId: 'system-monitor',
      });
      if (!step1.ok) return 'CLEAR';
      const step2 = transitionOrderState({
        orderId: order.id,
        from: OrderState.REROUTING,
        to: OrderState.ESCALATED,
        reason: result.reason,
        actorId: 'system-monitor',
      });
      if (!step2.ok) return 'CLEAR';

      const escalatedOrder: ReliefOrder = {
        ...order,
        state: OrderState.ESCALATED,
        updatedAt: step2.meta.transitionedAt,
        latestBriefingId: result.briefing.id,
        escalation: {
          code: result.code,
          reason: result.reason,
          stagingMode: camp.ndrfStagingCoord.mode,
          stagingCoord: {
            lat: camp.ndrfStagingCoord.lat,
            lng: camp.ndrfStagingCoord.lng,
            label: camp.ndrfStagingCoord.label,
          },
        },
      };
      this.store.orders.saveOrder(escalatedOrder);
      this.store.queueOrderDelta(escalatedOrder, {
        level: 'URGENT',
        message: `Autonomous monitor escalated ${order.id} — no safe ground detour around ${breachedEdgeId}.`,
        orderId: order.id,
      });
      this.store.audit.append({
        correlationId: `mon-tick-${this.tickCount}`,
        actorId: 'system-monitor',
        role: 'SYSTEM',
        action: 'AUTONOMOUS_ISOLATION_ESCALATION',
        resourceId: order.id,
        previousState: OrderState.DISPATCHED,
        nextState: OrderState.ESCALATED,
        decisionTraceHash: result.trace.traceHash,
        summary: `Continuous monitor escalated ${order.id} to NDRF staging after ${breachedEdgeId} breach`,
      });
      return 'ESCALATED';
    }

    return 'CLEAR';
  }

  private findBreachedEdge(routeEdgeIds: string[], vehicle: Vehicle): string | null {
    for (const edgeId of routeEdgeIds) {
      const edge = this.store.graph.getEdge(edgeId);
      if (!edge) continue;
      if (
        edge.bridgeStatus === BridgeStatus.WASHED_OUT ||
        edge.hazardScore >= 85 ||
        edge.hazardScore > vehicle.maxHazardThreshold
      ) {
        return edgeId;
      }
    }
    return null;
  }

  private advanceOrderVehicles(order: ReliefOrder): { updatedCount: number; allArrived: boolean } {
    let updatedCount = 0;
    let allArrived = true;

    for (const sub of order.subDispatches) {
      const vehicle = this.store.fleet.getVehicle(sub.vehicleId);
      if (!vehicle || vehicle.status !== 'EN_ROUTE') {
        if (vehicle && vehicle.progressPct < 100 && vehicle.status !== 'IDLE') {
          allArrived = false;
        }
        continue;
      }

      const nextPct = Math.min(100, Math.round((vehicle.progressPct + this.progressStepPct) * 10) / 10);
      const interpolated = this.interpolateRoutePosition(sub.routeNodeIds, nextPct);
      const stepKm = (sub.distanceKm * this.progressStepPct) / 100;
      const updated = this.store.fleet.updateVehicleTelemetry(vehicle.id, {
        progressPct: nextPct,
        currentNodeId: interpolated.nodeId,
        coord: interpolated.coord,
        fuelRangeKm: Math.max(0, vehicle.fuelRangeKm - stepKm),
      });

      if (updated) {
        this.store.queueVehicleDelta(updated);
        updatedCount += 1;
      }

      if (nextPct < 100) {
        allArrived = false;
      }
    }

    return { updatedCount, allArrived };
  }

  private interpolateRoutePosition(
    routeNodeIds: string[],
    progressPct: number
  ): { nodeId: string; coord: { lat: number; lng: number } } {
    const nodes = routeNodeIds
      .map((id) => this.store.graph.getNode(id))
      .filter((n): n is NonNullable<typeof n> => Boolean(n));

    if (nodes.length === 0) {
      return { nodeId: 'WH-A', coord: { lat: 11.6103, lng: 76.0828 } };
    }
    const last = nodes[nodes.length - 1];
    if (nodes.length === 1 || progressPct >= 100 || !last) {
      const target = last ?? nodes[0]!;
      return { nodeId: target.id, coord: { lat: target.coord.lat, lng: target.coord.lng } };
    }

    const totalSegs = nodes.length - 1;
    const scaled = (Math.max(0, Math.min(100, progressPct)) / 100) * totalSegs;
    const idx = Math.min(totalSegs - 1, Math.floor(scaled));
    const localT = scaled - idx;
    const a = nodes[idx] ?? last;
    const b = nodes[idx + 1] ?? last;

    return {
      nodeId: localT >= 0.5 ? b.id : a.id,
      coord: {
        lat: a.coord.lat + (b.coord.lat - a.coord.lat) * localT,
        lng: a.coord.lng + (b.coord.lng - a.coord.lng) * localT,
      },
    };
  }

  private completeAutonomousDelivery(order: ReliefOrder, timestamp: string): void {
    const trans = transitionOrderState({
      orderId: order.id,
      from: order.state,
      to: OrderState.DELIVERED,
      reason: 'All assigned convoy vehicles reached 100% route progress at camp',
      actorId: 'system-monitor',
    });
    if (!trans.ok) return;

    const campNode = this.store.graph.getNode(order.campId);
    const destCoord = campNode
      ? { lat: campNode.coord.lat, lng: campNode.coord.lng }
      : { lat: 11.62, lng: 76.16 };

    for (const sub of order.subDispatches) {
      this.store.fleet.releaseVehicle(sub.vehicleId, order.campId, destCoord);
      const released = this.store.fleet.getVehicle(sub.vehicleId);
      if (released) {
        this.store.queueVehicleDelta(released);
      }
    }

    const delivered: ReliefOrder = {
      ...order,
      state: OrderState.DELIVERED,
      updatedAt: timestamp,
    };
    this.store.orders.saveOrder(delivered);
    this.store.queueOrderDelta(delivered, {
      level: 'INFO',
      message: `Relief order ${order.id} arrived at ${order.campName} — vehicles returned to standby.`,
      orderId: order.id,
    });
    this.store.audit.append({
      correlationId: `mon-tick-${this.tickCount}`,
      actorId: 'system-monitor',
      role: 'SYSTEM',
      action: 'ORDER_DELIVERED_AUTONOMOUS',
      resourceId: order.id,
      previousState: OrderState.DISPATCHED,
      nextState: OrderState.DELIVERED,
      summary: `Continuous GPS monitor confirmed arrival of ${order.id} at ${order.campName}`,
    });
    this.autonomousDeliveriesCompleted += 1;
  }
}
