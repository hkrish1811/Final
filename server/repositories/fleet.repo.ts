import {
  SeverityTier,
  VehicleClass,
  type ReliefCamp,
  type Vehicle,
} from '../../shared/types/domain.ts';
import { roundCoord } from '../engine/graph/road-graph.ts';

export function createSeededCamps(): ReliefCamp[] {
  return [
    {
      id: 'CAMP-1',
      name: 'Kaniyambetta Flood Camp',
      nodeId: 'CAMP-1',
      sector: 'CENTRAL_VALLEY',
      population: 1240,
      vulnerabilityIndex: 0.72,
      hoursSinceLastResupply: 18,
      severityTier: SeverityTier.HIGH,
      ndrfStagingCoord: {
        lat: 11.629,
        lng: 76.191,
        mode: 'NDRF_BOAT',
        label: 'Kabini East Jetty',
      },
    },
    {
      id: 'CAMP-2',
      name: 'Mundakkai River Basin Camp',
      nodeId: 'CAMP-2',
      sector: 'CENTRAL_VALLEY',
      population: 1680,
      vulnerabilityIndex: 0.88,
      hoursSinceLastResupply: 29,
      severityTier: SeverityTier.CRITICAL,
      ndrfStagingCoord: {
        lat: 11.578,
        lng: 76.342,
        mode: 'NDRF_BOAT',
        label: 'Kabini Boat Launch Bravo',
      },
    },
    {
      id: 'CAMP-3',
      name: 'Banasura Medical Shelter',
      nodeId: 'CAMP-3',
      sector: 'RIVER_DELTA',
      population: 920,
      vulnerabilityIndex: 0.91,
      hoursSinceLastResupply: 22,
      severityTier: SeverityTier.CRITICAL,
      ndrfStagingCoord: {
        lat: 11.538,
        lng: 76.215,
        mode: 'NDRF_BOAT',
        label: 'Banasura Dam Boat Slip',
      },
    },
    {
      id: 'CAMP-4',
      name: 'Noolpuzha Tribal Relief Camp',
      nodeId: 'CAMP-4',
      sector: 'NORTH_RIDGE',
      population: 780,
      vulnerabilityIndex: 0.65,
      hoursSinceLastResupply: 14,
      severityTier: SeverityTier.MODERATE,
      ndrfStagingCoord: {
        lat: 11.695,
        lng: 76.165,
        mode: 'HELI_AIRDROP',
        label: 'NDRF Helipad Alpha',
      },
    },
    {
      id: 'CAMP-5',
      name: 'Vellarimala Hillside Camp',
      nodeId: 'CAMP-5',
      sector: 'EAST_HIGHLANDS',
      population: 1450,
      vulnerabilityIndex: 0.95,
      hoursSinceLastResupply: 36,
      severityTier: SeverityTier.CRITICAL,
      ndrfStagingCoord: {
        lat: 11.53642,
        lng: 76.36518,
        mode: 'HELI_AIRDROP',
        label: 'Vellarimala Ridge Drop Zone (LZ-05)',
      },
    },
    {
      id: 'CAMP-6',
      name: 'Thariyode South Camp',
      nodeId: 'CAMP-6',
      sector: 'RIVER_DELTA',
      population: 610,
      vulnerabilityIndex: 0.58,
      hoursSinceLastResupply: 11,
      severityTier: SeverityTier.MODERATE,
      ndrfStagingCoord: {
        lat: 11.508,
        lng: 76.088,
        mode: 'NDRF_BOAT',
        label: 'Thariyode Flood Pier',
      },
    },
  ];
}

export function createSeededFleet(): Vehicle[] {
  return [
    {
      id: 'VEH-01',
      callsign: 'AEGIS-4X4-01',
      vehicleClass: VehicleClass.HIGH_CLEARANCE_4X4,
      status: 'IDLE',
      currentNodeId: 'WH-A',
      coord: { lat: 11.6103, lng: 76.0828 },
      maxPayloadKg: 4200,
      coldChainEquipped: false,
      fuelRangeKm: 320,
      maxHazardThreshold: 80,
      driverName: 'Rajesh Nair',
      driverPhone: '+91 98470 11201',
      progressPct: 0,
      activeRouteEdgeIds: [],
    },
    {
      id: 'VEH-02',
      callsign: 'AEGIS-4X4-02',
      vehicleClass: VehicleClass.HIGH_CLEARANCE_4X4,
      status: 'IDLE',
      currentNodeId: 'WH-A',
      coord: { lat: 11.6103, lng: 76.0828 },
      maxPayloadKg: 4200,
      coldChainEquipped: false,
      fuelRangeKm: 290,
      maxHazardThreshold: 80,
      driverName: 'Suresh Kumar',
      driverPhone: '+91 98470 11202',
      progressPct: 0,
      activeRouteEdgeIds: [],
    },
    {
      id: 'VEH-03',
      callsign: 'AEGIS-VAN-03',
      vehicleClass: VehicleClass.STANDARD_VAN,
      status: 'IDLE',
      currentNodeId: 'WH-A',
      coord: { lat: 11.6103, lng: 76.0828 },
      maxPayloadKg: 2800,
      coldChainEquipped: false,
      fuelRangeKm: 260,
      maxHazardThreshold: 50,
      driverName: 'Arjun Menon',
      driverPhone: '+91 98470 11203',
      progressPct: 0,
      activeRouteEdgeIds: [],
    },
    {
      id: 'VEH-04',
      callsign: 'COLD-MED-04',
      vehicleClass: VehicleClass.REFRIGERATED_VAN,
      status: 'IDLE',
      currentNodeId: 'WH-B',
      coord: { lat: 11.6624, lng: 76.2568 },
      maxPayloadKg: 1800,
      coldChainEquipped: true,
      fuelRangeKm: 240,
      maxHazardThreshold: 55,
      driverName: 'Kavitha Pillai',
      driverPhone: '+91 98470 11204',
      progressPct: 0,
      activeRouteEdgeIds: [],
    },
    {
      id: 'VEH-05',
      callsign: 'COLD-MED-05',
      vehicleClass: VehicleClass.REFRIGERATED_VAN,
      status: 'IDLE',
      currentNodeId: 'WH-C',
      coord: { lat: 11.5512, lng: 76.0402 },
      maxPayloadKg: 1800,
      coldChainEquipped: true,
      fuelRangeKm: 250,
      maxHazardThreshold: 55,
      driverName: 'Faisal Rahman',
      driverPhone: '+91 98470 11205',
      progressPct: 0,
      activeRouteEdgeIds: [],
    },
    {
      id: 'VEH-06',
      callsign: 'AEGIS-4X4-06',
      vehicleClass: VehicleClass.HIGH_CLEARANCE_4X4,
      status: 'IDLE',
      currentNodeId: 'WH-D',
      coord: { lat: 11.8014, lng: 76.0044 },
      maxPayloadKg: 4500,
      coldChainEquipped: false,
      fuelRangeKm: 340,
      maxHazardThreshold: 80,
      driverName: 'Vikram Das',
      driverPhone: '+91 98470 11206',
      progressPct: 0,
      activeRouteEdgeIds: [],
    },
    {
      id: 'VEH-07',
      callsign: 'AEGIS-VAN-07',
      vehicleClass: VehicleClass.STANDARD_VAN,
      status: 'IDLE',
      currentNodeId: 'WH-B',
      coord: { lat: 11.6624, lng: 76.2568 },
      maxPayloadKg: 2400,
      coldChainEquipped: false,
      fuelRangeKm: 210,
      maxHazardThreshold: 50,
      driverName: 'Pradeep Joseph',
      driverPhone: '+91 98470 11207',
      progressPct: 0,
      activeRouteEdgeIds: [],
    },
    {
      id: 'VEH-08',
      callsign: 'AEGIS-4X4-08',
      vehicleClass: VehicleClass.HIGH_CLEARANCE_4X4,
      status: 'IDLE',
      currentNodeId: 'WH-C',
      coord: { lat: 11.5512, lng: 76.0402 },
      maxPayloadKg: 4000,
      coldChainEquipped: false,
      fuelRangeKm: 310,
      maxHazardThreshold: 80,
      driverName: 'Manoj Mathew',
      driverPhone: '+91 98470 11208',
      progressPct: 0,
      activeRouteEdgeIds: [],
    },
  ];
}

export class FleetRepository {
  private vehicles = new Map<string, Vehicle>();
  private camps = new Map<string, ReliefCamp>();

  constructor() {
    this.reset();
  }

  reset(): void {
    this.vehicles.clear();
    this.camps.clear();
    for (const v of createSeededFleet()) {
      this.vehicles.set(v.id, structuredClone(v));
    }
    for (const c of createSeededCamps()) {
      this.camps.set(c.id, structuredClone(c));
    }
  }

  listVehicles(): Vehicle[] {
    return Array.from(this.vehicles.values()).map((v) => structuredClone(v));
  }

  getVehicle(id: string): Vehicle | undefined {
    const v = this.vehicles.get(id);
    return v ? structuredClone(v) : undefined;
  }

  listCamps(): ReliefCamp[] {
    return Array.from(this.camps.values()).map((c) => structuredClone(c));
  }

  getCamp(id: string): ReliefCamp | undefined {
    const c = this.camps.get(id);
    return c ? structuredClone(c) : undefined;
  }

  assignVehicle(params: {
    vehicleId: string;
    orderId: string;
    routeEdgeIds: string[];
    startNodeId: string;
    coord: { lat: number; lng: number };
    progressPct?: number;
  }): Vehicle | undefined {
    const v = this.vehicles.get(params.vehicleId);
    if (!v) return undefined;
    v.status = 'EN_ROUTE';
    v.activeOrderId = params.orderId;
    v.activeRouteEdgeIds = [...params.routeEdgeIds];
    v.currentNodeId = params.startNodeId;
    v.coord = { lat: roundCoord(params.coord.lat), lng: roundCoord(params.coord.lng) };
    v.progressPct = params.progressPct ?? 12;
    return structuredClone(v);
  }

  updateVehicleTelemetry(
    vehicleId: string,
    patch: Partial<
      Pick<Vehicle, 'status' | 'currentNodeId' | 'coord' | 'progressPct' | 'fuelRangeKm' | 'activeRouteEdgeIds'>
    >
  ): Vehicle | undefined {
    const v = this.vehicles.get(vehicleId);
    if (!v) return undefined;
    if (patch.status !== undefined) v.status = patch.status;
    if (patch.currentNodeId !== undefined) v.currentNodeId = patch.currentNodeId;
    if (patch.coord !== undefined) {
      v.coord = { lat: roundCoord(patch.coord.lat), lng: roundCoord(patch.coord.lng) };
    }
    if (patch.progressPct !== undefined) v.progressPct = Math.max(0, Math.min(100, patch.progressPct));
    if (patch.fuelRangeKm !== undefined) v.fuelRangeKm = Math.max(0, Math.round(patch.fuelRangeKm * 10) / 10);
    if (patch.activeRouteEdgeIds !== undefined) v.activeRouteEdgeIds = [...patch.activeRouteEdgeIds];
    return structuredClone(v);
  }

  releaseVehicle(vehicleId: string, arrivedNodeId: string, coord: { lat: number; lng: number }): void {
    const v = this.vehicles.get(vehicleId);
    if (!v) return;
    v.status = 'IDLE';
    delete v.activeOrderId;
    v.activeRouteEdgeIds = [];
    v.currentNodeId = arrivedNodeId;
    v.coord = { lat: roundCoord(coord.lat), lng: roundCoord(coord.lng) };
    v.progressPct = 0;
  }
}
