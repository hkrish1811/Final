import {
  OrderState,
  type AuditRecord,
  type SlaMetrics,
} from '../../../shared/types/domain.ts';
import type { SessionUser } from '../../../shared/types/auth.ts';
import type { RoadGraph } from '../../../server/engine/graph/road-graph.ts';
import type { RouteSafetyAgent } from '../../../server/engine/agents/route-safety.agent.ts';
import type { OrderRepository } from '../../../server/repositories/order.repo.ts';
import { redactPii } from '../../../server/utils/pii-redactor.ts';
import type { AuditExportBundle, PaginatedResponse } from '../api-client.ts';

export function queryBrowserAuditLogs(
  records: AuditRecord[],
  params: { cursor?: string; limit?: number; search?: string }
): PaginatedResponse<AuditRecord> {
  const limit = params.limit ?? 25;
  let filtered = records;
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

export function buildBrowserAuditExport(params: {
  records: AuditRecord[];
  orders: OrderRepository;
  graph: RoadGraph;
  routeSafety: RouteSafetyAgent;
  user: SessionUser;
  search?: string;
}): AuditExportBundle {
  const q = (params.search ?? '').trim().toLowerCase();
  const auditLogs = queryBrowserAuditLogs(params.records, {
    limit: 250,
    ...(params.search ? { search: params.search } : {}),
  }).items;
  const allOrders = params.orders.listAllOrders();
  const allTraces = params.orders.listAllTraces();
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

  const allEdges = params.graph.getAllEdges();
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
  const cacheStats = params.routeSafety.getCacheStats();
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

  return {
    generatedAt: slaMetrics.generatedAt,
    filterQuery: (params.search ?? '').trim(),
    district: 'Wayanad DEOC Sector-IV',
    exportedBy: { actorId: params.user.id, role: params.user.role },
    slaMetrics,
    decisionTraces: redactPii(decisionTraces),
    auditLogs: redactPii(auditLogs),
  };
}
