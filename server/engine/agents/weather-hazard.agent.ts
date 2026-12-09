import {
  BridgeStatus,
  type RoadEdge,
  type WeatherTelemetryFrame,
} from '../../../shared/types/domain.ts';
import { WeatherTelemetrySchema } from '../../../shared/schemas/telemetry.schema.ts';
import type { RoadGraph } from '../graph/road-graph.ts';

export const STALE_SENSOR_THRESHOLD_MS = 15 * 60 * 1000; // 15 minutes
export const STALE_SENSOR_UNCERTAINTY_PENALTY = 20;

export interface HazardComputationResult {
  ok: true;
  edgeId: string;
  hazardScore: number;
  impassable: boolean;
  degradedTelemetry: boolean;
  affectedEdgeIds: string[];
  reason: string;
}

export interface HazardComputationFailure {
  ok: false;
  code: 'CORRUPTED_TELEMETRY_FRAME' | 'UNKNOWN_EDGE';
  issues: string[];
}

export function computeNormalizedHazardScore(frame: WeatherTelemetryFrame): number {
  if (frame.bridgeStatus === BridgeStatus.WASHED_OUT) {
    return 100;
  }

  // Normalized contributions to [0..100]
  const rainScore = Math.min(40, (frame.rainfallMmHr / 120) * 40);
  const windScore = Math.min(20, (frame.windSpeedKmHr / 140) * 20);
  const waterScore = Math.min(35, (frame.waterloggingCm / 90) * 35);
  const landslideBoost = frame.landslideAlert ? 52 : 0;
  const bridgePenalty = frame.bridgeStatus === BridgeStatus.DEGRADED ? 22 : 0;

  return Math.min(100, Math.round(rainScore + windScore + waterScore + landslideBoost + bridgePenalty));
}

export function ingestWeatherTelemetry(
  graph: RoadGraph,
  rawFrame: unknown,
  nowMs = Date.now()
): HazardComputationResult | HazardComputationFailure {
  const parsed = WeatherTelemetrySchema.safeParse(rawFrame);
  if (!parsed.success) {
    return {
      ok: false,
      code: 'CORRUPTED_TELEMETRY_FRAME',
      issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    };
  }

  const frame = parsed.data;
  const edge = graph.getEdge(frame.edgeId);
  if (!edge) {
    return {
      ok: false,
      code: 'UNKNOWN_EDGE',
      issues: [`Edge ${frame.edgeId} does not exist in district road topology`],
    };
  }

  const observedMs = Date.parse(frame.observedAt);
  const isStale = Number.isNaN(observedMs) || nowMs - observedMs > STALE_SENSOR_THRESHOLD_MS;

  const baseScore = computeNormalizedHazardScore(frame);
  const affectedEdgeIds: string[] = [frame.edgeId];

  if (isStale) {
    const penalizedPrimary = Math.min(100, baseScore + STALE_SENSOR_UNCERTAINTY_PENALTY);
    graph.updateEdgeHazard(frame.edgeId, {
      hazardScore: penalizedPrimary,
      bridgeStatus: frame.bridgeStatus,
      sensorStale: true,
      lastSensorAt: frame.observedAt,
      hazardReason: `DEGRADED_TELEMETRY: Station ${frame.stationId} offline >15m (+${STALE_SENSOR_UNCERTAINTY_PENALTY} uncertainty penalty)`,
    });

    // Apply conservative +20 uncertainty penalty to neighbouring road edges
    const neighbours = graph.getNeighbouringEdgeIds(frame.edgeId);
    for (const neighbourId of neighbours) {
      if (neighbourId === frame.edgeId) continue;
      const nEdge = graph.getEdge(neighbourId);
      if (!nEdge) continue;
      const nextHazard = Math.min(100, nEdge.hazardScore + STALE_SENSOR_UNCERTAINTY_PENALTY);
      graph.updateEdgeHazard(neighbourId, {
        hazardScore: nextHazard,
        sensorStale: true,
        hazardReason: `Adjacent stale station ${frame.stationId} (+${STALE_SENSOR_UNCERTAINTY_PENALTY} penalty)`,
      });
      affectedEdgeIds.push(neighbourId);
    }

    return {
      ok: true,
      edgeId: frame.edgeId,
      hazardScore: penalizedPrimary,
      impassable: penalizedPrimary >= 85 || frame.bridgeStatus === BridgeStatus.WASHED_OUT,
      degradedTelemetry: true,
      affectedEdgeIds,
      reason: `Station ${frame.stationId} stale (>15 min); +20 penalty applied across ${affectedEdgeIds.length} edges`,
    };
  }

  const reasonParts: string[] = [];
  if (frame.bridgeStatus === BridgeStatus.WASHED_OUT) {
    reasonParts.push('Culvert/bridge washed out');
  } else if (frame.bridgeStatus === BridgeStatus.DEGRADED) {
    reasonParts.push('Bridge deck degraded');
  }
  if (frame.landslideAlert) {
    reasonParts.push('Active slope landslide alert');
  }
  if (frame.waterloggingCm >= 30) {
    reasonParts.push(`Waterlogging ${frame.waterloggingCm} cm`);
  }
  if (frame.rainfallMmHr >= 50) {
    reasonParts.push(`Heavy rain ${frame.rainfallMmHr} mm/hr`);
  }
  const reason = reasonParts.length > 0 ? reasonParts.join(' · ') : 'Nominal telemetry reading';

  graph.updateEdgeHazard(frame.edgeId, {
    hazardScore: baseScore,
    bridgeStatus: frame.bridgeStatus,
    sensorStale: false,
    lastSensorAt: frame.observedAt,
    hazardReason: reason,
  });

  return {
    ok: true,
    edgeId: frame.edgeId,
    hazardScore: baseScore,
    impassable: baseScore >= 85 || frame.bridgeStatus === BridgeStatus.WASHED_OUT,
    degradedTelemetry: false,
    affectedEdgeIds,
    reason,
  };
}

export function detectStaleNetworkEdges(graph: RoadGraph, nowMs = Date.now()): RoadEdge[] {
  const staleEdges: RoadEdge[] = [];
  for (const edge of graph.getAllEdges()) {
    const ts = Date.parse(edge.lastSensorAt);
    if (edge.sensorStale || (!Number.isNaN(ts) && nowMs - ts > STALE_SENSOR_THRESHOLD_MS)) {
      staleEdges.push(edge);
    }
  }
  return staleEdges;
}
