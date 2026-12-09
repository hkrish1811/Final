import type { NextFunction, Request, Response } from 'express';
import {
  OrderState,
  type ReliefOrder,
} from '../../shared/types/domain.ts';
import {
  CreateOrderSchema,
  OrderIdParamSchema,
  OverrideOrderSchema,
  PaginationQuerySchema,
  UpdateInventorySchema,
  WarehouseIdParamSchema,
} from '../../shared/schemas/order.schema.ts';
import { FleetOverrideSchema } from '../../shared/schemas/telemetry.schema.ts';
import {
  computePriorityTriageScore,
  scoreWarehouseForSku,
} from '../engine/agents/inventory-allocation.agent.ts';
import { transitionOrderState } from '../engine/state-machine.ts';
import { ProblemError } from '../middleware/error.handler.ts';
import type { DistrictStore } from '../repositories/district-store.ts';
import { redactPii } from '../utils/pii-redactor.ts';

export function createOrderController(store: DistrictStore) {
  return {
    getDashboardSnapshot(_req: Request, res: Response): void {
      const orders = store.orders.listAllOrders();
      const latestOrder = orders[0] ?? null;
      const warehouses = store.listRedactedWarehouses();

      const latestHubScores = latestOrder
        ? latestOrder.items.map((item) => {
            const allocatedByWh = new Map<string, number>();
            for (const sub of latestOrder.subDispatches) {
              for (const subItem of sub.items) {
                if (subItem.sku === item.sku) {
                  allocatedByWh.set(
                    sub.warehouseId,
                    (allocatedByWh.get(sub.warehouseId) ?? 0) + subItem.quantity
                  );
                }
              }
            }
            const scores = warehouses
              .map((warehouse) => {
                const breakdown = scoreWarehouseForSku({
                  warehouse,
                  sku: item.sku,
                  requestedQty: item.quantity,
                  campNodeId: latestOrder.campId,
                  graph: store.graph,
                });
                return {
                  warehouseId: breakdown.warehouseId,
                  warehouseName: breakdown.warehouseName,
                  totalScore: breakdown.totalScore,
                  allocatedQty: allocatedByWh.get(breakdown.warehouseId) ?? 0,
                  ...(breakdown.rejectedReason ? { rejectedReason: breakdown.rejectedReason } : {}),
                };
              })
              .sort((a, b) => b.totalScore - a.totalScore);

            return {
              sku: item.sku,
              requestedQty: item.quantity,
              rows: scores,
            };
          })
        : [];

      res.json({
        nodes: store.graph.getAllNodes(),
        edges: store.graph.getAllEdges(),
        warehouses,
        camps: store.fleet.listCamps(),
        fleet: store.listRedactedFleet(),
        orders,
        briefings: store.orders.listBriefings(20),
        recentTraces: store.orders.listAllTraces().slice(0, 10),
        latestHubScores,
        fleetHeld: store.fleetHeld,
        routeCacheStats: store.orchestrator.getRouteSafetyAgent().getCacheStats(),
      });
    },

    listOrders(req: Request, res: Response, next: NextFunction): void {
      try {
        const query = PaginationQuerySchema.parse(req.query);
        const page = store.orders.listOrdersPaginated({
          limit: query.limit,
          ...(query.cursor ? { cursor: query.cursor } : {}),
          ...(query.search ? { search: query.search } : {}),
          ...(query.state ? { state: query.state } : {}),
        });
        res.json(page);
      } catch (err) {
        next(err);
      }
    },

    getOrderTraces(req: Request, res: Response, next: NextFunction): void {
      try {
        const { orderId } = OrderIdParamSchema.parse(req.params);
        const order = store.orders.getOrder(orderId);
        if (!order) {
          throw new ProblemError(404, 'Order Not Found', `Relief order ${orderId} does not exist`);
        }
        res.json({
          order,
          traces: store.orders.listTracesForOrder(orderId),
        });
      } catch (err) {
        next(err);
      }
    },

    async createAndDispatchOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const body = CreateOrderSchema.parse(req.body);
        const camp = store.fleet.getCamp(body.campId);
        if (!camp) {
          throw new ProblemError(404, 'Relief Camp Not Found', `Camp ${body.campId} is unknown`);
        }

        const actor = req.user!;
        const correlationId = req.correlationId ?? 'unknown';

        const outcome = await store.inventory.withAtomicLock(async () => {
          const orderId = store.orders.nextOrderId();
          const nowIso = new Date().toISOString();
          const triageScore = computePriorityTriageScore({
            ...camp,
            severityTier: body.severityTier,
          });

          const result = await store.orchestrator.orchestrateOrder({
            orderId,
            camp: { ...camp, severityTier: body.severityTier },
            disasterProfile: body.disasterProfile,
            items: body.items,
            warehouses: store.inventory.listAll(),
            fleet: store.fleet.listVehicles(),
            graph: store.graph,
            actorId: actor.id,
          });

          store.orders.saveTrace(result.trace);
          store.orders.saveBriefing(result.briefing);

          if (!result.ok) {
            const escalatedOrder: ReliefOrder = {
              id: orderId,
              campId: camp.id,
              campName: camp.name,
              disasterProfile: body.disasterProfile,
              severityTier: body.severityTier,
              state: OrderState.ESCALATED,
              items: body.items,
              incidentNotes: body.incidentNotes,
              priorityTriageScore: triageScore,
              createdAt: nowIso,
              updatedAt: nowIso,
              subDispatches: [],
              escalation: {
                code: result.code,
                reason: result.reason,
                stagingMode:
                  result.code === 'ZERO_REGIONAL_STOCK'
                    ? 'REGIONAL_MUTUAL_AID'
                    : camp.ndrfStagingCoord.mode,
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
            store.orders.saveOrder(escalatedOrder);
            store.audit.append({
              correlationId,
              actorId: actor.id,
              role: actor.role,
              action: 'ORDER_ESCALATED',
              resourceId: orderId,
              previousState: result.trace.fromState,
              nextState: OrderState.ESCALATED,
              decisionTraceHash: result.trace.traceHash,
              summary: `Order ${orderId} escalated (${result.code}): ${result.reason}`,
            });
            store.queueOrderDelta(escalatedOrder, {
              level: 'URGENT',
              message: `Order ${orderId} for ${camp.name} escalated: ${result.code}`,
              orderId,
            });
            return { order: escalatedOrder, trace: result.trace, briefing: result.briefing };
          }

          // Reserve stock atomically and lock fleet vehicles
          const reservation = store.inventory.reserveBuckets(
            result.plan.subDispatches.map((s) => ({ warehouseId: s.warehouseId, items: s.items }))
          );
          if (!reservation.ok) {
            throw new ProblemError(409, 'Inventory Contention Conflict', reservation.error);
          }

          for (const sub of result.plan.subDispatches) {
            const originNode = store.graph.getNode(sub.warehouseId);
            const assigned = store.fleet.assignVehicle({
              vehicleId: sub.vehicleId,
              orderId,
              routeEdgeIds: sub.routeEdgeIds,
              startNodeId: sub.warehouseId,
              coord: originNode
                ? { lat: originNode.coord.lat, lng: originNode.coord.lng }
                : { lat: 11.61, lng: 76.08 },
              progressPct: 10,
            });
            if (assigned) store.queueVehicleDelta(assigned);
          }

          const dispatchedOrder: ReliefOrder = {
            id: orderId,
            campId: camp.id,
            campName: camp.name,
            disasterProfile: body.disasterProfile,
            severityTier: body.severityTier,
            state: OrderState.DISPATCHED,
            items: body.items,
            incidentNotes: body.incidentNotes,
            priorityTriageScore: triageScore,
            createdAt: nowIso,
            updatedAt: nowIso,
            subDispatches: result.plan.subDispatches,
            degradedTelemetry: result.trace.degradedTelemetry,
            overrideHistory: [],
            latestBriefingId: result.briefing.id,
          };

          store.orders.saveOrder(dispatchedOrder);
          store.audit.append({
            correlationId,
            actorId: actor.id,
            role: actor.role,
            action: 'ORDER_DISPATCHED',
            resourceId: orderId,
            previousState: OrderState.ROUTING,
            nextState: OrderState.DISPATCHED,
            decisionTraceHash: result.trace.traceHash,
            summary: `Order ${orderId} dispatched to ${camp.name} via ${result.plan.subDispatches.length} sub-dispatch(es)`,
          });
          store.queueOrderDelta(dispatchedOrder, {
            level: 'INFO',
            message: `Order ${orderId} dispatched to ${camp.name}`,
            orderId,
          });

          return { order: dispatchedOrder, trace: result.trace, briefing: result.briefing };
        });

        res.status(201).json(outcome);
      } catch (err) {
        next(err);
      }
    },

    overrideOrder(req: Request, res: Response, next: NextFunction): void {
      try {
        const { orderId } = OrderIdParamSchema.parse(req.params);
        const body = OverrideOrderSchema.parse(req.body);
        const order = store.orders.getOrder(orderId);
        if (!order) {
          throw new ProblemError(404, 'Order Not Found', `Relief order ${orderId} does not exist`);
        }

        const actor = req.user!;
        const correlationId = req.correlationId ?? 'unknown';
        const prevState = order.state;
        const nowIso = new Date().toISOString();

        if (body.action === 'ACCEPT_REROUTE') {
          if (order.state !== OrderState.REROUTING || !order.rerouteProposal) {
            throw new ProblemError(
              409,
              'Invalid Reroute Acceptance',
              `Order ${orderId} is in state ${order.state} with no pending reroute proposal`
            );
          }
          const transition = transitionOrderState({
            orderId,
            from: order.state,
            to: OrderState.DISPATCHED,
            reason: `Commander accepted safe detour: ${body.overrideReason}`,
            actorId: actor.id,
          });
          if (!transition.ok) {
            throw new ProblemError(409, 'FSM Transition Blocked', transition.error);
          }

          store.cancelAutoAcceptReroute(orderId);
          order.state = OrderState.DISPATCHED;
          order.rerouteProposal.status = 'ACCEPTED';
          if (order.subDispatches[0]) {
            order.subDispatches[0].routeNodeIds = [...order.rerouteProposal.proposedRouteNodeIds];
            order.subDispatches[0].routeEdgeIds = [...order.rerouteProposal.proposedRouteEdgeIds];
            order.subDispatches[0].estimatedEtaMin = order.rerouteProposal.newEtaMin;
            order.subDispatches[0].maxEdgeHazard = order.rerouteProposal.maxEdgeHazard;
            const updatedVeh = store.fleet.updateVehicleTelemetry(order.subDispatches[0].vehicleId, {
              status: 'EN_ROUTE',
              activeRouteEdgeIds: order.rerouteProposal.proposedRouteEdgeIds,
            });
            if (updatedVeh) store.queueVehicleDelta(updatedVeh);
          }
        } else if (body.action === 'MARK_DELIVERED') {
          const transition = transitionOrderState({
            orderId,
            from: order.state,
            to: OrderState.DELIVERED,
            reason: body.overrideReason,
            actorId: actor.id,
          });
          if (!transition.ok) {
            throw new ProblemError(409, 'FSM Transition Blocked', transition.error);
          }
          store.cancelAutoAcceptReroute(orderId);
          order.state = OrderState.DELIVERED;
          store.inventory.commitDeliveryDeduction(
            order.subDispatches.map((s) => ({ warehouseId: s.warehouseId, items: s.items }))
          );
          const campNode = store.graph.getNode(order.campId);
          for (const sub of order.subDispatches) {
            store.fleet.releaseVehicle(
              sub.vehicleId,
              order.campId,
              campNode ? { lat: campNode.coord.lat, lng: campNode.coord.lng } : { lat: 11.61, lng: 76.08 }
            );
            const released = store.fleet.getVehicle(sub.vehicleId);
            if (released) store.queueVehicleDelta(released);
          }
        } else if (body.action === 'APPROVE_ESCALATION_AIRDROP') {
          if (order.state !== OrderState.ESCALATED) {
            throw new ProblemError(
              409,
              'Invalid Escalation Approval',
              `Order ${orderId} is not in ESCALATED state`
            );
          }
          const transition = transitionOrderState({
            orderId,
            from: order.state,
            to: OrderState.DISPATCHED,
            reason: `Commander authorized NDRF air/boat drop: ${body.overrideReason}`,
            actorId: actor.id,
          });
          if (!transition.ok) {
            throw new ProblemError(409, 'FSM Transition Blocked', transition.error);
          }
          order.state = OrderState.DISPATCHED;
        } else {
          // FORCE_MANUAL_ROUTE
          if (order.state === OrderState.DELIVERED) {
            throw new ProblemError(409, 'Order Already Delivered', 'Cannot override a delivered order');
          }
          store.cancelAutoAcceptReroute(orderId);
          if (order.rerouteProposal) {
            order.rerouteProposal.status = 'OVERRIDDEN';
          }
          order.state = OrderState.DISPATCHED;
          if (body.manualEdgeIds && body.manualEdgeIds.length > 0 && order.subDispatches[0]) {
            order.subDispatches[0].routeEdgeIds = body.manualEdgeIds;
          }
        }

        order.updatedAt = nowIso;
        order.overrideHistory.push({
          actorId: actor.id,
          reason: body.overrideReason,
          timestamp: nowIso,
          action: body.action,
        });
        store.orders.saveOrder(order);

        store.audit.append({
          correlationId,
          actorId: actor.id,
          role: actor.role,
          action: `COMMANDER_${body.action}`,
          resourceId: orderId,
          previousState: prevState,
          nextState: order.state,
          summary: `Commander executed ${body.action} on ${orderId}: ${body.overrideReason}`,
        });

        store.queueOrderDelta(order, {
          level: 'INFO',
          message: `Commander executed ${body.action.replace(/_/g, ' ')} on ${orderId}`,
          orderId,
        });

        res.json({ order });
      } catch (err) {
        next(err);
      }
    },

    overrideFleetHold(req: Request, res: Response, next: NextFunction): void {
      try {
        const body = FleetOverrideSchema.parse(req.body);
        const actor = req.user!;
        const correlationId = req.correlationId ?? 'fleet-override';
        const prevHeld = store.fleetHeld;
        store.fleetHeld = body.action === 'HOLD_FLEET';

        const affected: string[] = [];
        for (const vehicle of store.fleet.listVehicles()) {
          if (body.action === 'HOLD_FLEET' && vehicle.status === 'EN_ROUTE') {
            const updated = store.fleet.updateVehicleTelemetry(vehicle.id, { status: 'REROUTING' });
            if (updated) {
              store.queueVehicleDelta(updated);
              affected.push(vehicle.callsign);
            }
          } else if (body.action === 'RESUME_FLEET' && vehicle.status === 'REROUTING') {
            const updated = store.fleet.updateVehicleTelemetry(vehicle.id, { status: 'EN_ROUTE' });
            if (updated) {
              store.queueVehicleDelta(updated);
              affected.push(vehicle.callsign);
            }
          }
        }

        store.audit.append({
          correlationId,
          actorId: actor.id,
          role: actor.role,
          action: `COMMANDER_${body.action}`,
          resourceId: 'DISTRICT-FLEET',
          previousState: prevHeld ? 'HELD' : 'ACTIVE',
          nextState: store.fleetHeld ? 'HELD' : 'ACTIVE',
          summary: `${body.action} (${affected.length} units affected): ${body.overrideReason}`,
        });

        res.json({
          fleetHeld: store.fleetHeld,
          affectedVehicles: affected,
        });
      } catch (err) {
        next(err);
      }
    },

    listInventory(_req: Request, res: Response): void {
      res.json({
        warehouses: store.listRedactedWarehouses(),
      });
    },

    updateWarehouseInventory(req: Request, res: Response, next: NextFunction): void {
      try {
        const { warehouseId } = WarehouseIdParamSchema.parse(req.params);
        const body = UpdateInventorySchema.parse(req.body);
        const actor = req.user!;
        const correlationId = req.correlationId ?? 'unknown';

        const updated = store.inventory.updateStock({
          warehouseId,
          sku: body.sku,
          quantity: body.quantity,
          ...(body.requiresColdChain !== undefined
            ? { requiresColdChain: body.requiresColdChain }
            : {}),
        });

        if (!updated.ok) {
          throw new ProblemError(400, 'Inventory Update Rejected', updated.error);
        }

        store.audit.append({
          correlationId,
          actorId: actor.id,
          role: actor.role,
          action: 'INVENTORY_MUTATED',
          resourceId: `${warehouseId}:${body.sku}`,
          previousState: String(updated.previousQty),
          nextState: String(body.quantity),
          summary: `Updated ${body.sku} at ${warehouseId} from ${updated.previousQty} to ${body.quantity}: ${body.reason}`,
        });

        res.json({
          warehouse: redactPii(updated.warehouse),
        });
      } catch (err) {
        next(err);
      }
    },
  };
}
