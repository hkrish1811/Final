import { BridgeStatus, VehicleClass, type RoadEdge } from '../../../shared/types/domain.ts';
import type { IRoutingStrategy } from './routing-strategy.interface.ts';

export class LandslideRoutingStrategy implements IRoutingStrategy {
  readonly profileName = 'LANDSLIDE';
  readonly hazardWeight = 2.8;
  readonly trafficWeight = 0.5;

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
    // Landslide strategy penalises steep slope gradients heavily
    const slopePenalty = edge.slopeGradientPct > 12 ? (edge.slopeGradientPct - 12) * 0.08 : 0;

    return (
      edge.distanceKm *
      (1 + this.hazardWeight * (edge.hazardScore / 100) + this.trafficWeight * edge.trafficFactor + slopePenalty)
    );
  }
}
