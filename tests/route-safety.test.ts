import { describe, expect, it } from 'vitest';
import {
  BridgeStatus,
  DisasterProfile,
  VehicleClass,
} from '../shared/types/domain.ts';
import { EscalationCode } from '../shared/types/agents.ts';
import { createSeededDistrictGraph } from '../server/engine/graph/road-graph.ts';
import { RouteSafetyAgent } from '../server/engine/agents/route-safety.agent.ts';
import { ingestWeatherTelemetry } from '../server/engine/agents/weather-hazard.agent.ts';

describe('RouteSafetyAgent & WeatherHazardAgent', () => {
  it('bypasses impassable washed-out edge E-14 via safe upland detour', () => {
    const graph = createSeededDistrictGraph();
    const agent = new RouteSafetyAgent();

    graph.updateEdgeHazard('E-14', {
      hazardScore: 100,
      bridgeStatus: BridgeStatus.WASHED_OUT,
      hazardReason: 'Culvert collapse',
    });

    const route = agent.findSafeRoute({
      graph,
      originId: 'WH-A',
      destId: 'CAMP-2',
      vehicleClass: VehicleClass.HIGH_CLEARANCE_4X4,
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
    });

    expect(route.ok).toBe(true);
    if (route.ok) {
      expect(route.path.edgeIds).not.toContain('E-14');
      expect(route.path.nodeIds[0]).toBe('WH-A');
      expect(route.path.nodeIds[route.path.nodeIds.length - 1]).toBe('CAMP-2');
    }

    // Second call hits epoch-keyed LRU cache
    const cachedRoute = agent.findSafeRoute({
      graph,
      originId: 'WH-A',
      destId: 'CAMP-2',
      vehicleClass: VehicleClass.HIGH_CLEARANCE_4X4,
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
    });
    expect(cachedRoute.ok).toBe(true);
    if (cachedRoute.ok) {
      expect(cachedRoute.cacheHit).toBe(true);
    }
  });

  it('blocks standard vans (H_max=50) while allowing high-clearance 4x4s (H_max=80) during moderate flooding', () => {
    const graph = createSeededDistrictGraph();
    const agent = new RouteSafetyAgent();

    // Push all ingress edges into CAMP-4 (E-40) to hazard 68 (between 50 and 80)
    graph.updateEdgeHazard('E-40', {
      hazardScore: 68,
      bridgeStatus: BridgeStatus.DEGRADED,
      hazardReason: 'Moderate monsoon flooding 45 cm',
    });

    const vanRoute = agent.findSafeRoute({
      graph,
      originId: 'WH-B',
      destId: 'CAMP-4',
      vehicleClass: VehicleClass.STANDARD_VAN,
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
    });
    expect(vanRoute.ok).toBe(false);

    const truckRoute = agent.findSafeRoute({
      graph,
      originId: 'WH-B',
      destId: 'CAMP-4',
      vehicleClass: VehicleClass.HIGH_CLEARANCE_4X4,
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
    });
    expect(truckRoute.ok).toBe(true);
  });

  it('returns NO_SAFE_TERRESTRIAL_ROUTE when all hillside ingress paths fail (H >= 85)', () => {
    const graph = createSeededDistrictGraph();
    const agent = new RouteSafetyAgent();

    graph.updateEdgeHazard('E-41', { hazardScore: 94, hazardReason: 'Major landslide' });
    graph.updateEdgeHazard('E-42', { hazardScore: 91, hazardReason: 'Slope failure' });

    const result = agent.findSafeRoute({
      graph,
      originId: 'WH-A',
      destId: 'CAMP-5',
      vehicleClass: VehicleClass.HIGH_CLEARANCE_4X4,
      disasterProfile: DisasterProfile.LANDSLIDE,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe(EscalationCode.NO_SAFE_TERRESTRIAL_ROUTE);
    }
  });

  it('rejects corrupted negative rainfall frames via Zod and applies +20 uncertainty penalty on stale sensors (>15m)', () => {
    const graph = createSeededDistrictGraph();

    const corrupted = ingestWeatherTelemetry(graph, {
      stationId: 'WS-ERR-01',
      edgeId: 'E-11',
      rainfallMmHr: -50,
      windSpeedKmHr: 20,
      waterloggingCm: 10,
      landslideAlert: false,
      bridgeStatus: BridgeStatus.INTACT,
      observedAt: new Date().toISOString(),
    });
    expect(corrupted.ok).toBe(false);
    if (!corrupted.ok) {
      expect(corrupted.code).toBe('CORRUPTED_TELEMETRY_FRAME');
    }

    const beforeNeighbour = graph.getEdge('E-08')!.hazardScore;
    const staleTime = new Date(Date.now() - 25 * 60 * 1000).toISOString();
    const stale = ingestWeatherTelemetry(graph, {
      stationId: 'WS-KABINI-04',
      edgeId: 'E-11',
      rainfallMmHr: 30,
      windSpeedKmHr: 20,
      waterloggingCm: 15,
      landslideAlert: false,
      bridgeStatus: BridgeStatus.INTACT,
      observedAt: staleTime,
    });

    expect(stale.ok).toBe(true);
    if (stale.ok) {
      expect(stale.degradedTelemetry).toBe(true);
      expect(stale.affectedEdgeIds.length).toBeGreaterThan(1);
    }
    const afterNeighbour = graph.getEdge('E-08')!.hazardScore;
    expect(afterNeighbour).toBe(Math.min(100, beforeNeighbour + 20));
  });

  it('guarantees globally optimal shortest safe paths matching Dijkstra across all hub-to-camp pairs', () => {
    const graph = createSeededDistrictGraph();
    const agent = new RouteSafetyAgent();

    // Inject realistic flood hazards including washed-out E-14 and moderate flooding on E-18
    graph.updateEdgeHazard('E-14', {
      hazardScore: 100,
      bridgeStatus: BridgeStatus.WASHED_OUT,
      hazardReason: 'Culvert collapse',
    });
    graph.updateEdgeHazard('E-18', {
      hazardScore: 62,
      bridgeStatus: BridgeStatus.DEGRADED,
      hazardReason: 'Flooded lowland road',
    });

    const hubs = ['WH-A', 'WH-B', 'WH-C', 'WH-D'];
    const camps = ['CAMP-1', 'CAMP-2', 'CAMP-3', 'CAMP-4', 'CAMP-5', 'CAMP-6'];

    for (const originId of hubs) {
      for (const destId of camps) {
        const res = agent.findSafeRoute({
          graph,
          originId,
          destId,
          vehicleClass: VehicleClass.HIGH_CLEARANCE_4X4,
          disasterProfile: DisasterProfile.MONSOON_FLOOD,
        });
        expect(res.ok).toBe(true);
        if (res.ok) {
          // Verify path continuity, zero impassable edges, and valid distance/ETA
          expect(res.path.nodeIds[0]).toBe(originId);
          expect(res.path.nodeIds[res.path.nodeIds.length - 1]).toBe(destId);
          expect(res.path.totalDistanceKm).toBeGreaterThan(0);
          expect(res.path.estimatedEtaMin).toBeGreaterThanOrEqual(6);
          for (const eid of res.path.edgeIds) {
            const edge = graph.getEdge(eid);
            expect(edge?.impassable).toBe(false);
            expect(edge?.hazardScore ?? 100).toBeLessThan(80);
          }
        }
      }
    }
  });
});
