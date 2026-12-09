import {
  BridgeStatus,
  DisasterProfile,
  VehicleClass,
  type RoadEdge,
  type RoadNode,
} from '../../../shared/types/domain.ts';
import { RoadGraph } from '../../../server/engine/graph/road-graph.ts';
import { findShortestSafePath, type AStarPathResult } from '../../../server/engine/graph/astar.ts';
import { DecisionStrategyFactory } from '../../../server/engine/strategies/strategy.factory.ts';

export interface EdgeVisualMeta {
  color: string;
  dash: string | undefined;
  statusText: string;
  isImpassable: boolean;
}

export interface PlannedRouteSegmentLabel {
  id: string;
  mx: number;
  my: number;
  km: number;
}

export interface PlannedRouteResult {
  safePath: AStarPathResult;
  rawShortest: AStarPathResult;
  safePts: string;
  segments: PlannedRouteSegmentLabel[];
  bypassedAffected: string[];
  detourDeltaKm: number;
}

export function getEdgeVisual(edge: RoadEdge): EdgeVisualMeta {
  if (edge.impassable || edge.bridgeStatus === BridgeStatus.WASHED_OUT || edge.hazardScore >= 85) {
    return {
      color: '#FF5C7A',
      dash: '1 8',
      statusText: '✕ IMPASSABLE (dotted)',
      isImpassable: true,
    };
  }
  if (edge.hazardScore >= 40 || edge.sensorStale) {
    return {
      color: '#FFB703',
      dash: '10 6',
      statusText: edge.sensorStale ? '▲ CAUTION (+20 stale)' : '▲ CAUTION (dashed)',
      isImpassable: false,
    };
  }
  return {
    color: '#4CC9F0',
    dash: undefined,
    statusText: '● SAFE (solid)',
    isImpassable: false,
  };
}

export function computePlannedRoute(
  nodes: RoadNode[],
  edges: RoadEdge[],
  nodeMap: Map<string, RoadNode>,
  originId: string,
  destId: string,
  vehicleClass: VehicleClass
): PlannedRouteResult {
  const liveGraph = new RoadGraph(nodes, edges);
  const profile =
    destId === 'CAMP-5' ? DisasterProfile.LANDSLIDE : DisasterProfile.MONSOON_FLOOD;
  const strategy = DecisionStrategyFactory.create(profile);

  const safePath = findShortestSafePath(liveGraph, originId, destId, vehicleClass, strategy);

  // Baseline unblocked shortest-distance path (ignoring hazards) for detour delta comparison
  const rawShortest = findShortestSafePath(
    liveGraph,
    originId,
    destId,
    VehicleClass.HIGH_CLEARANCE_4X4,
    {
      profileName: 'RAW_SHORTEST',
      hazardWeight: 0,
      trafficWeight: 0,
      getVehicleMaxHazard: () => 101,
      computeEdgeCost: (e) => e.distanceKm,
    }
  );

  const safePts = safePath.found
    ? safePath.nodeIds
        .map((nid) => nodeMap.get(nid))
        .filter((n): n is RoadNode => Boolean(n))
        .map((n) => `${n.coord.x},${n.coord.y}`)
        .join(' ')
    : '';

  const segments: PlannedRouteSegmentLabel[] = safePath.found
    ? safePath.edgeIds
        .map((eid) => {
          const edge = edges.find((e) => e.id === eid);
          if (!edge) return null;
          const a = nodeMap.get(edge.from);
          const b = nodeMap.get(edge.to);
          if (!a || !b) return null;
          return {
            id: eid,
            mx: (a.coord.x + b.coord.x) / 2,
            my: (a.coord.y + b.coord.y) / 2,
            km: edge.distanceKm,
          };
        })
        .filter((s): s is PlannedRouteSegmentLabel => s !== null)
    : [];

  const bypassedAffected = rawShortest.found
    ? rawShortest.edgeIds.filter((eid) => {
        const edge = edges.find((e) => e.id === eid);
        return Boolean(
          edge &&
            (edge.impassable || edge.hazardScore >= 50 || edge.sensorStale) &&
            !safePath.edgeIds.includes(eid)
        );
      })
    : [];

  const detourDeltaKm =
    safePath.found && rawShortest.found
      ? Math.max(0, Math.round((safePath.totalDistanceKm - rawShortest.totalDistanceKm) * 10) / 10)
      : 0;

  return {
    safePath,
    rawShortest,
    safePts,
    segments,
    bypassedAffected,
    detourDeltaKm,
  };
}
