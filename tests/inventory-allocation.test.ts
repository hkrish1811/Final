import { describe, expect, it } from 'vitest';
import { createSeededDistrictGraph } from '../server/engine/graph/road-graph.ts';
import {
  allocateInventoryAcrossHubs,
  computePriorityTriageScore,
  scoreWarehouseForSku,
} from '../server/engine/agents/inventory-allocation.agent.ts';
import { InventoryRepository } from '../server/repositories/inventory.repo.ts';
import { createSeededCamps } from '../server/repositories/fleet.repo.ts';

describe('InventoryAllocationAgent', () => {
  it('picks top weighted supplier using Coverage, Proximity, Reliability, and ColdChainMatch', () => {
    const graph = createSeededDistrictGraph();
    const repo = new InventoryRepository();
    const warehouses = repo.listAll();

    const scores = warehouses
      .map((wh) =>
        scoreWarehouseForSku({
          warehouse: wh,
          sku: 'DRY_RATION_PACKS',
          requestedQty: 500,
          campNodeId: 'CAMP-1',
          graph,
        })
      )
      .sort((a, b) => b.totalScore - a.totalScore);

    expect(scores[0]?.warehouseId).toBe('WH-A');
    expect(scores[0]?.coverageScore).toBe(1);
    expect(scores[0]?.totalScore).toBeGreaterThan(scores[1]?.totalScore ?? 0);
  });

  it('executes split-order cold-chain fulfilment across Hub B (120) and Hub C (80) while enforcing cold-chain isolation', () => {
    const graph = createSeededDistrictGraph();
    const repo = new InventoryRepository();

    const result = allocateInventoryAcrossHubs({
      warehouses: repo.listAll(),
      items: [
        { sku: 'INSULIN_VIALS', quantity: 200 },
        { sku: 'DRY_RATION_PACKS', quantity: 1000 },
      ],
      campNodeId: 'CAMP-3',
      graph,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.splitAllocationUsed).toBe(true);

      const coldBuckets = result.buckets.filter((b) => b.coldChainRequired);
      const ambientBuckets = result.buckets.filter((b) => !b.coldChainRequired);

      expect(coldBuckets.length).toBe(2);
      const totalInsulin = coldBuckets.reduce(
        (sum, b) => sum + (b.items.find((i) => i.sku === 'INSULIN_VIALS')?.quantity ?? 0),
        0
      );
      expect(totalInsulin).toBe(200);
      expect(coldBuckets.map((b) => b.warehouseId).sort()).toEqual(['WH-B', 'WH-C']);

      // Hub A (ambient only) must be rejected for insulin and used for dry rations
      expect(result.rejectedAlternatives.some((r) => r.includes('WH-A') && r.includes('cold-chain'))).toBe(true);
      expect(ambientBuckets.some((b) => b.warehouseId === 'WH-A')).toBe(true);
    }
  });

  it('resolves simultaneous multi-camp resource contention via Priority Triage Score inside atomic lock without negative stock', async () => {
    const graph = createSeededDistrictGraph();
    const repo = new InventoryRepository();
    const camps = createSeededCamps();
    const campHigh = camps.find((c) => c.id === 'CAMP-2')!;
    const campLow = camps.find((c) => c.id === 'CAMP-6')!;

    expect(computePriorityTriageScore(campHigh)).toBeGreaterThan(computePriorityTriageScore(campLow));

    // Only 300 tarpaulins exist across WH-A (180) + WH-D (120)
    const contenders = [campLow, campHigh].sort(
      (a, b) => computePriorityTriageScore(b) - computePriorityTriageScore(a)
    );

    const outcomes: Array<{ campId: string; fulfilled: boolean }> = [];
    await Promise.all(
      contenders.map((camp) =>
        repo.withAtomicLock(() => {
          const alloc = allocateInventoryAcrossHubs({
            warehouses: repo.listAll(),
            items: [{ sku: 'TARPAULIN_SHEETS', quantity: 300 }],
            campNodeId: camp.nodeId,
            graph,
          });
          if (alloc.ok) {
            const reserved = repo.reserveBuckets(
              alloc.buckets.map((b) => ({ warehouseId: b.warehouseId, items: b.items }))
            );
            outcomes.push({ campId: camp.id, fulfilled: reserved.ok });
          } else {
            outcomes.push({ campId: camp.id, fulfilled: false });
          }
        })
      )
    );

    expect(outcomes.find((o) => o.campId === 'CAMP-2')?.fulfilled).toBe(true);
    expect(outcomes.find((o) => o.campId === 'CAMP-6')?.fulfilled).toBe(false);

    // Verify zero negative stock across all warehouses
    for (const wh of repo.listAll()) {
      const item = wh.inventory.TARPAULIN_SHEETS;
      expect(item.quantity - item.reserved).toBeGreaterThanOrEqual(0);
    }
  });
});
