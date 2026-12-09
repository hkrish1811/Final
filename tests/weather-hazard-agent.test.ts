import { describe, expect, it } from 'vitest';
import { BridgeStatus } from '../shared/types/domain.ts';
import { createSeededDistrictGraph } from '../server/engine/graph/road-graph.ts';
import {
  computeNormalizedHazardScore,
  detectStaleNetworkEdges,
  ingestWeatherTelemetry,
  STALE_SENSOR_UNCERTAINTY_PENALTY,
} from '../server/engine/agents/weather-hazard.agent.ts';

describe('WeatherHazardAgent — Telemetry Scoring, Stale Spillover & Validation', () => {
  it('computes nominal hazard score proportionally from rainfall, wind, and waterlogging', () => {
    const score = computeNormalizedHazardScore({
      stationId: 'WS-01',
      edgeId: 'E-01',
      rainfallMmHr: 30,
      windSpeedKmHr: 28,
      waterloggingCm: 18,
      landslideAlert: false,
      bridgeStatus: BridgeStatus.INTACT,
      observedAt: new Date().toISOString(),
    });
    expect(score).toBe(21);
  });

  it('forces hazard score to 100 immediately when bridgeStatus is WASHED_OUT', () => {
    const score = computeNormalizedHazardScore({
      stationId: 'WS-02',
      edgeId: 'E-14',
      rainfallMmHr: 0,
      windSpeedKmHr: 5,
      waterloggingCm: 0,
      landslideAlert: false,
      bridgeStatus: BridgeStatus.WASHED_OUT,
      observedAt: new Date().toISOString(),
    });
    expect(score).toBe(100);
  });

  it('adds landslide alert (+52) and degraded bridge (+22) boosts clamped at 100', () => {
    const landslideOnly = computeNormalizedHazardScore({
      stationId: 'WS-03',
      edgeId: 'E-41',
      rainfallMmHr: 30,
      windSpeedKmHr: 21,
      waterloggingCm: 18,
      landslideAlert: true,
      bridgeStatus: BridgeStatus.INTACT,
      observedAt: new Date().toISOString(),
    });
    expect(landslideOnly).toBe(72);

    const clamped = computeNormalizedHazardScore({
      stationId: 'WS-03',
      edgeId: 'E-41',
      rainfallMmHr: 140,
      windSpeedKmHr: 120,
      waterloggingCm: 80,
      landslideAlert: true,
      bridgeStatus: BridgeStatus.DEGRADED,
      observedAt: new Date().toISOString(),
    });
    expect(clamped).toBe(100);
  });

  it('marks an edge impassable when computed hazard crosses the H >= 85 boundary', () => {
    const graph = createSeededDistrictGraph();
    const res = ingestWeatherTelemetry(graph, {
      stationId: 'WS-SLOPE-41',
      edgeId: 'E-41',
      rainfallMmHr: 110,
      windSpeedKmHr: 60,
      waterloggingCm: 45,
      landslideAlert: true,
      bridgeStatus: BridgeStatus.DEGRADED,
      observedAt: new Date().toISOString(),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.hazardScore).toBeGreaterThanOrEqual(85);
    expect(res.impassable).toBe(true);
    expect(res.degradedTelemetry).toBe(false);
    expect(graph.getEdge('E-41')?.impassable).toBe(true);
  });

  it('applies +20 conservative uncertainty penalty and propagates to neighbouring edges when sensor is stale (>15m)', () => {
    const graph = createSeededDistrictGraph();
    const neighbours = graph.getNeighbouringEdgeIds('E-11');
    expect(neighbours.length).toBeGreaterThan(0);

    const beforeNeighbourHazard = new Map<string, number>();
    for (const id of neighbours) {
      beforeNeighbourHazard.set(id, graph.getEdge(id)!.hazardScore);
    }

    const nowMs = Date.now();
    const staleIso = new Date(nowMs - 20 * 60 * 1000).toISOString();
    const res = ingestWeatherTelemetry(
      graph,
      {
        stationId: 'WS-KABINI-04',
        edgeId: 'E-11',
        rainfallMmHr: 24,
        windSpeedKmHr: 14,
        waterloggingCm: 9,
        landslideAlert: false,
        bridgeStatus: BridgeStatus.INTACT,
        observedAt: staleIso,
      },
      nowMs
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.degradedTelemetry).toBe(true);
    expect(res.affectedEdgeIds).toContain('E-11');
    expect(res.affectedEdgeIds.length).toBeGreaterThan(1);

    for (const nid of neighbours) {
      if (nid === 'E-11') continue;
      const prev = beforeNeighbourHazard.get(nid)!;
      const updated = graph.getEdge(nid)!;
      expect(updated.sensorStale).toBe(true);
      expect(updated.hazardScore).toBe(Math.min(100, prev + STALE_SENSOR_UNCERTAINTY_PENALTY));
    }
  });

  it('detects stale network edges by both explicit sensorStale flag and lastSensorAt age', () => {
    const graph = createSeededDistrictGraph();
    const nowMs = Date.now();
    expect(detectStaleNetworkEdges(graph, nowMs)).toHaveLength(0);

    graph.updateEdgeHazard('E-05', {
      lastSensorAt: new Date(nowMs - 16 * 60 * 1000).toISOString(),
    });
    const stale = detectStaleNetworkEdges(graph, nowMs);
    expect(stale.map((e) => e.id)).toContain('E-05');
  });

  it('rejects corrupted Zod telemetry payloads with CORRUPTED_TELEMETRY_FRAME', () => {
    const graph = createSeededDistrictGraph();
    const res = ingestWeatherTelemetry(graph, {
      stationId: 'WS-BAD',
      edgeId: 'E-01',
      rainfallMmHr: -42,
      windSpeedKmHr: 9999,
      waterloggingCm: 'flooded',
      landslideAlert: false,
      bridgeStatus: 'MELTED',
      observedAt: 'not-a-timestamp',
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe('CORRUPTED_TELEMETRY_FRAME');
    expect(res.issues.length).toBeGreaterThan(0);
  });

  it('rejects valid telemetry frames targeting a non-existent edge with UNKNOWN_EDGE', () => {
    const graph = createSeededDistrictGraph();
    const res = ingestWeatherTelemetry(graph, {
      stationId: 'WS-99',
      edgeId: 'E-999',
      rainfallMmHr: 12,
      windSpeedKmHr: 15,
      waterloggingCm: 4,
      landslideAlert: false,
      bridgeStatus: BridgeStatus.INTACT,
      observedAt: new Date().toISOString(),
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe('UNKNOWN_EDGE');
  });
});
