import type { NextFunction, Request, Response } from 'express';
import { OrderState, type SlaMetrics } from '../../shared/types/domain.ts';
import { PaginationQuerySchema } from '../../shared/schemas/order.schema.ts';
import type { DistrictStore } from '../repositories/district-store.ts';
import { redactPii } from '../utils/pii-redactor.ts';

export function createAuditController(store: DistrictStore) {
  return {
    listAuditLogs(req: Request, res: Response, next: NextFunction): void {
      try {
        const query = PaginationQuerySchema.parse(req.query);
        const page = store.audit.listPaginated({
          limit: query.limit,
          ...(query.cursor ? { cursor: query.cursor } : {}),
          ...(query.search ? { search: query.search } : {}),
        });
        res.json(page);
      } catch (err) {
        next(err);
      }
    },

    getAuditExportData(req: Request, res: Response, next: NextFunction): void {
      try {
        const query = PaginationQuerySchema.parse(req.query);
        const search = query.search?.trim() ?? '';
        const q = search.toLowerCase();

        // Collect all matching audit records (capped safely at 250 for report export)
        const allAuditRecords = store.audit.listPaginated({
          limit: 250,
          ...(search ? { search } : {}),
        }).items;

        const allOrders = store.orders.listAllOrders();
        const allTraces = store.orders.listAllTraces();
        const filteredTraces = q
          ? allTraces.filter(
              (t) =>
                t.orderId.toLowerCase().includes(q) ||
                t.traceId.toLowerCase().includes(q) ||
                t.disasterProfile.toLowerCase().includes(q) ||
                t.toState.toLowerCase().includes(q) ||
                t.traceHash.toLowerCase().includes(q) ||
                t.steps.some(
                  (s) =>
                    s.agent.toLowerCase().includes(q) || s.summary.toLowerCase().includes(q)
                )
            )
          : allTraces;

        const allEdges = store.graph.getAllEdges();
        const dispatchedOrders = allOrders.filter((o) => o.state === OrderState.DISPATCHED).length;
        const deliveredOrders = allOrders.filter((o) => o.state === OrderState.DELIVERED).length;
        const reroutingOrders = allOrders.filter((o) => o.state === OrderState.REROUTING).length;
        const escalatedOrders = allOrders.filter((o) => o.state === OrderState.ESCALATED).length;
        const totalOrders = allOrders.length;

        const fulfilledCount = dispatchedOrders + deliveredOrders;
        const fulfillmentRatePct =
          totalOrders > 0 ? Math.round((fulfilledCount / totalOrders) * 1000) / 10 : 100;

        const etaValues = allOrders.flatMap((o) => o.subDispatches.map((s) => s.estimatedEtaMin));
        const avgEstimatedEtaMin =
          etaValues.length > 0
            ? Math.round(etaValues.reduce((sum, v) => sum + v, 0) / etaValues.length)
            : 0;

        const cacheStats = store.orchestrator.getRouteSafetyAgent().getCacheStats();
        const cacheLookups = cacheStats.hits + cacheStats.misses;
        const routeCacheHitRatePct =
          cacheLookups > 0 ? Math.round((cacheStats.hits / cacheLookups) * 1000) / 10 : 0;

        const rbacDenials = allAuditRecords.filter((r) => r.action === 'RBAC_ACCESS_DENIED').length;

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
          rbacDenials,
          routeCacheHitRatePct,
        };

        res.json({
          generatedAt: slaMetrics.generatedAt,
          filterQuery: search,
          district: 'Wayanad DEOC Sector-IV',
          exportedBy: {
            actorId: req.user?.id ?? 'unknown',
            role: req.user?.role ?? 'UNKNOWN',
          },
          slaMetrics,
          decisionTraces: redactPii(filteredTraces),
          auditLogs: redactPii(allAuditRecords),
        });
      } catch (err) {
        next(err);
      }
    },
  };
}
