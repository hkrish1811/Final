import type {
  ReliefOrder,
  SkuCode,
  SupplierWarehouse,
} from '../../shared/types/domain.ts';
import type { RoadGraph } from '../engine/graph/road-graph.ts';
import { scoreWarehouseForSku } from '../engine/agents/inventory-allocation.agent.ts';

export interface HubScoreRowDto {
  warehouseId: string;
  warehouseName: string;
  totalScore: number;
  allocatedQty: number;
  rejectedReason?: string;
}

export interface HubScoreGroupDto {
  sku: SkuCode;
  requestedQty: number;
  rows: HubScoreRowDto[];
}

/**
 * Computes multi-criteria warehouse suitability scores for the latest relief order's SKUs.
 * Reused across both the Express dashboard controller and the standalone static browser runtime.
 */
export function computeLatestHubScores(
  latestOrder: ReliefOrder | null,
  warehouses: SupplierWarehouse[],
  graph: RoadGraph
): HubScoreGroupDto[] {
  if (!latestOrder) return [];

  return latestOrder.items.map((item) => {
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

    const rows: HubScoreRowDto[] = warehouses
      .map((warehouse) => {
        const breakdown = scoreWarehouseForSku({
          warehouse,
          sku: item.sku,
          requestedQty: item.quantity,
          campNodeId: latestOrder.campId,
          graph,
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
      rows,
    };
  });
}
