import type { Response } from 'express';
import {
  DisasterProfile,
  OrderState,
  SeverityTier,
  type ReliefOrder,
  type RoadEdge,
  type Vehicle,
} from '../../shared/types/domain.ts';
import { createSeededDistrictGraph, type RoadGraph } from '../engine/graph/road-graph.ts';
import { ReliefOrchestrator } from '../engine/orchestrator.ts';
import { redactPii } from '../utils/pii-redactor.ts';
import { AuditRepository } from './audit.repo.ts';
import { FleetRepository } from './fleet.repo.ts';
import { InventoryRepository } from './inventory.repo.ts';
import { OrderRepository } from './order.repo.ts';

export interface SseDeltaPayload {
  type: 'STATE_DELTA';
  timestamp: string;
  changedEdges?: RoadEdge[];
  changedVehicles?: Vehicle[];
  changedOrders?: ReliefOrder[];
  latestBriefingId?: string;
  alert?: {
    level: 'URGENT' | 'INFO';
    message: string;
    orderId?: string;
  };
}

export class DistrictStore {
  public graph: RoadGraph;
  public readonly inventory: InventoryRepository;
  public readonly fleet: FleetRepository;
  public readonly orders: OrderRepository;
  public readonly audit: AuditRepository;
  public readonly orchestrator: ReliefOrchestrator;

  private readonly sseClients = new Set<Response>();
  private pendingEdges = new Map<string, RoadEdge>();
  private pendingVehicles = new Map<string, Vehicle>();
  private pendingOrders = new Map<string, ReliefOrder>();
  private pendingAlert: SseDeltaPayload['alert'] | undefined;
  private pendingBriefingId: string | undefined;
  private flushTimer: NodeJS.Timeout | null = null;
  private autoAcceptTimers = new Map<string, NodeJS.Timeout>();
  public fleetHeld = false;

  constructor() {
    this.graph = createSeededDistrictGraph();
    this.inventory = new InventoryRepository();
    this.fleet = new FleetRepository();
    this.orders = new OrderRepository();
    this.audit = new AuditRepository();
    this.orchestrator = new ReliefOrchestrator();
    this.startSseFlushLoop();
  }

  /**
   * Seeds initial live operational baseline so the dashboard opens with rich, authentic data.
   */
  async seedInitialOperations(): Promise<void> {
    this.clearTimers();
    this.fleetHeld = false;
    this.graph = createSeededDistrictGraph();
    this.inventory.reset();
    this.fleet.reset();
    this.orders.reset();
    this.audit.reset();
    this.orchestrator.getRouteSafetyAgent().clearCache();

    // Create 1 active nominal convoy to CAMP-1 so the command map immediately shows live operations
    const camp1 = this.fleet.getCamp('CAMP-1');
    if (camp1) {
      const orderId = this.orders.nextOrderId();
      const result = await this.orchestrator.orchestrateOrder({
        orderId,
        camp: camp1,
        disasterProfile: DisasterProfile.MONSOON_FLOOD,
        items: [
          { sku: 'DRY_RATION_PACKS', quantity: 240 },
          { sku: 'ORS_PACKETS', quantity: 400 },
        ],
        warehouses: this.inventory.listAll(),
        fleet: this.fleet.listVehicles(),
        graph: this.graph,
        actorId: 'cmd-01',
        preferOfflineBriefing: true,
      });

      if (result.ok) {
        this.inventory.reserveBuckets(
          result.plan.subDispatches.map((s) => ({ warehouseId: s.warehouseId, items: s.items }))
        );
        for (const sub of result.plan.subDispatches) {
          const midNodeId = sub.routeNodeIds[Math.floor(sub.routeNodeIds.length / 2)] ?? sub.warehouseId;
          const midNode = this.graph.getNode(midNodeId);
          this.fleet.assignVehicle({
            vehicleId: sub.vehicleId,
            orderId,
            routeEdgeIds: sub.routeEdgeIds,
            startNodeId: midNodeId,
            coord: midNode ? { lat: midNode.coord.lat, lng: midNode.coord.lng } : { lat: 11.62, lng: 76.16 },
            progressPct: 48,
          });
        }
        const now = new Date().toISOString();
        const order: ReliefOrder = {
          id: orderId,
          campId: camp1.id,
          campName: camp1.name,
          disasterProfile: DisasterProfile.MONSOON_FLOOD,
          severityTier: SeverityTier.HIGH,
          state: OrderState.DISPATCHED,
          items: [
            { sku: 'DRY_RATION_PACKS', quantity: 240 },
            { sku: 'ORS_PACKETS', quantity: 400 },
          ],
          incidentNotes: 'Routine monsoon flood resupply convoy en route to Kaniyambetta.',
          priorityTriageScore: 68.4,
          createdAt: now,
          updatedAt: now,
          subDispatches: result.plan.subDispatches,
          degradedTelemetry: result.trace.degradedTelemetry,
          overrideHistory: [],
          latestBriefingId: result.briefing.id,
        };
        this.orders.saveOrder(order);
        this.orders.saveTrace(result.trace);
        this.orders.saveBriefing(result.briefing);
        this.audit.append({
          correlationId: 'seed-boot-001',
          actorId: 'cmd-01',
          role: 'COMMANDER',
          action: 'ORDER_DISPATCHED',
          resourceId: orderId,
          previousState: OrderState.ROUTING,
          nextState: OrderState.DISPATCHED,
          decisionTraceHash: result.trace.traceHash,
          summary: `Baseline relief convoy ${orderId} dispatched to ${camp1.name}`,
        });
      }
    }
  }

  /**
   * Sanitizes fleet records for client UI / SSE by redacting driver PII (name and phone).
   */
  listRedactedFleet(): Vehicle[] {
    return this.fleet.listVehicles().map((v) => redactPii(v));
  }

  listRedactedWarehouses() {
    return this.inventory.listAll().map((w) => redactPii(w));
  }

  registerSseClient(res: Response): void {
    this.sseClients.add(res);
  }

  unregisterSseClient(res: Response): void {
    this.sseClients.delete(res);
  }

  queueEdgeDelta(edge: RoadEdge): void {
    this.pendingEdges.set(edge.id, { ...edge });
  }

  queueVehicleDelta(vehicle: Vehicle): void {
    this.pendingVehicles.set(vehicle.id, redactPii({ ...vehicle }));
  }

  queueOrderDelta(order: ReliefOrder, alert?: SseDeltaPayload['alert']): void {
    this.pendingOrders.set(order.id, structuredClone(order));
    if (order.latestBriefingId) {
      this.pendingBriefingId = order.latestBriefingId;
    }
    if (alert) {
      this.pendingAlert = alert;
    }
  }

  scheduleAutoAcceptReroute(orderId: string, delayMs: number, onExpire: () => void): void {
    const existing = this.autoAcceptTimers.get(orderId);
    if (existing) clearTimeout(existing);
    const handle = setTimeout(() => {
      this.autoAcceptTimers.delete(orderId);
      onExpire();
    }, delayMs);
    this.autoAcceptTimers.set(orderId, handle);
  }

  cancelAutoAcceptReroute(orderId: string): void {
    const existing = this.autoAcceptTimers.get(orderId);
    if (existing) {
      clearTimeout(existing);
      this.autoAcceptTimers.delete(orderId);
    }
  }

  private startSseFlushLoop(): void {
    if (this.flushTimer) return;
    // Capped at 1 Hz coalesced state diff streaming
    this.flushTimer = setInterval(() => {
      if (
        this.pendingEdges.size === 0 &&
        this.pendingVehicles.size === 0 &&
        this.pendingOrders.size === 0 &&
        !this.pendingAlert
      ) {
        return;
      }

      const payload: SseDeltaPayload = {
        type: 'STATE_DELTA',
        timestamp: new Date().toISOString(),
        ...(this.pendingEdges.size > 0 ? { changedEdges: Array.from(this.pendingEdges.values()) } : {}),
        ...(this.pendingVehicles.size > 0 ? { changedVehicles: Array.from(this.pendingVehicles.values()) } : {}),
        ...(this.pendingOrders.size > 0 ? { changedOrders: Array.from(this.pendingOrders.values()) } : {}),
        ...(this.pendingBriefingId ? { latestBriefingId: this.pendingBriefingId } : {}),
        ...(this.pendingAlert ? { alert: this.pendingAlert } : {}),
      };

      this.pendingEdges.clear();
      this.pendingVehicles.clear();
      this.pendingOrders.clear();
      this.pendingAlert = undefined;
      this.pendingBriefingId = undefined;

      if (this.sseClients.size === 0) return;
      const frame = `event: delta\ndata: ${JSON.stringify(payload)}\n\n`;
      for (const client of this.sseClients) {
        try {
          client.write(frame);
        } catch {
          this.sseClients.delete(client);
        }
      }
    }, 1000);
    this.flushTimer.unref();
  }

  clearTimers(): void {
    for (const timer of this.autoAcceptTimers.values()) {
      clearTimeout(timer);
    }
    this.autoAcceptTimers.clear();
  }

  shutdown(): void {
    this.clearTimers();
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    for (const client of this.sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();
  }
}
