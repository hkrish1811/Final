import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  OrderState,
  VehicleClass,
  type ReliefOrder,
  type RoadEdge,
  type RoadNode,
  type Vehicle,
  type WeatherRadarFeed,
} from '../../../shared/types/domain.ts';
import { apiClient } from '../../services/api-client.ts';
import { DistrictSvgCanvas } from './DistrictSvgCanvas.tsx';
import { EdgeHazardInspector } from './EdgeHazardInspector.tsx';
import { computePlannedRoute } from './map-utils.ts';
import { RoadNetworkTableTwin } from './RoadNetworkTableTwin.tsx';
import { RoutePlannerBar } from './RoutePlannerBar.tsx';
import { WeatherRadarControlBar } from './WeatherRadarOverlay.tsx';

interface DistrictNetworkMapProps {
  nodes: RoadNode[];
  edges: RoadEdge[];
  fleet: Vehicle[];
  orders: ReliefOrder[];
  selectedOrderId: string | null;
  canSimulateHazard: boolean;
  onSimulateEdgeHazard: (edgeId: string, hazardScore: number) => Promise<void>;
  onDenySimulate: () => void;
}

export const DistrictNetworkMap = memo(function DistrictNetworkMap({
  nodes,
  edges,
  fleet,
  orders,
  selectedOrderId,
  canSimulateHazard,
  onSimulateEdgeHazard,
  onDenySimulate,
}: DistrictNetworkMapProps) {
  const [viewMode, setViewMode] = useState<'map' | 'table'>('map');
  const [selectedEdgeId, setSelectedEdgeId] = useState<string>('E-14');
  const [sliderDraft, setSliderDraft] = useState<number | null>(null);

  // Interactive A* Shortest-Safe-Route Inspector (off by default to keep initial paint identical)
  const [routePlannerOpen, setRoutePlannerOpen] = useState<boolean>(false);
  const [routeOriginId, setRouteOriginId] = useState<string>('WH-A');
  const [routeDestId, setRouteDestId] = useState<string>('CAMP-2');
  const [routeVehicleClass, setRouteVehicleClass] = useState<VehicleClass>(
    VehicleClass.HIGH_CLEARANCE_4X4
  );

  const [radarEnabled, setRadarEnabled] = useState<boolean>(false);
  const [radarFeed, setRadarFeed] = useState<WeatherRadarFeed | null>(null);
  const [radarLoading, setRadarLoading] = useState<boolean>(false);
  const [radarError, setRadarError] = useState<string | null>(null);
  const [radarFrameIndex, setRadarFrameIndex] = useState<number>(3);
  const [radarOpacityPct, setRadarOpacityPct] = useState<number>(55);
  const [radarPlaying, setRadarPlaying] = useState<boolean>(false);

  const nodeMap = useMemo(() => {
    const map = new Map<string, RoadNode>();
    for (const n of nodes) map.set(n.id, n);
    return map;
  }, [nodes]);

  const warehouseNodes = useMemo(() => nodes.filter((n) => n.type === 'WAREHOUSE'), [nodes]);
  const campNodes = useMemo(() => nodes.filter((n) => n.type === 'CAMP'), [nodes]);
  const impassableCount = useMemo(() => edges.filter((e) => e.impassable).length, [edges]);

  const selectedEdge = useMemo(
    () => edges.find((e) => e.id === selectedEdgeId) ?? edges[0] ?? null,
    [edges, selectedEdgeId]
  );

  useEffect(() => {
    setSliderDraft(null);
  }, [selectedEdgeId, selectedEdge?.hazardScore]);

  const plannedRoute = useMemo(() => {
    if (!routePlannerOpen || nodes.length === 0 || edges.length === 0) return null;
    return computePlannedRoute(nodes, edges, nodeMap, routeOriginId, routeDestId, routeVehicleClass);
  }, [routePlannerOpen, nodes, edges, nodeMap, routeOriginId, routeDestId, routeVehicleClass]);

  const fetchRadarFeed = useCallback(async () => {
    setRadarLoading(true);
    setRadarError(null);
    try {
      const feed = await apiClient.getWeatherRadar();
      setRadarFeed(feed);
      setRadarFrameIndex((prev) =>
        feed.frames.length > 0 ? Math.min(prev, feed.frames.length - 1) : 0
      );
    } catch (err: unknown) {
      setRadarError(err instanceof Error ? err.message : 'Unable to fetch weather radar feed');
    } finally {
      setRadarLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!radarEnabled) {
      setRadarPlaying(false);
      return;
    }
    void fetchRadarFeed();
  }, [radarEnabled, impassableCount, fetchRadarFeed]);

  useEffect(() => {
    if (!radarEnabled || !radarPlaying || !radarFeed || radarFeed.frames.length <= 1) return;
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) {
      setRadarPlaying(false);
      return;
    }
    const timer = window.setInterval(() => {
      setRadarFrameIndex((prev) => (prev + 1) % radarFeed.frames.length);
    }, 1150);
    return () => window.clearInterval(timer);
  }, [radarEnabled, radarPlaying, radarFeed]);

  const activeRadarFrame = useMemo(() => {
    if (!radarFeed || radarFeed.frames.length === 0) return null;
    return radarFeed.frames[radarFrameIndex] ?? radarFeed.frames[0] ?? null;
  }, [radarFeed, radarFrameIndex]);

  const { activePolylines, detourPolylines, airCorridors, edgeToVehicle, vehicleRouteMap } =
    useMemo(() => {
      const activePts: string[] = [];
      const detourPts: string[] = [];
      const airPts: string[] = [];
      const edgeVeh = new Map<string, string>();
      const vehRoutes = new Map<string, string[]>();

      const selected = orders.find((o) => o.id === selectedOrderId);
      const targetOrders = selected
        ? [selected]
        : orders.filter(
            (o) =>
              o.state === OrderState.DISPATCHED ||
              o.state === OrderState.REROUTING ||
              o.state === OrderState.ESCALATED
          );

      for (const ord of targetOrders) {
        for (const sub of ord.subDispatches) {
          vehRoutes.set(sub.vehicleId, sub.routeNodeIds);
          const pts = sub.routeNodeIds
            .map((nid) => nodeMap.get(nid))
            .filter((n): n is RoadNode => Boolean(n))
            .map((n) => `${n.coord.x},${n.coord.y}`)
            .join(' ');
          if (pts) activePts.push(pts);
          for (const eid of sub.routeEdgeIds) edgeVeh.set(eid, sub.vehicleCallsign);
        }
        if (ord.rerouteProposal && ord.state === OrderState.REROUTING) {
          const pts = ord.rerouteProposal.proposedRouteNodeIds
            .map((nid) => nodeMap.get(nid))
            .filter((n): n is RoadNode => Boolean(n))
            .map((n) => `${n.coord.x},${n.coord.y}`)
            .join(' ');
          if (pts) detourPts.push(pts);
        }
        if (ord.state === OrderState.ESCALATED) {
          const campNode = nodeMap.get(ord.campId);
          const hubNode = nodeMap.get('WH-B') ?? nodeMap.get('WH-A');
          if (campNode && hubNode) {
            airPts.push(`${hubNode.coord.x},${hubNode.coord.y} ${campNode.coord.x},${campNode.coord.y}`);
          }
        }
      }

      return {
        activePolylines: activePts,
        detourPolylines: detourPts,
        airCorridors: airPts,
        edgeToVehicle: edgeVeh,
        vehicleRouteMap: vehRoutes,
      };
    }, [orders, selectedOrderId, nodeMap]);

  const escalatedCampIds = useMemo(
    () => new Set(orders.filter((o) => o.state === OrderState.ESCALATED).map((o) => o.campId)),
    [orders]
  );

  const deliveredCampIds = useMemo(
    () => new Set(orders.filter((o) => o.state === OrderState.DELIVERED).map((o) => o.campId)),
    [orders]
  );

  const effectiveSliderVal = sliderDraft ?? selectedEdge?.hazardScore ?? 0;

  const handleCommitHazard = useCallback(() => {
    if (selectedEdge && sliderDraft !== null && canSimulateHazard) {
      void onSimulateEdgeHazard(selectedEdge.id, sliderDraft);
    }
  }, [selectedEdge, sliderDraft, canSimulateHazard, onSimulateEdgeHazard]);

  return (
    <section className="tile" aria-labelledby="map-h">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="map-h" className="h2-label !mb-0">
          Road network · live hazard field H(e)
        </h2>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setRoutePlannerOpen((prev) => !prev)}
            aria-pressed={routePlannerOpen}
            aria-expanded={routePlannerOpen}
            className={`btn whitespace-nowrap ${
              routePlannerOpen ? '!border-[#C6FF4A] !bg-[#C6FF4A] !text-[#071506]' : ''
            }`}
          >
            Short routes
          </button>
          <button
            type="button"
            onClick={() => setRadarEnabled((prev) => !prev)}
            aria-pressed={radarEnabled}
            aria-expanded={radarEnabled}
            className={`btn whitespace-nowrap ${
              radarEnabled ? '!border-[#4CC9F0] !bg-[#4CC9F0] !text-[#04141C]' : ''
            }`}
          >
            Weather radar
          </button>
          <button
            type="button"
            onClick={() => setViewMode('map')}
            aria-pressed={viewMode === 'map'}
            className={`btn whitespace-nowrap ${
              viewMode === 'map' ? '!border-[#4CC9F0] !bg-[#4CC9F0] !text-[#04141C]' : ''
            }`}
          >
            Interactive map
          </button>
          <button
            type="button"
            onClick={() => setViewMode('table')}
            aria-pressed={viewMode === 'table'}
            className={`btn whitespace-nowrap ${
              viewMode === 'table' ? '!border-[#4CC9F0] !bg-[#4CC9F0] !text-[#04141C]' : ''
            }`}
          >
            Data table twin
          </button>
        </div>
      </div>

      {/* Color + Stroke Pattern Parity Legend */}
      <div
        aria-label="Map legend"
        className="mb-3 flex flex-wrap gap-x-4 gap-y-2 font-mono text-xs text-[#C9D6E3]"
      >
        <span className="inline-flex items-center gap-1.5">
          <svg width="34" height="8" aria-hidden="true">
            <line x1="0" y1="4" x2="34" y2="4" stroke="#4CC9F0" strokeWidth="3.5" />
          </svg>
          Safe · H&lt;40 · solid
        </span>
        <span className="inline-flex items-center gap-1.5">
          <svg width="34" height="8" aria-hidden="true">
            <line x1="0" y1="4" x2="34" y2="4" stroke="#FFB703" strokeWidth="3.5" strokeDasharray="10 4" />
          </svg>
          Caution · H 40–84 · dashed
        </span>
        <span className="inline-flex items-center gap-1.5">
          <svg width="34" height="8" aria-hidden="true">
            <line
              x1="0"
              y1="4"
              x2="34"
              y2="4"
              stroke="#FF5C7A"
              strokeWidth="4"
              strokeDasharray="1 7"
              strokeLinecap="round"
            />
          </svg>
          Impassable · H≥85 · dotted + ✕
        </span>
        <span className="inline-flex items-center gap-1.5">
          <svg width="34" height="8" aria-hidden="true">
            <line x1="0" y1="4" x2="34" y2="4" stroke="#C6FF4A" strokeWidth="4" />
          </svg>
          Active route
        </span>
        <span className="inline-flex items-center gap-1.5">
          <svg width="34" height="8" aria-hidden="true">
            <line x1="0" y1="4" x2="34" y2="4" stroke="#D9B8FF" strokeWidth="4" strokeDasharray="3 4" />
          </svg>
          Detour / air corridor
        </span>
      </div>

      {routePlannerOpen && plannedRoute && (
        <RoutePlannerBar
          warehouseNodes={warehouseNodes}
          campNodes={campNodes}
          routeOriginId={routeOriginId}
          routeDestId={routeDestId}
          routeVehicleClass={routeVehicleClass}
          plannedRoute={plannedRoute}
          onChangeOrigin={setRouteOriginId}
          onChangeDest={setRouteDestId}
          onChangeVehicleClass={setRouteVehicleClass}
        />
      )}

      {radarEnabled && viewMode === 'map' && (
        <WeatherRadarControlBar
          feed={radarFeed}
          loading={radarLoading}
          error={radarError}
          frameIndex={radarFrameIndex}
          opacityPct={radarOpacityPct}
          isPlaying={radarPlaying}
          onChangeFrameIndex={(idx) => {
            setRadarPlaying(false);
            setRadarFrameIndex(idx);
          }}
          onChangeOpacityPct={setRadarOpacityPct}
          onTogglePlay={() => setRadarPlaying((prev) => !prev)}
          onRefresh={() => void fetchRadarFeed()}
        />
      )}

      {viewMode === 'map' ? (
        <DistrictSvgCanvas
          nodes={nodes}
          edges={edges}
          fleet={fleet}
          nodeMap={nodeMap}
          selectedEdge={selectedEdge}
          radarEnabled={radarEnabled}
          activeRadarFrame={activeRadarFrame}
          radarOpacityPct={radarOpacityPct}
          activePolylines={activePolylines}
          routePlannerOpen={routePlannerOpen}
          plannedRoute={plannedRoute}
          detourPolylines={detourPolylines}
          airCorridors={airCorridors}
          escalatedCampIds={escalatedCampIds}
          deliveredCampIds={deliveredCampIds}
          vehicleRouteMap={vehicleRouteMap}
          onSelectEdge={setSelectedEdgeId}
          onSelectOriginHub={(id) => {
            setRouteOriginId(id);
            setRoutePlannerOpen(true);
          }}
          onSelectDestCamp={(id) => {
            setRouteDestId(id);
            setRoutePlannerOpen(true);
          }}
        />
      ) : (
        <RoadNetworkTableTwin
          edges={edges}
          edgeToVehicle={edgeToVehicle}
          onInspectEdge={setSelectedEdgeId}
        />
      )}

      {selectedEdge && (
        <EdgeHazardInspector
          selectedEdge={selectedEdge}
          effectiveSliderVal={effectiveSliderVal}
          canSimulateHazard={canSimulateHazard}
          onChangeDraft={setSliderDraft}
          onCommitHazard={handleCommitHazard}
          onDenySimulate={onDenySimulate}
        />
      )}
    </section>
  );
});
