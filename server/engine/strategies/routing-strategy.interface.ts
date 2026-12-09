import type { RoadEdge, VehicleClass } from '../../../shared/types/domain.ts';

export interface IRoutingStrategy {
  readonly profileName: string;
  readonly hazardWeight: number;
  readonly trafficWeight: number;
  getVehicleMaxHazard(vehicleClass: VehicleClass): number;
  computeEdgeCost(edge: RoadEdge, vehicleClass: VehicleClass): number;
}
