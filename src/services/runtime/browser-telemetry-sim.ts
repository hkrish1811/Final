import {
  BridgeStatus,
  OrderState,
  type ReliefCamp,
  type ReliefOrder,
  type RoadEdge,
  type Vehicle,
} from '../../../shared/types/domain.ts';
import {
  EdgeHazardSimulationSchema,
  FleetOverrideSchema,
} from '../../../shared/schemas/telemetry.schema.ts';
import type { RoadGraph } from '../../../server/engine/graph/road-graph.ts';
import type { FleetRepository } from '../../../server/repositories/fleet.repo.ts';
import type { OrderRepository } from '../../../server/repositories/order.repo.ts';
import { sanitizeString } from '../../../server/middleware/sanitize.middleware.ts';
import { redactPii } from '../../../server/utils/pii-redactor.ts';
import { ApiError } from '../api-client.ts';
import type { TelemetryDeltaEvent } from '../../hooks/useTelemetryStream.ts';
import type { evaluateRerouteInBrowser } from './browser-orchestrator.ts';

export interface BrowserTelemetryContext {
  graph: RoadGraph;
  fleet: FleetRepository;
  orders: OrderRepository;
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
  }) => void;
  emit: (delta: Omit<TelemetryDeltaEvent, 'type' | 'timestamp'>) => void;
}

export function simulateBrowserEdgeHazard(
  ctx: BrowserTelemetryContext,
  payload: { edgeId: string; hazardScore: number }
): { edge: RoadEdge; triggeredReroutes: string[] } {
  const parsed = EdgeHazardSimulationSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiError({
      type: 'about:blank',
      title: 'Request Validation Failed',
      status: 400,
      detail: parsed.error.issues.map((i) => i.message).join('; '),
    });
  }
  const existing = ctx.graph.getEdge(parsed.data.edgeId);
  if (!existing) {
    throw new ApiError({
      type: 'about:blank',
      title: 'Corridor Not Found',
      status: 404,
      detail: `Edge ${parsed.data.edgeId} not found`,
    });
  }

  const impassable = parsed.data.hazardScore >= 85;
  const bridgeStatus =
    parsed.data.hazardScore >= 95
      ? BridgeStatus.WASHED_OUT
      : parsed.data.hazardScore >= 60
        ? BridgeStatus.DEGRADED
        : BridgeStatus.INTACT;

  const updated = ctx.graph.updateEdgeHazard(parsed.data.edgeId, {
    hazardScore: parsed.data.hazardScore,
    impassable,
    bridgeStatus,
    sensorStale: false,
    lastSensorAt: new Date().toISOString(),
    hazardReason: `Manual hazard simulation: H=${parsed.data.hazardScore}`,
  })!;

  ctx.appendAudit({
    action: 'HAZARD_SIMULATED',
    resourceId: parsed.data.edgeId,
    previousState: `H=${existing.hazardScore}`,
    nextState: `H=${parsed.data.hazardScore}`,
    summary: `Corridor ${parsed.data.edgeId} hazard set to ${parsed.data.hazardScore}/100 (${bridgeStatus})`,
  });

  const triggeredReroutes: string[] = [];
  for (const order of ctx.orders.listAllOrders()) {
    if (order.state !== OrderState.DISPATCHED) continue;
    const impacted = order.subDispatches.find((s) => s.routeEdgeIds.includes(parsed.data.edgeId));
    if (!impacted) continue;
    const vehicle = ctx.fleet.getVehicle(impacted.vehicleId);
    const camp = ctx.fleet.getCamp(order.campId);
    if (!vehicle || !camp) continue;
    if (updated.impassable || updated.hazardScore >= vehicle.maxHazardThreshold) {
      const evalRes = ctx.evaluateReroute({
        order,
        camp,
        vehicle,
        breachedEdgeId: parsed.data.edgeId,
        currentAnchorNodeId: updated.from,
      });
      ctx.orders.saveTrace(evalRes.trace);
      ctx.orders.saveBriefing(evalRes.briefing);
      if (evalRes.ok) {
        order.state = OrderState.REROUTING;
        order.rerouteProposal = evalRes.proposal;
        ctx.fleet.updateVehicleTelemetry(vehicle.id, { status: 'REROUTING' });
      } else {
        order.state = OrderState.ESCALATED;
        order.escalation = {
          code: evalRes.code,
          reason: evalRes.reason,
          stagingMode: camp.ndrfStagingCoord.mode,
          stagingCoord: {
            lat: camp.ndrfStagingCoord.lat,
            lng: camp.ndrfStagingCoord.lng,
            label: camp.ndrfStagingCoord.label,
          },
        };
      }
      order.latestBriefingId = evalRes.briefing.id;
      order.updatedAt = new Date().toISOString();
      ctx.orders.saveOrder(order);
      triggeredReroutes.push(order.id);
    }
  }

  ctx.emit({ changedEdges: [updated] });
  return { edge: updated, triggeredReroutes };
}

export function toggleBrowserStaleTelemetry(
  ctx: Pick<BrowserTelemetryContext, 'graph' | 'appendAudit'>,
  stale: boolean
): { stale: boolean; affectedEdges: string[] } {
  const targetEdges = ['E-05', 'E-06', 'E-11', 'E-12'];
  const affected: string[] = [];
  for (const eid of targetEdges) {
    const edge = ctx.graph.getEdge(eid);
    if (!edge) continue;
    if (stale && !edge.sensorStale) {
      const nextHazard = Math.min(100, edge.hazardScore + 20);
      ctx.graph.updateEdgeHazard(eid, {
        hazardScore: nextHazard,
        impassable: nextHazard >= 85 || edge.bridgeStatus === BridgeStatus.WASHED_OUT,
        sensorStale: true,
        lastSensorAt: new Date(Date.now() - 17 * 60_000).toISOString(),
        hazardReason: 'DEGRADED_TELEMETRY: WS-2 silent 17m (+20 conservative penalty)',
      });
      affected.push(eid);
    } else if (!stale && edge.sensorStale) {
      const nextHazard = Math.max(12, edge.hazardScore - 20);
      ctx.graph.updateEdgeHazard(eid, {
        hazardScore: nextHazard,
        impassable: nextHazard >= 85 || edge.bridgeStatus === BridgeStatus.WASHED_OUT,
        sensorStale: false,
        lastSensorAt: new Date().toISOString(),
        hazardReason: 'WS-2 telemetry restored; nominal lowland corridor',
      });
      affected.push(eid);
    }
  }
  ctx.appendAudit({
    action: stale ? 'TELEMETRY_STALE' : 'TELEMETRY_RESTORED',
    resourceId: 'WS-2',
    previousState: stale ? 'FRESH' : 'STALE',
    nextState: stale ? 'STALE_DEGRADED' : 'FRESH',
    summary: stale
      ? `WS-2 silent 17m: +20 uncertainty penalty applied to ${affected.join(', ') || targetEdges.join(', ')}`
      : 'WS-2 telemetry restored; conservative penalties cleared',
  });
  return { stale, affectedEdges: affected };
}

export function applyBrowserFleetHold(
  ctx: Pick<BrowserTelemetryContext, 'fleet' | 'appendAudit' | 'emit'>,
  payload: { action: 'HOLD_FLEET' | 'RESUME_FLEET'; overrideReason: string }
): { fleetHeld: boolean; affectedVehicles: string[] } {
  const parsed = FleetOverrideSchema.safeParse({
    ...payload,
    overrideReason: sanitizeString(payload.overrideReason),
  });
  if (!parsed.success) {
    throw new ApiError({
      type: 'about:blank',
      title: 'Request Validation Failed',
      status: 400,
      detail: parsed.error.issues.map((i) => i.message).join('; '),
    });
  }

  const hold = parsed.data.action === 'HOLD_FLEET';
  const affected: string[] = [];
  for (const v of ctx.fleet.listVehicles()) {
    if (hold && v.status === 'EN_ROUTE') {
      ctx.fleet.updateVehicleTelemetry(v.id, { status: 'REROUTING' });
      affected.push(v.callsign);
    } else if (!hold && v.status === 'REROUTING') {
      ctx.fleet.updateVehicleTelemetry(v.id, { status: 'EN_ROUTE' });
      affected.push(v.callsign);
    }
  }
  ctx.appendAudit({
    action: hold ? 'COMMANDER_FLEET_HOLD' : 'COMMANDER_FLEET_RESUME',
    resourceId: 'DISTRICT-FLEET',
    previousState: hold ? 'ACTIVE' : 'HELD',
    nextState: hold ? 'HELD' : 'ACTIVE',
    summary: `${parsed.data.action} (${affected.length} vehicle(s)): ${parsed.data.overrideReason}`,
  });
  ctx.emit({ changedVehicles: ctx.fleet.listVehicles().map((v) => redactPii(v)) });
  return { fleetHeld: hold, affectedVehicles: affected };
}
