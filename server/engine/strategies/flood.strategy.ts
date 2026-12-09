import { BridgeStatus, VehicleClass, type RoadEdge } from '../../../shared/types/domain.ts';
import type { IRoutingStrategy } from './routing-strategy.interface.ts';

export class FloodRoutingStrategy implements IRoutingStrategy {
  readonly profileName = 'MONSOON_FLOOD';
  readonly hazardWeight = 2.4;
  readonly trafficWeight = 0.6;

  getVehicleMaxHazard(vehicleClass: VehicleClass): number {
    switch (vehicleClass) {
      case VehicleClass.HIGH_CLEARANCE_4X4:
        return 80;
      case VehicleClass.REFRIGERATED_VAN:
        return 55;
      case VehicleClass.STANDARD_VAN:
        return 50;
    }
  }

  computeEdgeCost(edge: RoadEdge, vehicleClass: VehicleClass): number {
    const hMax = this.getVehicleMaxHazard(vehicleClass);
    if (edge.impassable || edge.bridgeStatus === BridgeStatus.WASHED_OUT || edge.hazardScore >= hMax) {
      return Number.POSITIVE_INFINITY;
    }
    // Flood strategy penalises low-lying bridges, especially for standard/refrigerated vans
    const lowLyingPenalty =
      edge.isLowLying && vehicleClass !== VehicleClass.HIGH_CLEARANCE_4X4 ? 0.45 : edge.isLowLying ? 0.12 : 0;
    const bridgeDegradedPenalty = edge.bridgeStatus === BridgeStatus.DEGRADED ? 0.35 : 0;

    return (
      edge.distanceKm *
      (1 +
        this.hazardWeight * (edge.hazardScore / 100) +
        this.trafficWeight * edge.trafficFactor +
        lowLyingPenalty +
        bridgeDegradedPenalty)
    );
  }
}
