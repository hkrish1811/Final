import { DisasterProfile, VehicleClass } from '../../../shared/types/domain.ts';
import { EscalationCode } from '../../../shared/types/agents.ts';
import { LruCache } from '../../utils/lru-cache.ts';
import { findShortestSafePath, type AStarPathResult } from '../graph/astar.ts';
import type { RoadGraph } from '../graph/road-graph.ts';
import { DecisionStrategyFactory } from '../strategies/strategy.factory.ts';

export type RouteSafetyResult =
  | {
      ok: true;
      path: AStarPathResult;
      cacheHit: boolean;
      strategyProfile: string;
    }
  | {
      ok: false;
      code: EscalationCode.NO_SAFE_TERRESTRIAL_ROUTE;
      blockedEdgeIds: string[];
      strategyProfile: string;
    };

export class RouteSafetyAgent {
  private readonly cache: LruCache<AStarPathResult>;

  constructor(cache?: LruCache<AStarPathResult>) {
    this.cache = cache ?? new LruCache<AStarPathResult>(500, 60_000);
  }

  findSafeRoute(params: {
    graph: RoadGraph;
    originId: string;
    destId: string;
    vehicleClass: VehicleClass;
    disasterProfile: DisasterProfile;
    excludedEdgeIds?: ReadonlySet<string>;
  }): RouteSafetyResult {
    const { graph, originId, destId, vehicleClass, disasterProfile, excludedEdgeIds } = params;
    const strategy = DecisionStrategyFactory.create(disasterProfile);

    const originNode = graph.getNode(originId);
    const destNode = graph.getNode(destId);
    const sectors = [originNode?.sector, destNode?.sector].filter((s): s is string => Boolean(s));
    const epoch = graph.getCompositeEpoch(sectors);
    const excludedKey = excludedEdgeIds && excludedEdgeIds.size > 0
      ? Array.from(excludedEdgeIds).sort().join(',')
      : 'none';
    const cacheKey = `${originId}:${destId}:${vehicleClass}:${disasterProfile}:${excludedKey}:${epoch}`;

    const cached = this.cache.get(cacheKey);
    if (cached) {
      if (cached.found) {
        return { ok: true, path: cached, cacheHit: true, strategyProfile: strategy.profileName };
      }
      return {
        ok: false,
        code: EscalationCode.NO_SAFE_TERRESTRIAL_ROUTE,
        blockedEdgeIds: cached.blockedEdgeIds,
        strategyProfile: strategy.profileName,
      };
    }

    const result = findShortestSafePath(
      graph,
      originId,
      destId,
      vehicleClass,
      strategy,
      excludedEdgeIds
    );
    this.cache.set(cacheKey, result);

    if (!result.found) {
      return {
        ok: false,
        code: EscalationCode.NO_SAFE_TERRESTRIAL_ROUTE,
        blockedEdgeIds: result.blockedEdgeIds,
        strategyProfile: strategy.profileName,
      };
    }

    return {
      ok: true,
      path: result,
      cacheHit: false,
      strategyProfile: strategy.profileName,
    };
  }

  getCacheStats(): { size: number; hits: number; misses: number } {
    return this.cache.stats();
  }

  clearCache(): void {
    this.cache.clear();
  }
}
