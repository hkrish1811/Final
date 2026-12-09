import { memo } from 'react';
import type {
  RoadEdge,
  RoadNode,
  Vehicle,
  WeatherRadarFrame,
} from '../../../shared/types/domain.ts';
import { LiveConvoyLayer } from './LiveConvoyLayer.tsx';
import { getEdgeVisual, type PlannedRouteResult } from './map-utils.ts';
import { WeatherRadarSvgLayer } from './WeatherRadarOverlay.tsx';

interface DistrictSvgCanvasProps {
  nodes: RoadNode[];
  edges: RoadEdge[];
  fleet: Vehicle[];
  nodeMap: Map<string, RoadNode>;
  selectedEdge: RoadEdge | null;
  radarEnabled: boolean;
  activeRadarFrame: WeatherRadarFrame | null;
  radarOpacityPct: number;
  activePolylines: string[];
  routePlannerOpen: boolean;
  plannedRoute: PlannedRouteResult | null;
  detourPolylines: string[];
  airCorridors: string[];
  escalatedCampIds: Set<string>;
  deliveredCampIds: Set<string>;
  vehicleRouteMap: Map<string, string[]>;
  onSelectEdge: (edgeId: string) => void;
  onSelectOriginHub: (nodeId: string) => void;
  onSelectDestCamp: (nodeId: string) => void;
}

/**
 * Pure schematic SVG canvas rendering hazard corridors, precipitation radar,
 * active/planned/detour polylines, keyboard-accessible hubs/camps, and isolated live convoys.
 */
export const DistrictSvgCanvas = memo(function DistrictSvgCanvas({
  nodes,
  edges,
  fleet,
  nodeMap,
  selectedEdge,
  radarEnabled,
  activeRadarFrame,
  radarOpacityPct,
  activePolylines,
  routePlannerOpen,
  plannedRoute,
  detourPolylines,
  airCorridors,
  escalatedCampIds,
  deliveredCampIds,
  vehicleRouteMap,
  onSelectEdge,
  onSelectOriginHub,
  onSelectDestCamp,
}: DistrictSvgCanvasProps) {
  return (
    <div className="overflow-x-auto rounded-[14px] border border-[#26364A] bg-[#0A1420]">
      <svg
        viewBox="0 0 900 500"
        role="img"
        aria-label="Schematic road network with regional hubs, relief camps, junctions, live hazard on each road, optimal A* shortest safe routes, weather radar, and moving vehicles. The Data table twin lists the same information."
        className="block h-auto w-full min-w-[600px]"
      >
        <defs>
          <pattern id="aegis-rain-pattern" width="30" height="60" patternUnits="userSpaceOnUse">
            <path d="M10 0 4 24" stroke="#5BC8FF" strokeOpacity="0.28" strokeWidth="1.2" />
          </pattern>
          <marker
            id="aegis-arrow-lime"
            viewBox="0 0 10 10"
            refX="6"
            refY="5"
            markerUnits="userSpaceOnUse"
            markerWidth="10"
            markerHeight="10"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#C6FF4A" />
          </marker>
          <marker
            id="aegis-arrow-gold"
            viewBox="0 0 10 10"
            refX="6"
            refY="5"
            markerUnits="userSpaceOnUse"
            markerWidth="11"
            markerHeight="11"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#FFD166" />
          </marker>
        </defs>

        {/* Lowland Flood Plain Zone */}
        <polygon
          points="210,275 430,295 570,455 320,470 185,420"
          fill="#1C5C8A"
          fillOpacity="0.26"
          stroke="#4CC9F0"
          strokeOpacity="0.45"
          strokeDasharray="4 5"
        />
        <text
          x="365"
          y="385"
          fontSize="10"
          fontWeight="600"
          fill="#7FD3F3"
          textAnchor="middle"
          letterSpacing="1.6"
          className="font-mono"
        >
          LOWLAND FLOOD PLAIN
        </text>

        {/* Landslide Zone */}
        <polygon
          points="645,180 885,170 885,375 680,395"
          fill="#7A4A12"
          fillOpacity="0.22"
          stroke="#FFB703"
          strokeOpacity="0.45"
          strokeDasharray="2 5"
        />
        <text
          x="778"
          y="206"
          fontSize="10"
          fontWeight="600"
          fill="#FFC85C"
          textAnchor="middle"
          letterSpacing="1.6"
          className="font-mono"
        >
          LANDSLIDE ZONE
        </text>

        {/* Animated Monsoon Rain */}
        <rect
          className="rain-layer"
          x="-100"
          y="-100"
          width="1100"
          height="700"
          fill="url(#aegis-rain-pattern)"
        />

        {/* Optional Doppler Weather Radar Overlay */}
        {radarEnabled && activeRadarFrame && (
          <WeatherRadarSvgLayer frame={activeRadarFrame} opacityPct={radarOpacityPct} />
        )}

        {/* Road Edges */}
        {edges.map((edge) => {
          const fromNode = nodeMap.get(edge.from);
          const toNode = nodeMap.get(edge.to);
          if (!fromNode || !toNode) return null;
          const vis = getEdgeVisual(edge);
          const isSelected = edge.id === selectedEdge?.id;
          return (
            <g key={edge.id}>
              <line
                x1={fromNode.coord.x}
                y1={fromNode.coord.y}
                x2={toNode.coord.x}
                y2={toNode.coord.y}
                stroke={vis.color}
                strokeWidth={isSelected ? 7 : 3.5}
                strokeDasharray={vis.dash}
                strokeLinecap="round"
              />
              <line
                x1={fromNode.coord.x}
                y1={fromNode.coord.y}
                x2={toNode.coord.x}
                y2={toNode.coord.y}
                stroke="rgba(0,0,0,0.001)"
                strokeWidth={18}
                className="cursor-pointer"
                onClick={() => onSelectEdge(edge.id)}
              />
            </g>
          );
        })}

        {/* Impassable X Markers */}
        {edges
          .filter((e) => getEdgeVisual(e).isImpassable)
          .map((edge) => {
            const a = nodeMap.get(edge.from);
            const b = nodeMap.get(edge.to);
            if (!a || !b) return null;
            const mx = (a.coord.x + b.coord.x) / 2;
            const my = (a.coord.y + b.coord.y) / 2;
            return (
              <g key={`x-${edge.id}`} transform={`translate(${mx} ${my})`}>
                <circle r="10" fill="#2A0A12" stroke="#FF5C7A" strokeWidth="2" />
                <path
                  d="M-4 -4 4 4M4 -4 -4 4"
                  stroke="#FF5C7A"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                />
              </g>
            );
          })}

        {/* Active Convoy Polylines */}
        {activePolylines.map((pts, idx) => (
          <polyline
            key={`act-${idx}`}
            points={pts}
            fill="none"
            stroke="#C6FF4A"
            strokeWidth="5.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            markerMid="url(#aegis-arrow-lime)"
            opacity="0.95"
          />
        ))}

        {/* Planned Optimal A* Shortest-Safe-Route Highlight + Per-Segment Distance Badges */}
        {routePlannerOpen && plannedRoute?.safePts && (
          <g>
            <polyline
              points={plannedRoute.safePts}
              fill="none"
              stroke="#FFD166"
              strokeWidth="6.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              markerMid="url(#aegis-arrow-gold)"
              opacity="0.96"
            />
            {plannedRoute.segments.map((seg) => (
              <text
                key={`seg-km-${seg.id}`}
                x={seg.mx}
                y={seg.my - 8}
                fontSize="9.5"
                fontWeight="700"
                fill="#FFD166"
                textAnchor="middle"
                className="font-mono svg-halo"
              >
                {seg.km}km
              </text>
            ))}
          </g>
        )}

        {/* Proposed Detour Polylines */}
        {detourPolylines.map((pts, idx) => (
          <polyline
            key={`det-${idx}`}
            points={pts}
            fill="none"
            stroke="#D9B8FF"
            strokeWidth="5"
            strokeDasharray="3 7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}

        {/* Air-Drop / Escalation Corridors */}
        {airCorridors.map((pts, idx) => (
          <polyline
            key={`air-${idx}`}
            points={pts}
            fill="none"
            stroke="#D9B8FF"
            strokeWidth="4"
            strokeDasharray="2 9"
            strokeLinecap="round"
          />
        ))}

        {/* Nodes */}
        {nodes.map((node) => {
          if (node.type === 'JUNCTION') {
            return (
              <circle
                key={node.id}
                cx={node.coord.x}
                cy={node.coord.y}
                r="4.8"
                fill="#0A1420"
                stroke="#9FB0C3"
                strokeWidth="2"
              />
            );
          }
          if (node.type === 'WAREHOUSE') {
            const isCold = node.id === 'WH-B' || node.id === 'WH-C';
            return (
              <g
                key={node.id}
                role="button"
                tabIndex={0}
                aria-label={`Select origin hub ${node.id} ${node.name}${isCold ? ' (cold chain)' : ''} for shortest safe route`}
                className="cursor-pointer focus:outline-none focus-visible:outline-2 focus-visible:outline-[#4CC9F0] focus-visible:outline-offset-2"
                onClick={() => onSelectOriginHub(node.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectOriginHub(node.id);
                  }
                }}
              >
                <title>Click or press Enter to compute shortest safe route from {node.name}</title>
                <rect
                  x={node.coord.x - 12}
                  y={node.coord.y - 12}
                  width="24"
                  height="24"
                  rx="6"
                  fill={isCold ? '#4CC9F0' : '#FFB703'}
                  stroke="#EAF1F8"
                  strokeWidth="2"
                />
                <text
                  x={node.coord.x}
                  y={node.coord.y + 27}
                  fontSize="10.5"
                  fontWeight="600"
                  fill="#EAF1F8"
                  textAnchor="middle"
                  className="font-mono svg-halo"
                >
                  {node.id}
                  {isCold ? ' · COLD' : ''}
                </text>
              </g>
            );
          }
          if (node.type === 'CAMP') {
            const isIso = escalatedCampIds.has(node.id);
            const isDel = deliveredCampIds.has(node.id);
            const fill = isIso ? '#FF5C7A' : isDel ? '#C6FF4A' : '#B794FF';
            return (
              <g
                key={node.id}
                role="button"
                tabIndex={0}
                aria-label={`Select destination camp ${node.id} ${node.name}${isIso ? ' (isolated)' : isDel ? ' (delivered)' : ''} for shortest safe route`}
                className="cursor-pointer focus:outline-none focus-visible:outline-2 focus-visible:outline-[#4CC9F0] focus-visible:outline-offset-2"
                onClick={() => onSelectDestCamp(node.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectDestCamp(node.id);
                  }
                }}
              >
                <title>Click or press Enter to compute shortest safe route to {node.name}</title>
                <polygon
                  points={`${node.coord.x},${node.coord.y - 15} ${node.coord.x + 15},${node.coord.y} ${node.coord.x},${node.coord.y + 15} ${node.coord.x - 15},${node.coord.y}`}
                  fill={fill}
                  stroke="#EAF1F8"
                  strokeWidth="2.4"
                />
                <text
                  x={node.coord.x}
                  y={node.coord.y + 28}
                  fontSize="10.5"
                  fontWeight="600"
                  fill="#EAF1F8"
                  textAnchor="middle"
                  className="font-mono svg-halo"
                >
                  {node.id}
                  {isIso ? ' ✕ ISOLATED' : ''}
                </text>
              </g>
            );
          }
          return (
            <g key={node.id}>
              <polygon
                points={`${node.coord.x},${node.coord.y - 9} ${node.coord.x + 9},${node.coord.y} ${node.coord.x},${node.coord.y + 9} ${node.coord.x - 9},${node.coord.y}`}
                fill="#D9B8FF"
                stroke="#0A1420"
                strokeWidth="1.5"
              />
              <text
                x={node.coord.x}
                y={node.coord.y + 20}
                fontSize="9.5"
                fontWeight="600"
                fill="#D9B8FF"
                textAnchor="middle"
                className="font-mono svg-halo-sm"
              >
                {node.id}
              </text>
            </g>
          );
        })}

        {/* Selected Edge & E-14 Callouts */}
        {[selectedEdge?.id, 'E-14']
          .filter((id, i, arr): id is string => Boolean(id) && arr.indexOf(id) === i)
          .map((eid) => {
            const edge = edges.find((e) => e.id === eid);
            if (!edge) return null;
            const a = nodeMap.get(edge.from);
            const b = nodeMap.get(edge.to);
            if (!a || !b) return null;
            const mx = (a.coord.x + b.coord.x) / 2;
            const my = (a.coord.y + b.coord.y) / 2;
            return (
              <text
                key={`lbl-${eid}`}
                x={mx}
                y={my - 14}
                fontSize="11"
                fontWeight="600"
                fill="#FFD166"
                textAnchor="middle"
                className="font-mono svg-halo"
              >
                {eid}
              </text>
            );
          })}

        {/* Isolated Leaf Convoy Layer (500ms animation scoped away from parent map) */}
        <LiveConvoyLayer fleet={fleet} nodeMap={nodeMap} vehicleRouteMap={vehicleRouteMap} />
      </svg>
    </div>
  );
});
