import {
  BridgeStatus,
  DisasterProfile,
  OrderState,
  SeverityTier,
  type AuditRecord,
  type OrderItemRequest,
  type ReliefCamp,
  type ReliefOrder,
  type RoadEdge,
  type SkuCode,
  type SlaMetrics,
  type SupplierWarehouse,
  type Vehicle,
  type WeatherRadarFeed,
} from '../../shared/types/domain.ts';
import {
  type DecisionTrace,
  type OperationalBriefing,
} from '../../shared/types/agents.ts';
import { hasPermission, Role, type Permission, type SessionUser } from '../../shared/types/auth.ts';
import {
  CreateOrderSchema,
  OverrideOrderSchema,
  UpdateInventorySchema,
} from '../../shared/schemas/order.schema.ts';
import {
  EdgeHazardSimulationSchema,
  FleetOverrideSchema,
} from '../../shared/schemas/telemetry.schema.ts';
import { buildWeatherRadarFeed } from '../../shared/utils/weather-radar.ts';
import { createSeededDistrictGraph, type RoadGraph } from '../../server/engine/graph/road-graph.ts';
import {
  computePriorityTriageScore,
  scoreWarehouseForSku,
} from '../../server/engine/agents/inventory-allocation.agent.ts';
import { RouteSafetyAgent } from '../../server/engine/agents/route-safety.agent.ts';
import { sanitizeString } from '../../server/middleware/sanitize.middleware.ts';
import { InventoryRepository } from '../../server/repositories/inventory.repo.ts';
import { FleetRepository } from '../../server/repositories/fleet.repo.ts';
import { OrderRepository } from '../../server/repositories/order.repo.ts';
import { redactPii } from '../../server/utils/pii-redactor.ts';
import type {
  AuditExportBundle,
  DashboardSnapshot,
  HubScoreGroup,
  PaginatedResponse,
} from './api-client.ts';
import { ApiError } from './api-client.ts';
import type { TelemetryDeltaEvent } from '../hooks/useTelemetryStream.ts';
import {
  DEMO_PERSONAS,
  deterministicHex64,
  evaluateRerouteInBrowser,
  orchestrateInBrowser,
  shortId,
} from './runtime/browser-orchestrator.ts';
import {
  runBrowserDemoScenario,
  type BrowserScenarioName,
} from './runtime/browser-scenarios.ts';

class BrowserAegisRuntime {
  private graph: RoadGraph;
  private readonly inventory = new InventoryRepository();
  private readonly fleet = new FleetRepository();
  private readonly orders = new OrderRepository();
  private readonly routeSafety = new RouteSafetyAgent();
  private auditRecords: AuditRecord[] = [];
  private auditSeq = 1000;
  private activeRole: Role = Role.COMMANDER;
  private fleetHeld = false;
  private listeners = new Set<(delta: TelemetryDeltaEvent) => void>();
  private autoAcceptTimers = new Map<string, number>();

  constructor() {
    this.graph = createSeededDistrictGraph();
    this.seedBaseline();
  }

  private currentUser(): SessionUser {
    return DEMO_PERSONAS[this.activeRole];
  }

  private emit(delta: Omit<TelemetryDeltaEvent, 'type' | 'timestamp'>): void {
    const payload: TelemetryDeltaEvent = {
      type: 'STATE_DELTA',
      timestamp: new Date().toISOString(),
      ...delta,
    };
    for (const listener of this.listeners) {
      try {
        listener(payload);
      } catch {
        // ignore subscriber errors
      }
    }
  }

  subscribe(listener: (delta: TelemetryDeltaEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private appendAudit(params: {
    action: string;
    resourceId: string;
    previousState: string;
    nextState: string;
    summary: string;
    actorId?: string;
    role?: string;
    decisionTraceHash?: string;
    correlationId?: string;
  }): AuditRecord {
    this.auditSeq += 1;
    const timestamp = new Date().toISOString();
    const record: AuditRecord = {
      id: `AUD-${this.auditSeq}`,
      timestamp,
      correlationId: params.correlationId ?? shortId('cor').toLowerCase(),
      actorId: params.actorId ?? this.currentUser().id,
      role: params.role ?? this.currentUser().role,
      action: params.action,
      resourceId: params.resourceId,
      previousState: params.previousState,
      nextState: params.nextState,
      decisionTraceHash:
        params.decisionTraceHash ??
        deterministicHex64(`${this.auditSeq}|${timestamp}|${params.action}|${params.resourceId}|${params.summary}`),
      summary: sanitizeString(params.summary),
    };
    this.auditRecords.unshift(record);
    if (this.auditRecords.length > 500) this.auditRecords.length = 500;
    return record;
  }

  private assertPermission(permission: Permission, resourceId: string): void {
    const user = this.currentUser();
    if (!hasPermission(user.role, permission)) {
      this.appendAudit({
        action: 'RBAC_ACCESS_DENIED',
        resourceId,
        previousState: 'AUTHORIZED_CHECK',
        nextState: 'FORBIDDEN_403',
        summary: `Role ${user.role} denied permission ${permission} on ${resourceId}`,
      });
      throw new ApiError({
        type: 'https://aegisgrid.local/errors/forbidden',
        title: 'Insufficient Role Permissions',
        status: 403,
        detail: `Role ${user.role} does not have permission '${permission}'`,
      });
    }
  }

  private clearTimers(): void {
    for (const timer of this.autoAcceptTimers.values()) {
      window.clearTimeout(timer);
    }
    this.autoAcceptTimers.clear();
  }

  private scheduleAutoAccept(orderId: string, delayMs: number, onExpire: () => void): void {
    const existing = this.autoAcceptTimers.get(orderId);
    if (existing !== undefined) window.clearTimeout(existing);
    const id = window.setTimeout(() => {
      this.autoAcceptTimers.delete(orderId);
      onExpire();
    }, delayMs);
    this.autoAcceptTimers.set(orderId, id);
  }

  private cancelAutoAccept(orderId: string): void {
    const existing = this.autoAcceptTimers.get(orderId);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      this.autoAcceptTimers.delete(orderId);
    }
  }

  private orchestrate(params: {
    orderId: string;
    camp: ReliefCamp;
    disasterProfile: DisasterProfile;
    items: OrderItemRequest[];
    actorId: string;
  }) {
    return orchestrateInBrowser({
      graph: this.graph,
      warehouses: this.inventory.listAll(),
      fleet: this.fleet.listVehicles(),
      routeSafety: this.routeSafety,
      ...params,
    });
  }

  private evaluateReroute(params: {
    order: ReliefOrder;
    camp: ReliefCamp;
    vehicle: Vehicle;
    breachedEdgeId: string;
    currentAnchorNodeId: string;
  }) {
    return evaluateRerouteInBrowser({
      graph: this.graph,
      routeSafety: this.routeSafety,
      ...params,
    });
  }

  private seedBaseline(): void {
    this.clearTimers();
    this.fleetHeld = false;
    this.graph = createSeededDistrictGraph();
    this.inventory.reset();
    this.fleet.reset();
    this.orders.reset();
    this.auditRecords = [];
    this.auditSeq = 1000;
    this.routeSafety.clearCache();

    const camp1 = this.fleet.getCamp('CAMP-1');
    if (!camp1) return;
    const orderId = this.orders.nextOrderId();
    const res = this.orchestrate({
      orderId,
      camp: camp1,
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
      items: [
        { sku: 'DRY_RATION_PACKS', quantity: 240 },
        { sku: 'ORS_PACKETS', quantity: 400 },
      ],
      actorId: 'cmd-01',
    });

    if (res.ok) {
      this.inventory.reserveBuckets(
        res.subDispatches.map((s) => ({ warehouseId: s.warehouseId, items: s.items }))
      );
      for (const sub of res.subDispatches) {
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
      this.orders.saveOrder({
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
        subDispatches: res.subDispatches,
        degradedTelemetry: res.trace.degradedTelemetry,
        overrideHistory: [],
        latestBriefingId: res.briefing.id,
      });
      this.orders.saveTrace(res.trace);
      this.orders.saveBriefing(res.briefing);
      this.appendAudit({
        correlationId: 'seed-boot-001',
        actorId: 'cmd-01',
        role: Role.COMMANDER,
        action: 'ORDER_DISPATCHED',
        resourceId: orderId,
        previousState: OrderState.ROUTING,
        nextState: OrderState.DISPATCHED,
        decisionTraceHash: res.trace.traceHash,
        summary: `Baseline relief convoy ${orderId} dispatched to ${camp1.name}`,
      });
    }
  }

  // ================= PUBLIC API MIRROR =================

  getSession(): { user: SessionUser; personas: SessionUser[] } {
    return {
      user: this.currentUser(),
      personas: Object.values(DEMO_PERSONAS),
    };
  }

  switchRole(role: Role): { user: SessionUser; personas: SessionUser[] } {
    const prev = this.activeRole;
    this.activeRole = role;
    this.appendAudit({
      action: 'SESSION_ROLE_SWITCHED',
      resourceId: DEMO_PERSONAS[role].id,
      previousState: prev,
      nextState: role,
      summary: `Operator switched active DEOC persona from ${prev} to ${role}`,
    });
    return this.getSession();
  }

  getDashboard(): DashboardSnapshot {
    const orders = this.orders.listAllOrders();
    const latestOrder = orders[0] ?? null;
    const warehouses = this.inventory.listAll().map((w) => redactPii(w));

    const latestHubScores: HubScoreGroup[] = latestOrder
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
          const rows = warehouses
            .map((warehouse) => {
              const breakdown = scoreWarehouseForSku({
                warehouse,
                sku: item.sku,
                requestedQty: item.quantity,
                campNodeId: latestOrder.campId,
                graph: this.graph,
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
          return { sku: item.sku, requestedQty: item.quantity, rows };
        })
      : [];

    return {
      nodes: this.graph.getAllNodes(),
      edges: this.graph.getAllEdges(),
      warehouses,
      camps: this.fleet.listCamps(),
      fleet: this.fleet.listVehicles().map((v) => redactPii(v)),
      orders,
      briefings: this.orders.listBriefings(20),
      recentTraces: this.orders.listAllTraces().slice(0, 10),
      latestHubScores,
      fleetHeld: this.fleetHeld,
      routeCacheStats: this.routeSafety.getCacheStats(),
    };
  }

  getOrderTraces(orderId: string): { order: ReliefOrder; traces: DecisionTrace[] } {
    const order = this.orders.getOrder(orderId);
    if (!order) {
      throw new ApiError({
        type: 'about:blank',
        title: 'Order Not Found',
        status: 404,
        detail: `Relief order ${orderId} does not exist`,
      });
    }
    return { order, traces: this.orders.listTracesForOrder(orderId) };
  }

  async createAndDispatchOrder(payload: {
    campId: string;
    disasterProfile: DisasterProfile;
    severityTier: SeverityTier;
    items: OrderItemRequest[];
    incidentNotes: string;
  }): Promise<{ order: ReliefOrder; trace: DecisionTrace; briefing: OperationalBriefing }> {
    this.assertPermission('order:create', 'ORDER_CREATE');
    const parsed = CreateOrderSchema.safeParse({
      ...payload,
      incidentNotes: sanitizeString(payload.incidentNotes ?? ''),
    });
    if (!parsed.success) {
      throw new ApiError({
        type: 'about:blank',
        title: 'Request Validation Failed',
        status: 400,
        detail: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }
    const camp = this.fleet.getCamp(parsed.data.campId);
    if (!camp) {
      throw new ApiError({
        type: 'about:blank',
        title: 'Camp Not Found',
        status: 404,
        detail: `Relief camp ${parsed.data.campId} not found`,
      });
    }

    const orderId = this.orders.nextOrderId();
    const nowIso = new Date().toISOString();
    const actor = this.currentUser();

    return this.inventory.withAtomicLock(() => {
      const result = this.orchestrate({
        orderId,
        camp,
        disasterProfile: parsed.data.disasterProfile,
        items: parsed.data.items,
        actorId: actor.id,
      });

      this.orders.saveTrace(result.trace);
      this.orders.saveBriefing(result.briefing);

      if (result.ok) {
        this.inventory.reserveBuckets(
          result.subDispatches.map((s) => ({ warehouseId: s.warehouseId, items: s.items }))
        );
        for (const sub of result.subDispatches) {
          const origin = this.graph.getNode(sub.warehouseId);
          this.fleet.assignVehicle({
            vehicleId: sub.vehicleId,
            orderId,
            routeEdgeIds: sub.routeEdgeIds,
            startNodeId: sub.warehouseId,
            coord: origin ? { lat: origin.coord.lat, lng: origin.coord.lng } : { lat: 11.61, lng: 76.08 },
            progressPct: 14,
          });
        }
      }

      const order: ReliefOrder = {
        id: orderId,
        campId: camp.id,
        campName: camp.name,
        disasterProfile: parsed.data.disasterProfile,
        severityTier: parsed.data.severityTier,
        state: result.ok ? OrderState.DISPATCHED : OrderState.ESCALATED,
        items: parsed.data.items,
        incidentNotes: parsed.data.incidentNotes,
        priorityTriageScore: computePriorityTriageScore(camp),
        createdAt: nowIso,
        updatedAt: nowIso,
        subDispatches: result.ok ? result.subDispatches : [],
        ...(!result.ok
          ? {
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
            }
          : {}),
        degradedTelemetry: result.trace.degradedTelemetry,
        overrideHistory: [],
        latestBriefingId: result.briefing.id,
      };

      this.orders.saveOrder(order);
      this.appendAudit({
        action: result.ok ? 'ORDER_DISPATCHED' : 'ORDER_ESCALATED',
        resourceId: orderId,
        previousState: OrderState.ROUTING,
        nextState: order.state,
        decisionTraceHash: result.trace.traceHash,
        summary: result.ok
          ? `Dispatched ${orderId} to ${camp.name} via ${result.subDispatches.map((s) => s.vehicleCallsign).join(', ')}`
          : `Escalated ${orderId} (${result.code}): ${result.reason}`,
      });
      this.emit({ changedOrders: [order], latestBriefingId: result.briefing.id });
      return { order, trace: result.trace, briefing: result.briefing };
    });
  }

  overrideOrder(
    orderId: string,
    payload: {
      action: 'ACCEPT_REROUTE' | 'FORCE_MANUAL_ROUTE' | 'APPROVE_ESCALATION_AIRDROP' | 'MARK_DELIVERED';
      overrideReason: string;
      manualEdgeIds?: string[];
    }
  ): { order: ReliefOrder } {
    this.assertPermission('order:override', orderId);
    const parsed = OverrideOrderSchema.safeParse({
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

    const order = this.orders.getOrder(orderId);
    if (!order) {
      throw new ApiError({
        type: 'about:blank',
        title: 'Order Not Found',
        status: 404,
        detail: `Relief order ${orderId} not found`,
      });
    }

    const prevState = order.state;
    const nowIso = new Date().toISOString();
    const actor = this.currentUser();

    if (parsed.data.action === 'ACCEPT_REROUTE' && order.rerouteProposal) {
      this.cancelAutoAccept(orderId);
      order.state = OrderState.DISPATCHED;
      order.rerouteProposal.status = 'ACCEPTED';
      if (order.subDispatches[0]) {
        order.subDispatches[0].routeNodeIds = [...order.rerouteProposal.proposedRouteNodeIds];
        order.subDispatches[0].routeEdgeIds = [...order.rerouteProposal.proposedRouteEdgeIds];
        order.subDispatches[0].estimatedEtaMin = order.rerouteProposal.newEtaMin;
        this.fleet.updateVehicleTelemetry(order.subDispatches[0].vehicleId, {
          status: 'EN_ROUTE',
          activeRouteEdgeIds: order.rerouteProposal.proposedRouteEdgeIds,
        });
      }
    } else if (parsed.data.action === 'APPROVE_ESCALATION_AIRDROP') {
      order.state = OrderState.DISPATCHED;
    } else if (parsed.data.action === 'MARK_DELIVERED') {
      order.state = OrderState.DELIVERED;
      for (const sub of order.subDispatches) {
        const campNode = this.graph.getNode(order.campId);
        this.fleet.releaseVehicle(
          sub.vehicleId,
          order.campId,
          campNode ? { lat: campNode.coord.lat, lng: campNode.coord.lng } : { lat: 11.6, lng: 76.1 }
        );
      }
    }

    order.updatedAt = nowIso;
    order.overrideHistory.push({
      timestamp: nowIso,
      actorId: actor.id,
      action: parsed.data.action,
      reason: parsed.data.overrideReason,
    });
    this.orders.saveOrder(order);
    this.appendAudit({
      action: `COMMANDER_${parsed.data.action}`,
      resourceId: orderId,
      previousState: prevState,
      nextState: order.state,
      summary: `Commander override (${parsed.data.action}): ${parsed.data.overrideReason}`,
    });
    this.emit({ changedOrders: [order], changedVehicles: this.fleet.listVehicles().map((v) => redactPii(v)) });
    return { order };
  }

  overrideFleetHold(payload: {
    action: 'HOLD_FLEET' | 'RESUME_FLEET';
    overrideReason: string;
  }): { fleetHeld: boolean; affectedVehicles: string[] } {
    this.assertPermission('order:override', 'DISTRICT-FLEET');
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
    this.fleetHeld = hold;
    const affected: string[] = [];
    for (const v of this.fleet.listVehicles()) {
      if (hold && v.status === 'EN_ROUTE') {
        this.fleet.updateVehicleTelemetry(v.id, { status: 'REROUTING' });
        affected.push(v.callsign);
      } else if (!hold && v.status === 'REROUTING') {
        this.fleet.updateVehicleTelemetry(v.id, { status: 'EN_ROUTE' });
        affected.push(v.callsign);
      }
    }
    this.appendAudit({
      action: hold ? 'COMMANDER_FLEET_HOLD' : 'COMMANDER_FLEET_RESUME',
      resourceId: 'DISTRICT-FLEET',
      previousState: hold ? 'ACTIVE' : 'HELD',
      nextState: hold ? 'HELD' : 'ACTIVE',
      summary: `${parsed.data.action} (${affected.length} vehicle(s)): ${parsed.data.overrideReason}`,
    });
    this.emit({ changedVehicles: this.fleet.listVehicles().map((v) => redactPii(v)) });
    return { fleetHeld: this.fleetHeld, affectedVehicles: affected };
  }

  async runDemoScenario(
    scenario: BrowserScenarioName
  ): Promise<{ scenario: string; order?: ReliefOrder; briefing?: OperationalBriefing; message?: string }> {
    this.assertPermission('simulation:run', scenario);
    return runBrowserDemoScenario(
      {
        graph: this.graph,
        inventory: this.inventory,
        fleet: this.fleet,
        orders: this.orders,
        actor: this.currentUser(),
        orchestrate: (p) => this.orchestrate(p),
        evaluateReroute: (p) => this.evaluateReroute(p),
        appendAudit: (p) => this.appendAudit(p),
        emit: (d) => this.emit(d),
        scheduleAutoAccept: (id, ms, cb) => this.scheduleAutoAccept(id, ms, cb),
        seedBaseline: () => this.seedBaseline(),
        toggleStaleTelemetry: (s) => this.toggleStaleTelemetry(s),
      },
      scenario
    );
  }

  getInventory(): { warehouses: SupplierWarehouse[] } {
    return { warehouses: this.inventory.listAll().map((w) => redactPii(w)) };
  }

  updateInventory(
    warehouseId: string,
    payload: { sku: SkuCode; quantity: number; requiresColdChain?: boolean; reason: string }
  ): { warehouse: SupplierWarehouse } {
    this.assertPermission('inventory:mutate', warehouseId);
    const parsed = UpdateInventorySchema.safeParse({
      ...payload,
      reason: sanitizeString(payload.reason),
    });
    if (!parsed.success) {
      throw new ApiError({
        type: 'about:blank',
        title: 'Request Validation Failed',
        status: 400,
        detail: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }
    const updated = this.inventory.updateStock({
      warehouseId,
      sku: parsed.data.sku,
      quantity: parsed.data.quantity,
      ...(parsed.data.requiresColdChain !== undefined
        ? { requiresColdChain: parsed.data.requiresColdChain }
        : {}),
    });
    if (!updated.ok) {
      throw new ApiError({
        type: 'about:blank',
        title: 'Inventory Constraint Violation',
        status: 409,
        detail: updated.error,
      });
    }
    this.appendAudit({
      action: 'INVENTORY_ADJUSTED',
      resourceId: `${warehouseId}:${parsed.data.sku}`,
      previousState: String(updated.previousQty),
      nextState: String(parsed.data.quantity),
      summary: `${parsed.data.sku} at ${warehouseId} updated (${updated.previousQty} -> ${parsed.data.quantity}): ${parsed.data.reason}`,
    });
    return { warehouse: redactPii(updated.warehouse) };
  }

  getAuditLogs(params: {
    cursor?: string;
    limit?: number;
    search?: string;
  }): PaginatedResponse<AuditRecord> {
    this.assertPermission('audit:read', 'AUDIT_LEDGER');
    const limit = params.limit ?? 25;
    let filtered = this.auditRecords;
    if (params.search && params.search.trim().length > 0) {
      const q = params.search.trim().toLowerCase();
      filtered = filtered.filter(
        (r) =>
          r.action.toLowerCase().includes(q) ||
          r.resourceId.toLowerCase().includes(q) ||
          r.actorId.toLowerCase().includes(q) ||
          r.role.toLowerCase().includes(q) ||
          r.summary.toLowerCase().includes(q) ||
          r.decisionTraceHash.toLowerCase().includes(q)
      );
    }
    let start = 0;
    if (params.cursor) {
      const idx = filtered.findIndex((r) => r.id === params.cursor);
      if (idx >= 0) start = idx + 1;
    }
    const items = filtered.slice(start, start + limit);
    const nextCursor = start + limit < filtered.length ? (items[items.length - 1]?.id ?? null) : null;
    return { items, nextCursor, total: filtered.length };
  }

  getAuditExportData(search?: string): AuditExportBundle {
    this.assertPermission('audit:read', 'AUDIT_EXPORT');
    const q = (search ?? '').trim().toLowerCase();
    const auditLogs = this.getAuditLogs({ limit: 250, ...(search ? { search } : {}) }).items;
    const allOrders = this.orders.listAllOrders();
    const allTraces = this.orders.listAllTraces();
    const decisionTraces = q
      ? allTraces.filter(
          (t) =>
            t.orderId.toLowerCase().includes(q) ||
            t.traceId.toLowerCase().includes(q) ||
            t.disasterProfile.toLowerCase().includes(q) ||
            t.toState.toLowerCase().includes(q) ||
            t.traceHash.toLowerCase().includes(q) ||
            t.steps.some((s) => s.agent.toLowerCase().includes(q) || s.summary.toLowerCase().includes(q))
        )
      : allTraces;

    const allEdges = this.graph.getAllEdges();
    const dispatchedOrders = allOrders.filter((o) => o.state === OrderState.DISPATCHED).length;
    const deliveredOrders = allOrders.filter((o) => o.state === OrderState.DELIVERED).length;
    const reroutingOrders = allOrders.filter((o) => o.state === OrderState.REROUTING).length;
    const escalatedOrders = allOrders.filter((o) => o.state === OrderState.ESCALATED).length;
    const totalOrders = allOrders.length;
    const fulfillmentRatePct =
      totalOrders > 0 ? Math.round(((dispatchedOrders + deliveredOrders) / totalOrders) * 1000) / 10 : 100;
    const etas = allOrders.flatMap((o) => o.subDispatches.map((s) => s.estimatedEtaMin));
    const avgEstimatedEtaMin =
      etas.length > 0 ? Math.round(etas.reduce((sum, v) => sum + v, 0) / etas.length) : 0;
    const cacheStats = this.routeSafety.getCacheStats();
    const lookups = cacheStats.hits + cacheStats.misses;
    const routeCacheHitRatePct = lookups > 0 ? Math.round((cacheStats.hits / lookups) * 1000) / 10 : 0;

    const slaMetrics: SlaMetrics = {
      generatedAt: new Date().toISOString(),
      totalOrders,
      dispatchedOrders,
      deliveredOrders,
      reroutingOrders,
      escalatedOrders,
      fulfillmentRatePct,
      avgEstimatedEtaMin,
      impassableCorridors: allEdges.filter((e) => e.impassable).length,
      degradedTelemetryEdges: allEdges.filter((e) => e.sensorStale).length,
      rbacDenials: auditLogs.filter((r) => r.action === 'RBAC_ACCESS_DENIED').length,
      routeCacheHitRatePct,
    };

    const user = this.currentUser();
    return {
      generatedAt: slaMetrics.generatedAt,
      filterQuery: (search ?? '').trim(),
      district: 'Wayanad DEOC Sector-IV',
      exportedBy: { actorId: user.id, role: user.role },
      slaMetrics,
      decisionTraces: redactPii(decisionTraces),
      auditLogs: redactPii(auditLogs),
    };
  }

  getWeatherRadar(): WeatherRadarFeed {
    return buildWeatherRadarFeed(this.graph.getAllEdges());
  }

  simulateEdgeHazard(payload: {
    edgeId: string;
    hazardScore: number;
  }): { edge: RoadEdge; triggeredReroutes: string[] } {
    this.assertPermission('simulation:run', payload.edgeId);
    const parsed = EdgeHazardSimulationSchema.safeParse(payload);
    if (!parsed.success) {
      throw new ApiError({
        type: 'about:blank',
        title: 'Request Validation Failed',
        status: 400,
        detail: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }
    const existing = this.graph.getEdge(parsed.data.edgeId);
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

    const updated = this.graph.updateEdgeHazard(parsed.data.edgeId, {
      hazardScore: parsed.data.hazardScore,
      impassable,
      bridgeStatus,
      sensorStale: false,
      lastSensorAt: new Date().toISOString(),
      hazardReason: `Manual hazard simulation: H=${parsed.data.hazardScore}`,
    })!;

    this.appendAudit({
      action: 'HAZARD_SIMULATED',
      resourceId: parsed.data.edgeId,
      previousState: `H=${existing.hazardScore}`,
      nextState: `H=${parsed.data.hazardScore}`,
      summary: `Corridor ${parsed.data.edgeId} hazard set to ${parsed.data.hazardScore}/100 (${bridgeStatus})`,
    });

    const triggeredReroutes: string[] = [];
    for (const order of this.orders.listAllOrders()) {
      if (order.state !== OrderState.DISPATCHED) continue;
      const impacted = order.subDispatches.find((s) => s.routeEdgeIds.includes(parsed.data.edgeId));
      if (!impacted) continue;
      const vehicle = this.fleet.getVehicle(impacted.vehicleId);
      const camp = this.fleet.getCamp(order.campId);
      if (!vehicle || !camp) continue;
      if (updated.impassable || updated.hazardScore >= vehicle.maxHazardThreshold) {
        const evalRes = this.evaluateReroute({
          order,
          camp,
          vehicle,
          breachedEdgeId: parsed.data.edgeId,
          currentAnchorNodeId: updated.from,
        });
        this.orders.saveTrace(evalRes.trace);
        this.orders.saveBriefing(evalRes.briefing);
        if (evalRes.ok) {
          order.state = OrderState.REROUTING;
          order.rerouteProposal = evalRes.proposal;
          this.fleet.updateVehicleTelemetry(vehicle.id, { status: 'REROUTING' });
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
        this.orders.saveOrder(order);
        triggeredReroutes.push(order.id);
      }
    }

    this.emit({ changedEdges: [updated] });
    return { edge: updated, triggeredReroutes };
  }

  toggleStaleTelemetry(stale: boolean): { stale: boolean; affectedEdges: string[] } {
    this.assertPermission('simulation:run', 'WS-2');
    const targetEdges = ['E-05', 'E-06', 'E-11', 'E-12'];
    const affected: string[] = [];
    for (const eid of targetEdges) {
      const edge = this.graph.getEdge(eid);
      if (!edge) continue;
      if (stale && !edge.sensorStale) {
        const nextHazard = Math.min(100, edge.hazardScore + 20);
        this.graph.updateEdgeHazard(eid, {
          hazardScore: nextHazard,
          impassable: nextHazard >= 85 || edge.bridgeStatus === BridgeStatus.WASHED_OUT,
          sensorStale: true,
          lastSensorAt: new Date(Date.now() - 17 * 60_000).toISOString(),
          hazardReason: 'DEGRADED_TELEMETRY: WS-2 silent 17m (+20 conservative penalty)',
        });
        affected.push(eid);
      } else if (!stale && edge.sensorStale) {
        const nextHazard = Math.max(12, edge.hazardScore - 20);
        this.graph.updateEdgeHazard(eid, {
          hazardScore: nextHazard,
          impassable: nextHazard >= 85 || edge.bridgeStatus === BridgeStatus.WASHED_OUT,
          sensorStale: false,
          lastSensorAt: new Date().toISOString(),
          hazardReason: 'WS-2 telemetry restored; nominal lowland corridor',
        });
        affected.push(eid);
      }
    }
    this.appendAudit({
      action: stale ? 'TELEMETRY_STALE' : 'TELEMETRY_RESTORED',
      resourceId: 'WS-2',
      previousState: stale ? 'FRESH' : 'STALE',
      nextState: stale ? 'STALE_DEGRADED' : 'FRESH',
      summary: stale
        ? `WS-2 silent 17m: +20 uncertainty penalty applied to ${affected.join(', ') || targetEdges.join(', ')}`
        : `WS-2 telemetry restored; conservative penalties cleared`,
    });
    return { stale, affectedEdges: affected };
  }
}

export type BrowserRuntime = BrowserAegisRuntime;

let singletonRuntime: BrowserAegisRuntime | null = null;

export function getBrowserRuntime(): BrowserAegisRuntime {
  if (!singletonRuntime) {
    singletonRuntime = new BrowserAegisRuntime();
  }
  return singletonRuntime;
}
