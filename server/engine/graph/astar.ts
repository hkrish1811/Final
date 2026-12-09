import type { VehicleClass } from '../../../shared/types/domain.ts';
import type { IRoutingStrategy } from '../strategies/routing-strategy.interface.ts';
import { haversineKm, type RoadGraph } from './road-graph.ts';

interface HeapItem {
  nodeId: string;
  fScore: number;
}

class MinBinaryHeap {
  private readonly items: HeapItem[] = [];

  get size(): number {
    return this.items.length;
  }

  push(item: HeapItem): void {
    this.items.push(item);
    this.bubbleUp(this.items.length - 1);
  }

  pop(): HeapItem | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length > 0 && last !== undefined) {
      this.items[0] = last;
      this.sinkDown(0);
    }
    return top;
  }

  private bubbleUp(index: number): void {
    let idx = index;
    while (idx > 0) {
      const parentIdx = (idx - 1) >> 1;
      const current = this.items[idx];
      const parent = this.items[parentIdx];
      if (!current || !parent || current.fScore >= parent.fScore) break;
      this.items[idx] = parent;
      this.items[parentIdx] = current;
      idx = parentIdx;
    }
  }

  private sinkDown(index: number): void {
    let idx = index;
    const length = this.items.length;
    while (true) {
      const leftIdx = idx * 2 + 1;
      const rightIdx = idx * 2 + 2;
      let smallest = idx;

      const smallestItem = this.items[smallest];
      const leftItem = this.items[leftIdx];
      const rightItem = this.items[rightIdx];

      if (leftIdx < length && leftItem && smallestItem && leftItem.fScore < smallestItem.fScore) {
        smallest = leftIdx;
      }
      const nextSmallestItem = this.items[smallest];
      if (rightIdx < length && rightItem && nextSmallestItem && rightItem.fScore < nextSmallestItem.fScore) {
        smallest = rightIdx;
      }
      if (smallest === idx) break;
      const a = this.items[idx];
      const b = this.items[smallest];
      if (!a || !b) break;
      this.items[idx] = b;
      this.items[smallest] = a;
      idx = smallest;
    }
  }
}

export interface AStarPathResult {
  found: boolean;
  nodeIds: string[];
  edgeIds: string[];
  totalCost: number;
  totalDistanceKm: number;
  maxEdgeHazard: number;
  estimatedEtaMin: number;
  visitedNodes: number;
  blockedEdgeIds: string[];
}

export function findShortestSafePath(
  graph: RoadGraph,
  originId: string,
  destId: string,
  vehicleClass: VehicleClass,
  strategy: IRoutingStrategy,
  excludedEdgeIds: ReadonlySet<string> = new Set()
): AStarPathResult {
  const originNode = graph.getNode(originId);
  const destNode = graph.getNode(destId);

  if (!originNode || !destNode) {
    return {
      found: false,
      nodeIds: [],
      edgeIds: [],
      totalCost: Number.POSITIVE_INFINITY,
      totalDistanceKm: 0,
      maxEdgeHazard: 100,
      estimatedEtaMin: 0,
      visitedNodes: 0,
      blockedEdgeIds: [],
    };
  }

  if (originId === destId) {
    return {
      found: true,
      nodeIds: [originId],
      edgeIds: [],
      totalCost: 0,
      totalDistanceKm: 0,
      maxEdgeHazard: 0,
      estimatedEtaMin: 0,
      visitedNodes: 1,
      blockedEdgeIds: [],
    };
  }

  const openHeap = new MinBinaryHeap();
  const gScore = new Map<string, number>([[originId, 0]]);
  const cameFrom = new Map<string, { prevNodeId: string; edgeId: string }>();
  const closed = new Set<string>();
  const blockedEdges = new Set<string>();

  // Guarantee strict A* admissibility: ensure h(u, v) <= edge.distanceKm <= edgeCost for every edge
  let admissibleScale = 1;
  for (const edge of graph.getAllEdges()) {
    const a = graph.getNode(edge.from);
    const b = graph.getNode(edge.to);
    if (!a || !b) continue;
    const straight = haversineKm(a.coord.lat, a.coord.lng, b.coord.lat, b.coord.lng);
    if (straight > 0.01) {
      const ratio = edge.distanceKm / straight;
      if (ratio < admissibleScale) {
        admissibleScale = ratio;
      }
    }
  }

  const heuristic = (nodeId: string): number => {
    const node = graph.getNode(nodeId);
    if (!node) return 0;
    return (
      haversineKm(node.coord.lat, node.coord.lng, destNode.coord.lat, destNode.coord.lng) *
      admissibleScale
    );
  };

  openHeap.push({ nodeId: originId, fScore: heuristic(originId) });
  let visitedNodes = 0;

  while (openHeap.size > 0) {
    const current = openHeap.pop();
    if (!current) break;
    const { nodeId } = current;

    if (closed.has(nodeId)) continue;
    closed.add(nodeId);
    visitedNodes += 1;

    if (nodeId === destId) {
      const nodeIds: string[] = [];
      const edgeIds: string[] = [];
      let totalDistanceKm = 0;
      let maxEdgeHazard = 0;
      let cursor = destId;

      while (cursor !== originId) {
        nodeIds.push(cursor);
        const step = cameFrom.get(cursor);
        if (!step) break;
        edgeIds.push(step.edgeId);
        const edge = graph.getEdge(step.edgeId);
        if (edge) {
          totalDistanceKm += edge.distanceKm;
          if (edge.hazardScore > maxEdgeHazard) {
            maxEdgeHazard = edge.hazardScore;
          }
        }
        cursor = step.prevNodeId;
      }
      nodeIds.push(originId);
      nodeIds.reverse();
      edgeIds.reverse();

      const roundedDist = Math.round(totalDistanceKm * 10) / 10;
      // Average disaster convoy speed scales down as hazard rises (38 km/h nominal down to 18 km/h)
      const effectiveSpeedKmh = Math.max(18, 38 - maxEdgeHazard * 0.22);
      const estimatedEtaMin = Math.max(6, Math.round((roundedDist / effectiveSpeedKmh) * 60));

      return {
        found: true,
        nodeIds,
        edgeIds,
        totalCost: Math.round((gScore.get(destId) ?? 0) * 100) / 100,
        totalDistanceKm: roundedDist,
        maxEdgeHazard,
        estimatedEtaMin,
        visitedNodes,
        blockedEdgeIds: Array.from(blockedEdges),
      };
    }

    const currentG = gScore.get(nodeId) ?? Number.POSITIVE_INFINITY;
    const neighbors = graph.getNeighborEdges(nodeId);

    for (const { edge, neighborId } of neighbors) {
      if (closed.has(neighborId)) continue;
      if (excludedEdgeIds.has(edge.id)) {
        blockedEdges.add(edge.id);
        continue;
      }

      const edgeCost = strategy.computeEdgeCost(edge, vehicleClass);
      if (!Number.isFinite(edgeCost)) {
        blockedEdges.add(edge.id);
        continue;
      }

      const tentativeG = currentG + edgeCost;
      const existingG = gScore.get(neighborId) ?? Number.POSITIVE_INFINITY;

      if (tentativeG < existingG) {
        cameFrom.set(neighborId, { prevNodeId: nodeId, edgeId: edge.id });
        gScore.set(neighborId, tentativeG);
        openHeap.push({
          nodeId: neighborId,
          fScore: tentativeG + heuristic(neighborId),
        });
      }
    }
  }

  return {
    found: false,
    nodeIds: [],
    edgeIds: [],
    totalCost: Number.POSITIVE_INFINITY,
    totalDistanceKm: 0,
    maxEdgeHazard: 100,
    estimatedEtaMin: 0,
    visitedNodes,
    blockedEdgeIds: Array.from(blockedEdges),
  };
}
