import { describe, expect, it } from 'vitest';
import { buildWeatherRadarFeed } from '../shared/utils/weather-radar.ts';
import { createSeededDistrictGraph } from '../server/engine/graph/road-graph.ts';
import { computeLatestHubScores } from '../server/controllers/dashboard-snapshot.helper.ts';
import { InventoryRepository } from '../server/repositories/inventory.repo.ts';
import { LruCache } from '../server/utils/lru-cache.ts';
import { loadEnv } from '../server/config/env.ts';
import {
  DisasterProfile,
  OrderState,
  SeverityTier,
  VehicleClass,
  type ReliefOrder,
} from '../shared/types/domain.ts';

describe('Core Utilities, LRU Cache, Weather Radar & Dashboard Scoring', () => {
  it('enforces LRU eviction order, TTL expiry, hit/miss counters, and clear cleanly', () => {
    const cache = new LruCache<number>(2, 1000);
    const t0 = 10_000;
    expect(cache.get('a', t0)).toBeUndefined();
    cache.set('a', 1, t0);
    cache.set('b', 2, t0);
    // Refresh recency of 'a' so 'b' becomes least-recently used
    expect(cache.get('a', t0 + 10)).toBe(1);
    cache.set('c', 3, t0 + 20);

    expect(cache.get('b', t0 + 30)).toBeUndefined();
    expect(cache.get('a', t0 + 30)).toBe(1);
    expect(cache.get('c', t0 + 30)).toBe(3);

    const stats = cache.stats();
    expect(stats.size).toBe(2);
    expect(stats.hits).toBe(3);
    expect(stats.misses).toBe(2);

    // TTL expiry
    expect(cache.get('a', t0 + 2000)).toBeUndefined();

    cache.clear();
    expect(cache.stats().size).toBe(0);
  });

  it('builds multi-frame animated weather radar feed from district road corridors', () => {
    const graph = createSeededDistrictGraph();
    const feed = buildWeatherRadarFeed(graph.getAllEdges());

    expect(feed.frames.length).toBeGreaterThanOrEqual(4);
    for (const frame of feed.frames) {
      expect(frame.cells.length).toBeGreaterThan(0);
      for (const cell of frame.cells) {
        expect(['LIGHT', 'MODERATE', 'HEAVY', 'EXTREME']).toContain(cell.intensity);
        expect(cell.rainfallMmHr).toBeGreaterThanOrEqual(0);
        expect(cell.rx).toBeGreaterThan(0);
        expect(cell.ry).toBeGreaterThan(0);
      }
    }
  });

  it('computes sorted hub suitability scores and allocation rollups for orders', () => {
    const graph = createSeededDistrictGraph();
    const inv = new InventoryRepository();
    const warehouses = inv.listAll();

    expect(computeLatestHubScores(null, warehouses, graph)).toEqual([]);

    const sampleOrder: ReliefOrder = {
      id: 'ORD-500',
      campId: 'CAMP-1',
      campName: 'Kaniyambetta Flood Camp',
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
      severityTier: SeverityTier.HIGH,
      state: OrderState.DISPATCHED,
      items: [{ sku: 'DRY_RATION_PACKS', quantity: 200 }],
      incidentNotes: 'Test scoring',
      priorityTriageScore: 70,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      subDispatches: [
        {
          subDispatchId: 'SUB-1',
          warehouseId: 'WH-B',
          warehouseName: 'Sulthan Bathery Cold Hub',
          vehicleId: 'VEH-07',
          vehicleCallsign: 'AEGIS-VAN-07',
          vehicleClass: VehicleClass.STANDARD_VAN,
          coldChainEnforced: false,
          items: [{ sku: 'DRY_RATION_PACKS', quantity: 200 }],
          routeNodeIds: ['WH-B', 'CAMP-1'],
          routeEdgeIds: ['E-04'],
          distanceKm: 18,
          estimatedEtaMin: 30,
          maxEdgeHazard: 22,
          supplierScore: 0.92,
        },
      ],
      degradedTelemetry: false,
      overrideHistory: [],
    };

    const groups = computeLatestHubScores(sampleOrder, warehouses, graph);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.rows.length).toBe(4);
    expect(groups[0]!.rows[0]!.totalScore).toBeGreaterThanOrEqual(groups[0]!.rows[1]!.totalScore);
    const whB = groups[0]!.rows.find((r) => r.warehouseId === 'WH-B')!;
    expect(whB.allocatedQty).toBe(200);
  });

  it('loads environment configuration with safe defaults', () => {
    const env = loadEnv();
    expect(env.PORT).toBeGreaterThan(0);
    expect(env.JWT_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(['development', 'production', 'test']).toContain(env.NODE_ENV);
  });
});
