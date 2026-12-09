import { memo } from 'react';
import { VehicleClass, type RoadNode } from '../../../shared/types/domain.ts';
import type { PlannedRouteResult } from './map-utils.ts';

interface RoutePlannerBarProps {
  warehouseNodes: RoadNode[];
  campNodes: RoadNode[];
  routeOriginId: string;
  routeDestId: string;
  routeVehicleClass: VehicleClass;
  plannedRoute: PlannedRouteResult;
  onChangeOrigin: (id: string) => void;
  onChangeDest: (id: string) => void;
  onChangeVehicleClass: (cls: VehicleClass) => void;
}

export const RoutePlannerBar = memo(function RoutePlannerBar({
  warehouseNodes,
  campNodes,
  routeOriginId,
  routeDestId,
  routeVehicleClass,
  plannedRoute,
  onChangeOrigin,
  onChangeDest,
  onChangeVehicleClass,
}: RoutePlannerBarProps) {
  return (
    <div
      aria-label="Shortest safe route planner"
      className="mb-3 rounded-[14px] border border-[#26364A] bg-[#0A1420] p-3.5"
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-[1_1_170px]">
          <label className="lbl" htmlFor="rp-origin">
            Origin hub
          </label>
          <select
            id="rp-origin"
            className="fld !min-h-[40px] !text-xs"
            value={routeOriginId}
            onChange={(e) => onChangeOrigin(e.target.value)}
          >
            {warehouseNodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.id} · {n.name.split(' ')[0]}
              </option>
            ))}
          </select>
        </div>

        <div className="flex-[1_1_190px]">
          <label className="lbl" htmlFor="rp-dest">
            Destination camp
          </label>
          <select
            id="rp-dest"
            className="fld !min-h-[40px] !text-xs"
            value={routeDestId}
            onChange={(e) => onChangeDest(e.target.value)}
          >
            {campNodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.id} · {n.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex-[1_1_180px]">
          <label className="lbl" htmlFor="rp-veh">
            Vehicle clearance
          </label>
          <select
            id="rp-veh"
            className="fld !min-h-[40px] !text-xs"
            value={routeVehicleClass}
            onChange={(e) => onChangeVehicleClass(e.target.value as VehicleClass)}
          >
            <option value={VehicleClass.HIGH_CLEARANCE_4X4}>4x4 Truck (H_max 80)</option>
            <option value={VehicleClass.REFRIGERATED_VAN}>Reefer Van (H_max 55)</option>
            <option value={VehicleClass.STANDARD_VAN}>Standard Van (H_max 50)</option>
          </select>
        </div>
      </div>

      <div className="mt-2.5 border-t border-[#1B2A3C] pt-2.5 font-mono text-xs">
        {plannedRoute.safePath.found ? (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[#EAF1F8]">
              <span className="font-semibold text-[#C6FF4A]">
                OPTIMAL A* SHORTEST SAFE ROUTE:
              </span>
              <span>{plannedRoute.safePath.nodeIds.join(' › ')}</span>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[#C9D6E3]">
              <span>
                Distance:{' '}
                <strong className="text-[#EAF1F8]">{plannedRoute.safePath.totalDistanceKm} km</strong>
              </span>
              <span>
                ETA:{' '}
                <strong className="text-[#4CC9F0]">{plannedRoute.safePath.estimatedEtaMin} min</strong>
              </span>
              <span>
                Peak H(e):{' '}
                <strong className="text-[#FFB703]">{plannedRoute.safePath.maxEdgeHazard}/100</strong>
              </span>
              {plannedRoute.detourDeltaKm > 0 ? (
                <span className="text-[#FFD166]">
                  +{plannedRoute.detourDeltaKm} km detour bypassing affected{' '}
                  {plannedRoute.bypassedAffected.length > 0
                    ? `[${plannedRoute.bypassedAffected.join(', ')}]`
                    : 'high-hazard segments'}
                </span>
              ) : (
                <span className="text-[#C6FF4A]">Matches shortest nominal corridor (0 km detour)</span>
              )}
            </div>
          </div>
        ) : (
          <div className="text-[#FFB3C0]">
            ✕ NO SAFE TERRESTRIAL ROUTE from {routeOriginId} to {routeDestId} for{' '}
            {routeVehicleClass.replace(/_/g, ' ')} — escalate to NDRF boat/air-drop staging.
          </div>
        )}
      </div>
    </div>
  );
});
