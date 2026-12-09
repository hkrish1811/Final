import { memo, useEffect, useMemo, useState } from 'react';
import type { RoadNode, Vehicle } from '../../../shared/types/domain.ts';

interface LiveConvoyLayerProps {
  fleet: Vehicle[];
  nodeMap: Map<string, RoadNode>;
  vehicleRouteMap: Map<string, string[]>;
}

function interpolateAlongPath(
  routeNodeIds: string[],
  nodeMap: Map<string, RoadNode>,
  fraction: number
): { x: number; y: number } | null {
  const pts = routeNodeIds
    .map((id) => nodeMap.get(id))
    .filter((n): n is RoadNode => Boolean(n));
  if (pts.length === 0) return null;
  if (pts.length === 1) return { x: pts[0]!.coord.x, y: pts[0]!.coord.y };

  let totalLen = 0;
  const segLens: number[] = [];
  for (let i = 1; i < pts.length; i += 1) {
    const d = Math.hypot(
      pts[i]!.coord.x - pts[i - 1]!.coord.x,
      pts[i]!.coord.y - pts[i - 1]!.coord.y
    );
    segLens.push(d);
    totalLen += d;
  }
  if (totalLen <= 0.001) return { x: pts[0]!.coord.x, y: pts[0]!.coord.y };

  let target = Math.max(0, Math.min(1, fraction)) * totalLen;
  for (let i = 0; i < segLens.length; i += 1) {
    const seg = segLens[i]!;
    if (target <= seg || i === segLens.length - 1) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const k = seg > 0 ? Math.min(1, Math.max(0, target / seg)) : 0;
      return {
        x: Math.round((a.coord.x + (b.coord.x - a.coord.x) * k) * 10) / 10,
        y: Math.round((a.coord.y + (b.coord.y - a.coord.y) * k) * 10) / 10,
      };
    }
    target -= seg;
  }
  const last = pts[pts.length - 1]!;
  return { x: last.coord.x, y: last.coord.y };
}

/**
 * Isolated leaf SVG layer for live convoy location animation.
 * Keeps the 500ms motion timer scoped strictly to vehicle markers so the full
 * DistrictNetworkMap SVG and controls do not re-render twice per second.
 */
export const LiveConvoyLayer = memo(function LiveConvoyLayer({
  fleet,
  nodeMap,
  vehicleRouteMap,
}: LiveConvoyLayerProps) {
  const [motionTick, setMotionTick] = useState<number>(0);

  const hasEnRoute = useMemo(() => fleet.some((v) => v.status === 'EN_ROUTE'), [fleet]);

  useEffect(() => {
    if (!hasEnRoute) return;
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) return;

    const timer = window.setInterval(() => {
      setMotionTick((prev) => (prev + 1) % 240);
    }, 500);
    return () => window.clearInterval(timer);
  }, [hasEnRoute]);

  const activeVehicles = useMemo(
    () =>
      fleet
        .filter((v) => v.status !== 'IDLE')
        .map((v) => {
          const assignedNodes = vehicleRouteMap.get(v.id);
          if (assignedNodes && assignedNodes.length >= 2 && v.status === 'EN_ROUTE') {
            const baseFrac = Math.max(0.12, Math.min(0.88, v.progressPct / 100));
            const liveFrac = baseFrac + ((motionTick * 0.004) % Math.max(0.08, 0.96 - baseFrac));
            const pos = interpolateAlongPath(assignedNodes, nodeMap, liveFrac);
            if (pos) {
              return { id: v.callsign, x: pos.x, y: pos.y, color: '#C6FF4A' };
            }
          }
          const node = nodeMap.get(v.currentNodeId);
          return node
            ? {
                id: v.callsign,
                x: node.coord.x,
                y: node.coord.y,
                color: v.status === 'REROUTING' ? '#FFB703' : '#C6FF4A',
              }
            : null;
        })
        .filter((x): x is { id: string; x: number; y: number; color: string } => x !== null),
    [fleet, nodeMap, vehicleRouteMap, motionTick]
  );

  return (
    <g aria-label="Active relief vehicles">
      {activeVehicles.map((v) => (
        <g key={v.id}>
          <circle className="pulse-ring" cx={v.x} cy={v.y} r="12" fill={v.color} />
          <circle cx={v.x} cy={v.y} r="8" fill={v.color} stroke="#FFFFFF" strokeWidth="2" />
          <text
            x={v.x}
            y={v.y - 17}
            fontSize="10"
            fontWeight="600"
            fill="#FFFFFF"
            textAnchor="middle"
            className="font-mono svg-halo"
          >
            {v.id}
          </text>
        </g>
      ))}
    </g>
  );
});
