import type { NextFunction, Request, Response } from 'express';
import { BridgeStatus, OrderState } from '../../shared/types/domain.ts';
import {
  EdgeHazardSimulationSchema,
  VehicleGpsUpdateSchema,
} from '../../shared/schemas/telemetry.schema.ts';
import { buildWeatherRadarFeed } from '../../shared/utils/weather-radar.ts';
import { ingestWeatherTelemetry } from '../engine/agents/weather-hazard.agent.ts';
import { transitionOrderState } from '../engine/state-machine.ts';
import { ProblemError } from '../middleware/error.handler.ts';
import type { DistrictStore } from '../repositories/district-store.ts';
import { redactPii } from '../utils/pii-redactor.ts';

export function createTelemetryController(store: DistrictStore) {
  return {
    streamEvents(req: Request, res: Response): void {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      res.write(
        `event: connected\ndata: ${JSON.stringify({
          timestamp: new Date().toISOString(),
          cadenceHz: 1,
          district: 'Wayanad DEOC Sector-IV',
        })}\n\n`
      );

      store.registerSseClient(res);

      const keepAlive = setInterval(() => {
        try {
          res.write(`: heartbeat ${Date.now()}\n\n`);
        } catch {
          clearInterval(keepAlive);
          store.unregisterSseClient(res);
        }
      }, 20_000);
      keepAlive.unref();

      req.on('close', () => {
        clearInterval(keepAlive);
        store.unregisterSseClient(res);
      });
    },

    async ingestWeather(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const result = ingestWeatherTelemetry(store.graph, req.body);
        if (!result.ok) {
          throw new ProblemError(
            400,
            'Corrupted Telemetry Frame Rejected',
            `WeatherHazardAgent rejected telemetry payload (${result.code})`,
            { errors: result.issues }
          );
        }

        for (const edgeId of result.affectedEdgeIds) {
          const updatedEdge = store.graph.getEdge(edgeId);
          if (updatedEdge) store.queueEdgeDelta(updatedEdge);
        }

        const actor = req.user!;
        const correlationId = req.correlationId ?? 'unknown';

        store.audit.append({
          correlationId,
          actorId: actor.id,
          role: actor.role,
          action: result.degradedTelemetry ? 'DEGRADED_TELEMETRY_FALLBACK' : 'WEATHER_HAZARD_INGESTED',
          resourceId: result.edgeId,
          previousState: 'ACTIVE_SENSOR',
          nextState: result.impassable ? 'IMPASSABLE' : `HAZARD_${result.hazardScore}`,
          summary: result.reason,
        });

        // Check if any DISPATCHED orders traverse the affected edge and breach H_max
        const triggeredReroutes: string[] = [];
        for (const order of store.orders.listAllOrders()) {
          if (order.state !== OrderState.DISPATCHED) continue;
          const impactedSub = order.subDispatches.find((s) =>
            s.routeEdgeIds.includes(result.edgeId)
          );
          if (!impactedSub) continue;

          const vehicle = store.fleet.getVehicle(impactedSub.vehicleId);
          const camp = store.fleet.getCamp(order.campId);
          const edge = store.graph.getEdge(result.edgeId);
          if (!vehicle || !camp || !edge) continue;

          if (edge.impassable || edge.hazardScore >= vehicle.maxHazardThreshold) {
            const toReroute = transitionOrderState({
              orderId: order.id,
              from: OrderState.DISPATCHED,
              to: OrderState.REROUTING,
              reason: `Edge ${result.edgeId} breached hazard threshold (${edge.hazardScore})`,
              actorId: 'WeatherHazardAgent',
            });
            if (!toReroute.ok) continue;

            const anchorNode = edge.from;
            const rerouteEval = await store.orchestrator.evaluateMidTransitReroute({
              order,
              camp,
              vehicle,
              breachedEdgeId: result.edgeId,
              currentAnchorNodeId: anchorNode,
              graph: store.graph,
              actorId: actor.id,
            });

            store.orders.saveTrace(rerouteEval.trace);
            store.orders.saveBriefing(rerouteEval.briefing);

            if (rerouteEval.ok) {
              order.state = OrderState.REROUTING;
              order.rerouteProposal = rerouteEval.proposal;
              order.latestBriefingId = rerouteEval.briefing.id;
              order.updatedAt = new Date().toISOString();
              store.orders.saveOrder(order);

              const vUpdated = store.fleet.updateVehicleTelemetry(vehicle.id, { status: 'REROUTING' });
              if (vUpdated) store.queueVehicleDelta(vUpdated);

              store.queueOrderDelta(order, {
                level: 'URGENT',
                message: `URGENT REROUTE: ${result.edgeId} washed out — ${order.id} awaiting detour approval (30s countdown)`,
                orderId: order.id,
              });

              store.scheduleAutoAcceptReroute(order.id, 30_000, () => {
                const current = store.orders.getOrder(order.id);
                if (!current || current.state !== OrderState.REROUTING || !current.rerouteProposal) {
                  return;
                }
                current.state = OrderState.DISPATCHED;
                current.rerouteProposal.status = 'EXPIRED_AUTO_ACCEPTED';
                current.updatedAt = new Date().toISOString();
                if (current.subDispatches[0]) {
                  current.subDispatches[0].routeNodeIds = [...current.rerouteProposal.proposedRouteNodeIds];
                  current.subDispatches[0].routeEdgeIds = [...current.rerouteProposal.proposedRouteEdgeIds];
                  current.subDispatches[0].estimatedEtaMin = current.rerouteProposal.newEtaMin;
                  const veh = store.fleet.updateVehicleTelemetry(current.subDispatches[0].vehicleId, {
                    status: 'EN_ROUTE',
                    activeRouteEdgeIds: current.rerouteProposal.proposedRouteEdgeIds,
                  });
                  if (veh) store.queueVehicleDelta(veh);
                }
                store.orders.saveOrder(current);
                store.audit.append({
                  correlationId: `auto-${order.id}`,
                  actorId: 'RouteSafetyAgent',
                  role: 'SYSTEM',
                  action: 'REROUTE_AUTO_ACCEPTED',
                  resourceId: order.id,
                  previousState: OrderState.REROUTING,
                  nextState: OrderState.DISPATCHED,
                  decisionTraceHash: rerouteEval.trace.traceHash,
                  summary: `30s countdown expired; safe detour auto-accepted for ${order.id}`,
                });
                store.queueOrderDelta(current, {
                  level: 'INFO',
                  message: `Autonomous detour auto-accepted for ${order.id}`,
                  orderId: order.id,
                });
              });
            } else {
              order.state = OrderState.ESCALATED;
              order.escalation = {
                code: rerouteEval.code,
                reason: rerouteEval.reason,
                stagingMode: camp.ndrfStagingCoord.mode,
                stagingCoord: {
                  lat: camp.ndrfStagingCoord.lat,
                  lng: camp.ndrfStagingCoord.lng,
                  label: camp.ndrfStagingCoord.label,
                },
              };
              order.latestBriefingId = rerouteEval.briefing.id;
              order.updatedAt = new Date().toISOString();
              store.orders.saveOrder(order);
              store.queueOrderDelta(order, {
                level: 'URGENT',
                message: `ESCALATED: ${order.id} isolated after ${result.edgeId} washout`,
                orderId: order.id,
              });
            }

            triggeredReroutes.push(order.id);
          }
        }

        res.json({
          telemetryResult: result,
          triggeredReroutes,
        });
      } catch (err) {
        next(err);
      }
    },

    async simulateEdgeHazard(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const body = EdgeHazardSimulationSchema.parse(req.body);
        const existing = store.graph.getEdge(body.edgeId);
        if (!existing) {
          throw new ProblemError(404, 'Corridor Not Found', `Road edge ${body.edgeId} does not exist`);
        }

        const impassable = body.hazardScore >= 85;
        const bridgeStatus =
          body.hazardScore >= 95
            ? BridgeStatus.WASHED_OUT
            : body.hazardScore >= 60
              ? BridgeStatus.DEGRADED
              : BridgeStatus.INTACT;

        const updatedEdge = store.graph.updateEdgeHazard(body.edgeId, {
          hazardScore: body.hazardScore,
          impassable,
          bridgeStatus,
          sensorStale: false,
          lastSensorAt: new Date().toISOString(),
          hazardReason: impassable
            ? `Manual hazard simulation: H=${body.hazardScore} (>=85 impassable)`
            : body.hazardScore >= 50
              ? `Manual hazard simulation: H=${body.hazardScore} (caution)`
              : `Manual hazard simulation: H=${body.hazardScore} (passable)`,
        });

        if (!updatedEdge) {
          throw new ProblemError(500, 'Hazard Update Failed', `Could not update edge ${body.edgeId}`);
        }

        store.queueEdgeDelta(updatedEdge);
        const actor = req.user!;
        const correlationId = req.correlationId ?? 'sim-hazard';

        store.audit.append({
          correlationId,
          actorId: actor.id,
          role: actor.role,
          action: 'HAZARD_SIMULATED',
          resourceId: body.edgeId,
          previousState: `H=${existing.hazardScore}`,
          nextState: `H=${body.hazardScore}`,
          summary: `Simulated corridor ${body.edgeId} hazard set to ${body.hazardScore}/100 (${bridgeStatus})`,
        });

        const triggeredReroutes: string[] = [];
        for (const order of store.orders.listAllOrders()) {
          if (order.state !== OrderState.DISPATCHED) continue;
          const impactedSub = order.subDispatches.find((s) => s.routeEdgeIds.includes(body.edgeId));
          if (!impactedSub) continue;

          const vehicle = store.fleet.getVehicle(impactedSub.vehicleId);
          const camp = store.fleet.getCamp(order.campId);
          if (!vehicle || !camp) continue;

          if (updatedEdge.impassable || updatedEdge.hazardScore >= vehicle.maxHazardThreshold) {
            const toReroute = transitionOrderState({
              orderId: order.id,
              from: OrderState.DISPATCHED,
              to: OrderState.REROUTING,
              reason: `Manual hazard on ${body.edgeId} (H=${body.hazardScore}) exceeded vehicle H_max`,
              actorId: actor.id,
            });
            if (!toReroute.ok) continue;

            const rerouteEval = await store.orchestrator.evaluateMidTransitReroute({
              order,
              camp,
              vehicle,
              breachedEdgeId: body.edgeId,
              currentAnchorNodeId: updatedEdge.from,
              graph: store.graph,
              actorId: actor.id,
              preferOfflineBriefing: true,
            });

            store.orders.saveTrace(rerouteEval.trace);
            store.orders.saveBriefing(rerouteEval.briefing);

            if (rerouteEval.ok) {
              order.state = OrderState.REROUTING;
              order.rerouteProposal = rerouteEval.proposal;
              order.latestBriefingId = rerouteEval.briefing.id;
              order.updatedAt = new Date().toISOString();
              store.orders.saveOrder(order);

              const vUpdated = store.fleet.updateVehicleTelemetry(vehicle.id, { status: 'REROUTING' });
              if (vUpdated) store.queueVehicleDelta(vUpdated);

              store.queueOrderDelta(order, {
                level: 'URGENT',
                message: `URGENT REROUTE: ${body.edgeId} reached H=${body.hazardScore} — ${order.id} holding for detour approval (30s auto-accept).`,
                orderId: order.id,
              });
            } else {
              order.state = OrderState.ESCALATED;
              order.escalation = {
                code: rerouteEval.code,
                reason: rerouteEval.reason,
                stagingMode: camp.ndrfStagingCoord.mode,
                stagingCoord: {
                  lat: camp.ndrfStagingCoord.lat,
                  lng: camp.ndrfStagingCoord.lng,
                  label: camp.ndrfStagingCoord.label,
                },
              };
              order.latestBriefingId = rerouteEval.briefing.id;
              order.updatedAt = new Date().toISOString();
              store.orders.saveOrder(order);
              store.queueOrderDelta(order, {
                level: 'URGENT',
                message: `ESCALATED: ${order.id} isolated after ${body.edgeId} reached H=${body.hazardScore}`,
                orderId: order.id,
              });
            }
            triggeredReroutes.push(order.id);
          }
        }

        res.json({ edge: updatedEdge, triggeredReroutes });
      } catch (err) {
        next(err);
      }
    },

    updateVehicleGps(req: Request, res: Response, next: NextFunction): void {
      try {
        const body = VehicleGpsUpdateSchema.parse(req.body);
        const updated = store.fleet.updateVehicleTelemetry(body.vehicleId, {
          coord: { lat: body.lat, lng: body.lng },
          progressPct: body.progressPct,
          fuelRangeKm: body.fuelRangeKm,
        });
        if (!updated) {
          throw new ProblemError(404, 'Vehicle Not Found', `Vehicle ${body.vehicleId} does not exist`);
        }
        store.queueVehicleDelta(updated);
        res.json({ vehicle: redactPii(updated) });
      } catch (err) {
        next(err);
      }
    },

    getWeatherRadarFeed(_req: Request, res: Response): void {
      res.json(buildWeatherRadarFeed(store.graph.getAllEdges()));
    },
  };
}
