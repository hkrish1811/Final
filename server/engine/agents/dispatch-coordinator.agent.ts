import {
  DisasterProfile,
  VehicleClass,
  type SupplierWarehouse,
  type Vehicle,
} from '../../../shared/types/domain.ts';
import { EscalationCode } from '../../../shared/types/agents.ts';
import type { AStarPathResult } from '../graph/astar.ts';
import type { RoadGraph } from '../graph/road-graph.ts';
import type { WarehouseAllocationBucket } from './inventory-allocation.agent.ts';
import type { RouteSafetyAgent } from './route-safety.agent.ts';

export const FUEL_RESERVE_MULTIPLIER = 1.25;

export interface VehicleMatchSuccess {
  ok: true;
  vehicle: Vehicle;
  path: AStarPathResult;
  payloadKg: number;
  requiredFuelRangeKm: number;
  cacheHit: boolean;
  rejectedVehicles: string[];
}

export interface VehicleMatchFailure {
  ok: false;
  code: EscalationCode;
  reason: string;
  rejectedVehicles: string[];
}

export function calculateBucketPayloadKg(
  bucket: WarehouseAllocationBucket,
  warehouse: SupplierWarehouse
): number {
  let total = 0;
  for (const item of bucket.items) {
    const meta = warehouse.inventory[item.sku];
    total += meta.unitWeightKg * item.quantity;
  }
  return Math.round(total * 10) / 10;
}

export function matchVehicleAndRoute(params: {
  bucket: WarehouseAllocationBucket;
  warehouse: SupplierWarehouse;
  destNodeId: string;
  disasterProfile: DisasterProfile;
  fleet: Vehicle[];
  alreadyAssignedVehicleIds: ReadonlySet<string>;
  graph: RoadGraph;
  routeSafetyAgent: RouteSafetyAgent;
}): VehicleMatchSuccess | VehicleMatchFailure {
  const {
    bucket,
    warehouse,
    destNodeId,
    disasterProfile,
    fleet,
    alreadyAssignedVehicleIds,
    graph,
    routeSafetyAgent,
  } = params;

  const payloadKg = calculateBucketPayloadKg(bucket, warehouse);
  const rejectedVehicles: string[] = [];

  const candidates = fleet.filter(
    (v) => v.status === 'IDLE' && !alreadyAssignedVehicleIds.has(v.id)
  );

  if (candidates.length === 0) {
    return {
      ok: false,
      code: EscalationCode.NO_ELIGIBLE_VEHICLE,
      reason: 'No idle fleet units available for dispatch',
      rejectedVehicles: ['All district fleet units currently assigned or in maintenance'],
    };
  }

  let sawColdChainMiss = false;
  let sawFuelMiss = false;
  let sawRouteBlocked = false;

  // Preserve refrigerated vans strictly for cold-chain orders unless no other fleet unit is eligible
  const rankedCandidates = [...candidates].sort((a, b) => {
    if (bucket.coldChainRequired) {
      const coldDiff = Number(b.coldChainEquipped) - Number(a.coldChainEquipped);
      if (coldDiff !== 0) return coldDiff;
    } else {
      const preserveReefer = Number(a.coldChainEquipped) - Number(b.coldChainEquipped);
      if (preserveReefer !== 0) return preserveReefer;
    }

    const aAtHub = a.currentNodeId === bucket.nodeId ? 1 : 0;
    const bAtHub = b.currentNodeId === bucket.nodeId ? 1 : 0;
    if (aAtHub !== bAtHub) return bAtHub - aAtHub;

    const classOrder = (vc: VehicleClass): number => {
      if (disasterProfile === DisasterProfile.MONSOON_FLOOD) {
        return vc === VehicleClass.HIGH_CLEARANCE_4X4 ? 0 : vc === VehicleClass.STANDARD_VAN ? 1 : 2;
      }
      return vc === VehicleClass.HIGH_CLEARANCE_4X4 ? 0 : 1;
    };
    return classOrder(a.vehicleClass) - classOrder(b.vehicleClass);
  });

  for (const vehicle of rankedCandidates) {
    if (bucket.coldChainRequired && !vehicle.coldChainEquipped) {
      sawColdChainMiss = true;
      rejectedVehicles.push(`${vehicle.callsign} (${vehicle.vehicleClass}): no active cold-chain unit`);
      continue;
    }

    if (vehicle.maxPayloadKg < payloadKg) {
      rejectedVehicles.push(
        `${vehicle.callsign}: payload ${payloadKg}kg exceeds ${vehicle.maxPayloadKg}kg capacity`
      );
      continue;
    }

    const routeResult = routeSafetyAgent.findSafeRoute({
      graph,
      originId: bucket.nodeId,
      destId: destNodeId,
      vehicleClass: vehicle.vehicleClass,
      disasterProfile,
    });

    if (!routeResult.ok) {
      sawRouteBlocked = true;
      rejectedVehicles.push(
        `${vehicle.callsign} (${vehicle.vehicleClass}, H_max=${vehicle.maxHazardThreshold}): corridor blocked on edges [${routeResult.blockedEdgeIds.slice(0, 4).join(', ')}]`
      );
      continue;
    }

    const roundTripKm = routeResult.path.totalDistanceKm * 2;
    const requiredFuelRangeKm = Math.round(roundTripKm * FUEL_RESERVE_MULTIPLIER * 10) / 10;

    if (vehicle.fuelRangeKm < requiredFuelRangeKm) {
      sawFuelMiss = true;
      rejectedVehicles.push(
        `${vehicle.callsign}: fuel range ${vehicle.fuelRangeKm}km < required 1.25x round-trip ${requiredFuelRangeKm}km`
      );
      continue;
    }

    return {
      ok: true,
      vehicle,
      path: routeResult.path,
      payloadKg,
      requiredFuelRangeKm,
      cacheHit: routeResult.cacheHit,
      rejectedVehicles,
    };
  }

  if (sawRouteBlocked) {
    return {
      ok: false,
      code: EscalationCode.NO_SAFE_TERRESTRIAL_ROUTE,
      reason: 'All terrestrial road corridors exceed vehicle hazard thresholds or are washed out',
      rejectedVehicles,
    };
  }
  if (bucket.coldChainRequired && sawColdChainMiss) {
    return {
      ok: false,
      code: EscalationCode.COLD_CHAIN_UNAVAILABLE,
      reason: 'No eligible refrigerated vehicle available for cold-chain medical payload',
      rejectedVehicles,
    };
  }
  if (sawFuelMiss) {
    return {
      ok: false,
      code: EscalationCode.INSUFFICIENT_FUEL_RESERVE,
      reason: 'No eligible vehicle meets 1.25x round-trip fuel reserve requirement',
      rejectedVehicles,
    };
  }
  return {
    ok: false,
    code: EscalationCode.NO_ELIGIBLE_VEHICLE,
    reason: 'No idle fleet unit meets payload and clearance constraints',
    rejectedVehicles,
  };
}
