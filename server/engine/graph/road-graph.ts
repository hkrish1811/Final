import { BridgeStatus, type RoadEdge, type RoadNode } from '../../../shared/types/domain.ts';

export function roundCoord(val: number): number {
  return Math.round(val * 100_000) / 100_000;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

export class RoadGraph {
  private readonly nodes = new Map<string, RoadNode>();
  private readonly edges = new Map<string, RoadEdge>();
  private readonly adjacency = new Map<string, string[]>();
  private readonly sectorEpochs = new Map<string, number>();
  private globalEpoch = 1;

  constructor(initialNodes: RoadNode[], initialEdges: RoadEdge[]) {
    for (const node of initialNodes) {
      this.nodes.set(node.id, {
        ...node,
        coord: {
          ...node.coord,
          lat: roundCoord(node.coord.lat),
          lng: roundCoord(node.coord.lng),
        },
      });
      this.adjacency.set(node.id, []);
      if (!this.sectorEpochs.has(node.sector)) {
        this.sectorEpochs.set(node.sector, 1);
      }
    }

    for (const edge of initialEdges) {
      this.edges.set(edge.id, { ...edge });
      this.adjacency.get(edge.from)?.push(edge.id);
      this.adjacency.get(edge.to)?.push(edge.id);
      if (!this.sectorEpochs.has(edge.sector)) {
        this.sectorEpochs.set(edge.sector, 1);
      }
    }
  }

  getNode(id: string): RoadNode | undefined {
    return this.nodes.get(id);
  }

  getEdge(id: string): RoadEdge | undefined {
    return this.edges.get(id);
  }

  getAllNodes(): RoadNode[] {
    return Array.from(this.nodes.values());
  }

  getAllEdges(): RoadEdge[] {
    return Array.from(this.edges.values());
  }

  getNeighborEdges(nodeId: string): Array<{ edge: RoadEdge; neighborId: string }> {
    const edgeIds = this.adjacency.get(nodeId) ?? [];
    const results: Array<{ edge: RoadEdge; neighborId: string }> = [];
    for (const edgeId of edgeIds) {
      const edge = this.edges.get(edgeId);
      if (!edge) continue;
      const neighborId = edge.from === nodeId ? edge.to : edge.from;
      results.push({ edge, neighborId });
    }
    return results;
  }

  getSectorEpoch(sector: string): number {
    return this.sectorEpochs.get(sector) ?? 1;
  }

  getCompositeEpoch(sectors: string[]): string {
    if (sectors.length === 0) return `g${this.globalEpoch}`;
    const unique = Array.from(new Set(sectors)).sort();
    return unique.map((s) => `${s}:${this.getSectorEpoch(s)}`).join('|') + `|g:${this.globalEpoch}`;
  }

  /**
   * Incremental O(1) edge mutation without deep-cloning the graph.
   */
  updateEdgeHazard(
    edgeId: string,
    patch: Partial<
      Pick<
        RoadEdge,
        'hazardScore' | 'bridgeStatus' | 'impassable' | 'trafficFactor' | 'sensorStale' | 'lastSensorAt' | 'hazardReason'
      >
    >
  ): RoadEdge | undefined {
    const existing = this.edges.get(edgeId);
    if (!existing) return undefined;

    Object.assign(existing, patch);
    existing.impassable =
      existing.hazardScore >= 85 || existing.bridgeStatus === BridgeStatus.WASHED_OUT;

    this.sectorEpochs.set(existing.sector, (this.sectorEpochs.get(existing.sector) ?? 1) + 1);
    this.globalEpoch += 1;
    return existing;
  }

  /**
   * Returns all edge IDs adjacent to a given edge's endpoints (for stale sensor uncertainty spillover).
   */
  getNeighbouringEdgeIds(edgeId: string): string[] {
    const edge = this.edges.get(edgeId);
    if (!edge) return [];
    const set = new Set<string>([edgeId]);
    for (const id of this.adjacency.get(edge.from) ?? []) set.add(id);
    for (const id of this.adjacency.get(edge.to) ?? []) set.add(id);
    return Array.from(set);
  }
}

export function createSeededDistrictGraph(): RoadGraph {
  const nowIso = new Date().toISOString();

  // 24 Nodes across 4 operational sectors (NORTH_RIDGE, CENTRAL_VALLEY, RIVER_DELTA, EAST_HIGHLANDS)
  // SVG viewport coordinate system: x in [50..870], y in [50..490]
  const nodes: RoadNode[] = [
    // 4 Regional Warehouses
    { id: 'WH-A', name: 'Kalpetta Central Depot (Hub A)', type: 'WAREHOUSE', sector: 'CENTRAL_VALLEY', elevationM: 760, coord: { lat: 11.6103, lng: 76.0828, x: 110, y: 150 } },
    { id: 'WH-B', name: 'Sulthan Cold-Chain Hub (Hub B)', type: 'WAREHOUSE', sector: 'NORTH_RIDGE', elevationM: 840, coord: { lat: 11.6624, lng: 76.2568, x: 250, y: 70 } },
    { id: 'WH-C', name: 'Vythiri Medical Vault (Hub C)', type: 'WAREHOUSE', sector: 'RIVER_DELTA', elevationM: 700, coord: { lat: 11.5512, lng: 76.0402, x: 110, y: 370 } },
    { id: 'WH-D', name: 'Mananthavady East Hub (Hub D)', type: 'WAREHOUSE', sector: 'EAST_HIGHLANDS', elevationM: 790, coord: { lat: 11.8014, lng: 76.0044, x: 460, y: 440 } },

    // 12 Road Junctions
    { id: 'J-01', name: 'NH-766 North Crossing', type: 'JUNCTION', sector: 'NORTH_RIDGE', elevationM: 810, coord: { lat: 11.648, lng: 76.142, x: 210, y: 155 } },
    { id: 'J-02', name: 'Kabini Causeway Junction', type: 'JUNCTION', sector: 'CENTRAL_VALLEY', elevationM: 680, coord: { lat: 11.621, lng: 76.165, x: 310, y: 195 } },
    { id: 'J-03', name: 'Meenangadi Bypass', type: 'JUNCTION', sector: 'NORTH_RIDGE', elevationM: 830, coord: { lat: 11.665, lng: 76.198, x: 390, y: 105 } },
    { id: 'J-04', name: 'Panamaram River Bridge', type: 'JUNCTION', sector: 'CENTRAL_VALLEY', elevationM: 640, coord: { lat: 11.608, lng: 76.212, x: 430, y: 215 } },
    { id: 'J-05', name: 'Banasura Spillway Fork', type: 'JUNCTION', sector: 'RIVER_DELTA', elevationM: 620, coord: { lat: 11.576, lng: 76.121, x: 245, y: 295 } },
    { id: 'J-06', name: 'Meppadi Lowland Culvert', type: 'JUNCTION', sector: 'RIVER_DELTA', elevationM: 605, coord: { lat: 11.558, lng: 76.178, x: 375, y: 315 } },
    { id: 'J-07', name: 'Pulpally Timber Road', type: 'JUNCTION', sector: 'NORTH_RIDGE', elevationM: 870, coord: { lat: 11.688, lng: 76.245, x: 540, y: 110 } },
    { id: 'J-08', name: 'Kenichira Ridge Pass', type: 'JUNCTION', sector: 'CENTRAL_VALLEY', elevationM: 775, coord: { lat: 11.635, lng: 76.258, x: 555, y: 210 } },
    { id: 'J-09', name: 'Ambalavayal Depot Fork', type: 'JUNCTION', sector: 'EAST_HIGHLANDS', elevationM: 865, coord: { lat: 11.592, lng: 76.271, x: 530, y: 325 } },
    { id: 'J-10', name: 'Chooralmala Foothill Gate', type: 'JUNCTION', sector: 'EAST_HIGHLANDS', elevationM: 940, coord: { lat: 11.545, lng: 76.298, x: 660, y: 320 } },
    { id: 'J-11', name: 'Muthanga Sanctuary Spur', type: 'JUNCTION', sector: 'NORTH_RIDGE', elevationM: 855, coord: { lat: 11.674, lng: 76.312, x: 685, y: 145 } },
    { id: 'J-12', name: 'Pozhuthana South Valley', type: 'JUNCTION', sector: 'RIVER_DELTA', elevationM: 635, coord: { lat: 11.525, lng: 76.142, x: 285, y: 425 } },

    // 6 Relief Camps
    { id: 'CAMP-1', name: 'Kaniyambetta Flood Camp', type: 'CAMP', sector: 'CENTRAL_VALLEY', elevationM: 690, coord: { lat: 11.629, lng: 76.191, x: 350, y: 255 } },
    { id: 'CAMP-2', name: 'Mundakkai River Basin Camp', type: 'CAMP', sector: 'CENTRAL_VALLEY', elevationM: 630, coord: { lat: 11.612, lng: 76.288, x: 655, y: 225 } },
    { id: 'CAMP-3', name: 'Banasura Medical Shelter', type: 'CAMP', sector: 'RIVER_DELTA', elevationM: 650, coord: { lat: 11.538, lng: 76.215, x: 430, y: 375 } },
    { id: 'CAMP-4', name: 'Noolpuzha Tribal Relief Camp', type: 'CAMP', sector: 'NORTH_RIDGE', elevationM: 880, coord: { lat: 11.682, lng: 76.355, x: 810, y: 115 } },
    { id: 'CAMP-5', name: 'Vellarimala Hillside Camp', type: 'CAMP', sector: 'EAST_HIGHLANDS', elevationM: 1180, coord: { lat: 11.536, lng: 76.365, x: 820, y: 355 } },
    { id: 'CAMP-6', name: 'Thariyode South Camp', type: 'CAMP', sector: 'RIVER_DELTA', elevationM: 615, coord: { lat: 11.508, lng: 76.088, x: 185, y: 455 } },

    // 2 NDRF Staging Points
    { id: 'STG-1', name: 'NDRF Helipad Alpha', type: 'STAGING', sector: 'NORTH_RIDGE', elevationM: 910, coord: { lat: 11.695, lng: 76.165, x: 325, y: 45 } },
    { id: 'STG-2', name: 'Kabini Boat Launch Bravo', type: 'STAGING', sector: 'EAST_HIGHLANDS', elevationM: 610, coord: { lat: 11.578, lng: 76.342, x: 780, y: 250 } },
  ];

  const mkEdge = (
    id: string,
    from: string,
    to: string,
    distanceKm: number,
    sector: string,
    opts?: {
      isLowLying?: boolean;
      slopeGradientPct?: number;
      hazardScore?: number;
      trafficFactor?: number;
      bridgeStatus?: BridgeStatus;
      hazardReason?: string;
    }
  ): RoadEdge => {
    const hazardScore = opts?.hazardScore ?? 12;
    const bridgeStatus = opts?.bridgeStatus ?? BridgeStatus.INTACT;
    return {
      id,
      from,
      to,
      distanceKm,
      sector,
      isLowLying: opts?.isLowLying ?? false,
      slopeGradientPct: opts?.slopeGradientPct ?? 4,
      bridgeStatus,
      trafficFactor: opts?.trafficFactor ?? 0.15,
      hazardScore,
      impassable: hazardScore >= 85 || bridgeStatus === BridgeStatus.WASHED_OUT,
      sensorStale: false,
      lastSensorAt: nowIso,
      hazardReason: opts?.hazardReason ?? 'Nominal surface conditions',
    };
  };

  // 42 Road Edges connecting all 24 nodes with redundant corridors + critical culvert E-14 + hillside ingress E-35/E-36
  const edges: RoadEdge[] = [
    mkEdge('E-01', 'WH-A', 'J-01', 6.4, 'CENTRAL_VALLEY', { hazardScore: 14 }),
    mkEdge('E-02', 'WH-A', 'J-05', 9.2, 'RIVER_DELTA', { isLowLying: true, hazardScore: 22 }),
    mkEdge('E-03', 'WH-A', 'WH-C', 11.5, 'RIVER_DELTA', { hazardScore: 16 }),
    mkEdge('E-04', 'WH-B', 'J-01', 8.1, 'NORTH_RIDGE', { slopeGradientPct: 6, hazardScore: 10 }),
    mkEdge('E-05', 'WH-B', 'STG-1', 5.2, 'NORTH_RIDGE', { hazardScore: 8 }),
    mkEdge('E-06', 'WH-B', 'J-03', 9.6, 'NORTH_RIDGE', { slopeGradientPct: 7, hazardScore: 15 }),
    mkEdge('E-07', 'STG-1', 'J-03', 6.8, 'NORTH_RIDGE', { hazardScore: 12 }),
    mkEdge('E-08', 'J-01', 'J-02', 7.3, 'CENTRAL_VALLEY', { isLowLying: true, hazardScore: 24 }),
    mkEdge('E-09', 'J-01', 'J-03', 10.4, 'NORTH_RIDGE', { hazardScore: 14 }),
    mkEdge('E-10', 'J-01', 'J-05', 8.5, 'RIVER_DELTA', { isLowLying: true, hazardScore: 26 }),
    mkEdge('E-11', 'J-02', 'J-04', 7.8, 'CENTRAL_VALLEY', { isLowLying: true, hazardScore: 28 }),
    mkEdge('E-12', 'J-02', 'CAMP-1', 4.6, 'CENTRAL_VALLEY', { hazardScore: 19 }),
    mkEdge('E-13', 'J-02', 'J-03', 8.9, 'NORTH_RIDGE', { slopeGradientPct: 5, hazardScore: 18 }),
    // E-14: Critical low-lying culvert bridge on main corridor to CAMP-2 (used in Scenario 1)
    mkEdge('E-14', 'J-04', 'J-08', 8.4, 'CENTRAL_VALLEY', { isLowLying: true, hazardScore: 31, hazardReason: 'Elevated Kabini water level near culvert' }),
    mkEdge('E-15', 'J-03', 'J-04', 7.6, 'CENTRAL_VALLEY', { hazardScore: 20 }),
    mkEdge('E-16', 'J-03', 'J-07', 10.8, 'NORTH_RIDGE', { slopeGradientPct: 8, hazardScore: 16 }),
    mkEdge('E-17', 'J-04', 'CAMP-1', 5.5, 'CENTRAL_VALLEY', { isLowLying: true, hazardScore: 25 }),
    mkEdge('E-18', 'J-04', 'J-06', 6.9, 'RIVER_DELTA', { isLowLying: true, hazardScore: 34 }),
    mkEdge('E-19', 'J-04', 'J-09', 9.7, 'EAST_HIGHLANDS', { slopeGradientPct: 7, hazardScore: 22 }),
    mkEdge('E-20', 'J-05', 'CAMP-1', 6.4, 'RIVER_DELTA', { isLowLying: true, hazardScore: 27 }),
    mkEdge('E-21', 'J-05', 'J-06', 8.2, 'RIVER_DELTA', { isLowLying: true, hazardScore: 32 }),
    mkEdge('E-22', 'J-05', 'WH-C', 9.1, 'RIVER_DELTA', { hazardScore: 18 }),
    mkEdge('E-23', 'WH-C', 'J-12', 9.8, 'RIVER_DELTA', { isLowLying: true, hazardScore: 24 }),
    mkEdge('E-24', 'WH-C', 'CAMP-6', 7.4, 'RIVER_DELTA', { hazardScore: 21 }),
    mkEdge('E-25', 'J-12', 'CAMP-6', 6.1, 'RIVER_DELTA', { isLowLying: true, hazardScore: 29 }),
    mkEdge('E-26', 'J-12', 'CAMP-3', 8.7, 'RIVER_DELTA', { hazardScore: 20 }),
    mkEdge('E-27', 'J-12', 'WH-D', 10.6, 'EAST_HIGHLANDS', { hazardScore: 17 }),
    mkEdge('E-28', 'J-06', 'CAMP-3', 5.4, 'RIVER_DELTA', { isLowLying: true, hazardScore: 23 }),
    mkEdge('E-29', 'J-06', 'J-09', 9.4, 'EAST_HIGHLANDS', { hazardScore: 19 }),
    mkEdge('E-30', 'CAMP-3', 'WH-D', 6.2, 'EAST_HIGHLANDS', { hazardScore: 14 }),
    mkEdge('E-31', 'CAMP-3', 'J-09', 7.9, 'EAST_HIGHLANDS', { hazardScore: 18 }),
    mkEdge('E-32', 'WH-D', 'J-09', 8.8, 'EAST_HIGHLANDS', { slopeGradientPct: 6, hazardScore: 15 }),
    mkEdge('E-33', 'J-07', 'J-08', 7.2, 'NORTH_RIDGE', { slopeGradientPct: 9, hazardScore: 18 }),
    mkEdge('E-34', 'J-07', 'J-11', 9.5, 'NORTH_RIDGE', { slopeGradientPct: 8, hazardScore: 16 }),
    mkEdge('E-35', 'J-08', 'CAMP-2', 6.8, 'CENTRAL_VALLEY', { hazardScore: 21 }),
    mkEdge('E-36', 'J-08', 'J-11', 9.1, 'NORTH_RIDGE', { slopeGradientPct: 7, hazardScore: 17 }),
    mkEdge('E-37', 'J-08', 'J-09', 8.1, 'EAST_HIGHLANDS', { slopeGradientPct: 6, hazardScore: 20 }),
    mkEdge('E-38', 'J-09', 'J-10', 8.4, 'EAST_HIGHLANDS', { slopeGradientPct: 14, hazardScore: 30 }),
    mkEdge('E-39', 'CAMP-2', 'STG-2', 7.7, 'EAST_HIGHLANDS', { isLowLying: true, hazardScore: 26 }),
    mkEdge('E-40', 'J-11', 'CAMP-4', 8.9, 'NORTH_RIDGE', { slopeGradientPct: 9, hazardScore: 19 }),
    // Two hillside ingress corridors into CAMP-5 (Vellarimala Hillside Camp) for Scenario 3
    mkEdge('E-41', 'J-10', 'CAMP-5', 9.6, 'EAST_HIGHLANDS', { slopeGradientPct: 22, hazardScore: 44, hazardReason: 'Steep ghat hairpins with wet soil saturation' }),
    mkEdge('E-42', 'STG-2', 'CAMP-5', 11.2, 'EAST_HIGHLANDS', { slopeGradientPct: 24, hazardScore: 48, hazardReason: 'Monsoon mudslide advisory on east slope' }),
  ];

  return new RoadGraph(nodes, edges);
}
