import {
  SeverityTier,
  type OrderItemRequest,
  type ReliefCamp,
  type SkuCode,
  type SupplierWarehouse,
} from '../../../shared/types/domain.ts';
import { haversineKm, type RoadGraph } from '../graph/road-graph.ts';

export interface SupplierScoreBreakdown {
  warehouseId: string;
  warehouseName: string;
  sku: SkuCode;
  availableQty: number;
  coverageScore: number;
  proximityScore: number;
  reliabilityScore: number;
  coldChainMatchScore: number;
  totalScore: number;
  distanceKm: number;
  rejectedReason?: string;
}

export interface WarehouseAllocationBucket {
  warehouseId: string;
  warehouseName: string;
  nodeId: string;
  coldChainRequired: boolean;
  items: OrderItemRequest[];
  avgSupplierScore: number;
}

export interface InventoryAllocationOutcome {
  ok: true;
  buckets: WarehouseAllocationBucket[];
  splitAllocationUsed: boolean;
  scoredCandidates: SupplierScoreBreakdown[];
  rejectedAlternatives: string[];
}

export interface InventoryAllocationDeficit {
  ok: false;
  unfulfilledItems: Array<{ sku: SkuCode; requested: number; available: number }>;
  scoredCandidates: SupplierScoreBreakdown[];
  rejectedAlternatives: string[];
}

/**
 * Deterministic Priority Triage Score used to break ties during concurrent multi-camp contention.
 */
export function computePriorityTriageScore(camp: ReliefCamp): number {
  const severityWeight =
    camp.severityTier === SeverityTier.CRITICAL
      ? 40
      : camp.severityTier === SeverityTier.HIGH
        ? 25
        : 12;
  const populationFactor = Math.min(25, (camp.population / 2000) * 25);
  const vulnerabilityFactor = Math.min(20, camp.vulnerabilityIndex * 20);
  const resupplyDelayFactor = Math.min(15, (camp.hoursSinceLastResupply / 48) * 15);
  return Math.round((severityWeight + populationFactor + vulnerabilityFactor + resupplyDelayFactor) * 10) / 10;
}

/**
 * S_supplier = 0.40 * Coverage + 0.25 * Proximity + 0.20 * Reliability + 0.15 * ColdChainMatch
 */
export function scoreWarehouseForSku(params: {
  warehouse: SupplierWarehouse;
  sku: SkuCode;
  requestedQty: number;
  campNodeId: string;
  graph: RoadGraph;
}): SupplierScoreBreakdown {
  const { warehouse, sku, requestedQty, campNodeId, graph } = params;
  const item = warehouse.inventory[sku];
  const availableQty = Math.max(0, item.quantity - item.reserved);
  const requiresColdChain = item.requiresColdChain;

  const whNode = graph.getNode(warehouse.nodeId);
  const campNode = graph.getNode(campNodeId);
  const distanceKm =
    whNode && campNode
      ? haversineKm(whNode.coord.lat, whNode.coord.lng, campNode.coord.lat, campNode.coord.lng)
      : 35;

  const coverageScore = requestedQty > 0 ? Math.min(1, availableQty / requestedQty) : 0;
  const proximityScore = Math.max(0, Math.min(1, 1 - distanceKm / 60));
  const reliabilityScore = Math.max(0, Math.min(1, warehouse.reliabilityScore));
  const coldChainMatchScore = requiresColdChain ? (warehouse.coldChainCapable ? 1 : 0) : 1;

  const totalScore =
    Math.round(
      (0.4 * coverageScore +
        0.25 * proximityScore +
        0.2 * reliabilityScore +
        0.15 * coldChainMatchScore) *
        1000
    ) / 1000;

  let rejectedReason: string | undefined;
  if (requiresColdChain && !warehouse.coldChainCapable) {
    rejectedReason = `${warehouse.id} lacks cold-chain refrigeration for ${sku}`;
  } else if (availableQty <= 0) {
    rejectedReason = `${warehouse.id} has 0 unreserved units of ${sku}`;
  }

  return {
    warehouseId: warehouse.id,
    warehouseName: warehouse.name,
    sku,
    availableQty,
    coverageScore: Math.round(coverageScore * 100) / 100,
    proximityScore: Math.round(proximityScore * 100) / 100,
    reliabilityScore: Math.round(reliabilityScore * 100) / 100,
    coldChainMatchScore,
    totalScore,
    distanceKm,
    ...(rejectedReason ? { rejectedReason } : {}),
  };
}

/**
 * Pure greedy split-order allocator separating cold-chain and ambient cargo buckets.
 */
export function allocateInventoryAcrossHubs(params: {
  warehouses: SupplierWarehouse[];
  items: OrderItemRequest[];
  campNodeId: string;
  graph: RoadGraph;
}): InventoryAllocationOutcome | InventoryAllocationDeficit {
  const { warehouses, items, campNodeId, graph } = params;
  const scoredCandidates: SupplierScoreBreakdown[] = [];
  const rejectedAlternatives: string[] = [];
  const unfulfilledItems: Array<{ sku: SkuCode; requested: number; available: number }> = [];

  // Bucket key: `${warehouseId}::${coldChain ? 'COLD' : 'AMBIENT'}` so cold-chain cargo always gets refrigerated vehicles
  const bucketMap = new Map<
    string,
    {
      warehouse: SupplierWarehouse;
      coldChainRequired: boolean;
      items: OrderItemRequest[];
      scores: number[];
    }
  >();

  let splitAllocationUsed = false;

  for (const reqItem of items) {
    const scores = warehouses
      .map((wh) =>
        scoreWarehouseForSku({
          warehouse: wh,
          sku: reqItem.sku,
          requestedQty: reqItem.quantity,
          campNodeId,
          graph,
        })
      )
      .sort((a, b) => b.totalScore - a.totalScore);

    scoredCandidates.push(...scores);

    const eligible = scores.filter((s) => !s.rejectedReason && s.availableQty > 0);
    for (const s of scores) {
      if (s.rejectedReason) {
        rejectedAlternatives.push(s.rejectedReason);
      }
    }

    let remaining = reqItem.quantity;
    let hubsUsedForSku = 0;

    for (const candidate of eligible) {
      if (remaining <= 0) break;
      const warehouse = warehouses.find((w) => w.id === candidate.warehouseId);
      if (!warehouse) continue;

      const allocateQty = Math.min(remaining, candidate.availableQty);
      if (allocateQty <= 0) continue;

      const coldChainRequired = warehouse.inventory[reqItem.sku].requiresColdChain;
      const bucketKey = `${warehouse.id}::${coldChainRequired ? 'COLD' : 'AMBIENT'}`;
      const existingBucket = bucketMap.get(bucketKey);

      if (existingBucket) {
        existingBucket.items.push({ sku: reqItem.sku, quantity: allocateQty });
        existingBucket.scores.push(candidate.totalScore);
      } else {
        bucketMap.set(bucketKey, {
          warehouse,
          coldChainRequired,
          items: [{ sku: reqItem.sku, quantity: allocateQty }],
          scores: [candidate.totalScore],
        });
      }

      remaining -= allocateQty;
      hubsUsedForSku += 1;
    }

    if (hubsUsedForSku > 1) {
      splitAllocationUsed = true;
    }

    if (remaining > 0) {
      unfulfilledItems.push({
        sku: reqItem.sku,
        requested: reqItem.quantity,
        available: reqItem.quantity - remaining,
      });
    }
  }

  if (unfulfilledItems.length > 0) {
    return {
      ok: false,
      unfulfilledItems,
      scoredCandidates,
      rejectedAlternatives,
    };
  }

  const buckets: WarehouseAllocationBucket[] = Array.from(bucketMap.values()).map((entry) => {
    const avg =
      entry.scores.reduce((sum, v) => sum + v, 0) / Math.max(1, entry.scores.length);
    return {
      warehouseId: entry.warehouse.id,
      warehouseName: entry.warehouse.name,
      nodeId: entry.warehouse.nodeId,
      coldChainRequired: entry.coldChainRequired,
      items: entry.items,
      avgSupplierScore: Math.round(avg * 1000) / 1000,
    };
  });

  if (buckets.length > 1) {
    splitAllocationUsed = true;
  }

  return {
    ok: true,
    buckets,
    splitAllocationUsed,
    scoredCandidates,
    rejectedAlternatives,
  };
}
