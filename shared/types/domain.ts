export enum OrderState {
  PENDING = 'PENDING',
  ASSESSING = 'ASSESSING',
  ROUTING = 'ROUTING',
  DISPATCHED = 'DISPATCHED',
  REROUTING = 'REROUTING',
  DELIVERED = 'DELIVERED',
  ESCALATED = 'ESCALATED',
}

export enum DisasterProfile {
  MONSOON_FLOOD = 'MONSOON_FLOOD',
  LANDSLIDE = 'LANDSLIDE',
  CYCLONE = 'CYCLONE',
}

export enum VehicleClass {
  STANDARD_VAN = 'STANDARD_VAN',
  HIGH_CLEARANCE_4X4 = 'HIGH_CLEARANCE_4X4',
  REFRIGERATED_VAN = 'REFRIGERATED_VAN',
}

export enum BridgeStatus {
  INTACT = 'INTACT',
  DEGRADED = 'DEGRADED',
  WASHED_OUT = 'WASHED_OUT',
}

export enum SeverityTier {
  CRITICAL = 'CRITICAL',
  HIGH = 'HIGH',
  MODERATE = 'MODERATE',
}

export type SkuCode =
  | 'WATER_PURIFICATION_KITS'
  | 'INSULIN_VIALS'
  | 'DRY_RATION_PACKS'
  | 'MEDICAL_TRAUMA_KITS'
  | 'TARPAULIN_SHEETS'
  | 'ORS_PACKETS';

export interface GeoCoord {
  lat: number;
  lng: number;
  x: number;
  y: number;
}

export interface RoadNode {
  id: string;
  name: string;
  type: 'WAREHOUSE' | 'CAMP' | 'JUNCTION' | 'STAGING';
  sector: string;
  elevationM: number;
  coord: GeoCoord;
}

export interface RoadEdge {
  id: string;
  from: string;
  to: string;
  distanceKm: number;
  sector: string;
  isLowLying: boolean;
  slopeGradientPct: number;
  bridgeStatus: BridgeStatus;
  trafficFactor: number; // 0..1
  hazardScore: number; // 0..100
  impassable: boolean;
  sensorStale: boolean;
  lastSensorAt: string;
  hazardReason: string;
}

export interface WeatherTelemetryFrame {
  stationId: string;
  edgeId: string;
  rainfallMmHr: number;
  windSpeedKmHr: number;
  waterloggingCm: number;
  landslideAlert: boolean;
  bridgeStatus: BridgeStatus;
  observedAt: string;
}

export interface InventoryItem {
  sku: SkuCode;
  label: string;
  quantity: number;
  reserved: number;
  unitWeightKg: number;
  requiresColdChain: boolean;
  minTempC?: number;
  maxTempC?: number;
}

export interface SupplierWarehouse {
  id: string;
  name: string;
  nodeId: string;
  sector: string;
  reliabilityScore: number; // 0..1
  coldChainCapable: boolean;
  coordinatorContact: string;
  inventory: Record<SkuCode, InventoryItem>;
}

export interface ReliefCamp {
  id: string;
  name: string;
  nodeId: string;
  sector: string;
  population: number;
  vulnerabilityIndex: number; // 0..1
  hoursSinceLastResupply: number;
  severityTier: SeverityTier;
  ndrfStagingCoord: {
    lat: number;
    lng: number;
    mode: 'NDRF_BOAT' | 'HELI_AIRDROP';
    label: string;
  };
}

export interface Vehicle {
  id: string;
  callsign: string;
  vehicleClass: VehicleClass;
  status: 'IDLE' | 'EN_ROUTE' | 'REROUTING' | 'MAINTENANCE';
  currentNodeId: string;
  coord: { lat: number; lng: number };
  maxPayloadKg: number;
  coldChainEquipped: boolean;
  fuelRangeKm: number;
  maxHazardThreshold: number; // H_max: van=50, 4x4=80, refrigerated=55
  driverName: string;
  driverPhone: string;
  activeOrderId?: string;
  progressPct: number;
  activeRouteEdgeIds: string[];
}

export interface OrderItemRequest {
  sku: SkuCode;
  quantity: number;
}

export interface SubDispatchAllocation {
  subDispatchId: string;
  warehouseId: string;
  warehouseName: string;
  vehicleId: string;
  vehicleCallsign: string;
  vehicleClass: VehicleClass;
  coldChainEnforced: boolean;
  items: OrderItemRequest[];
  routeNodeIds: string[];
  routeEdgeIds: string[];
  distanceKm: number;
  estimatedEtaMin: number;
  maxEdgeHazard: number;
  supplierScore: number;
}

export interface RerouteProposal {
  triggeredByEdgeId: string;
  reason: string;
  proposedRouteNodeIds: string[];
  proposedRouteEdgeIds: string[];
  detourDeltaKm: number;
  newEtaMin: number;
  maxEdgeHazard: number;
  autoAcceptDeadlineIso: string;
  status: 'AWAITING_APPROVAL' | 'ACCEPTED' | 'OVERRIDDEN' | 'EXPIRED_AUTO_ACCEPTED';
}

export interface ReliefOrder {
  id: string;
  campId: string;
  campName: string;
  disasterProfile: DisasterProfile;
  severityTier: SeverityTier;
  state: OrderState;
  items: OrderItemRequest[];
  incidentNotes: string;
  priorityTriageScore: number;
  createdAt: string;
  updatedAt: string;
  subDispatches: SubDispatchAllocation[];
  rerouteProposal?: RerouteProposal;
  escalation?: {
    code: string;
    reason: string;
    stagingMode: 'NDRF_BOAT' | 'HELI_AIRDROP' | 'REGIONAL_MUTUAL_AID';
    stagingCoord: { lat: number; lng: number; label: string };
  };
  degradedTelemetry: boolean;
  overrideHistory: Array<{
    actorId: string;
    reason: string;
    timestamp: string;
    action: string;
  }>;
  latestBriefingId?: string;
}

export interface AuditRecord {
  id: string;
  timestamp: string;
  correlationId: string;
  actorId: string;
  role: string;
  action: string;
  resourceId: string;
  previousState: string;
  nextState: string;
  decisionTraceHash: string;
  summary: string;
  metadata?: Record<string, unknown>;
}

export interface WeatherRadarCell {
  id: string;
  sector: string;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  rotationDeg: number;
  rainfallMmHr: number;
  windGustKmHr: number;
  intensity: 'LIGHT' | 'MODERATE' | 'HEAVY' | 'EXTREME';
  label: string;
}

export interface WeatherRadarFrame {
  frameIndex: number;
  offsetMin: number; // -60 .. +60 relative to now
  label: string; // e.g. "T-60m", "LIVE", "T+30m (Forecast)"
  observedAt: string;
  isForecast: boolean;
  peakRainfallMmHr: number;
  maxWindGustKmHr: number;
  stormVectorLabel: string;
  cells: WeatherRadarCell[];
}

export interface WeatherRadarFeed {
  generatedAt: string;
  stationCluster: string;
  frames: WeatherRadarFrame[];
}

export interface SlaMetrics {
  generatedAt: string;
  totalOrders: number;
  dispatchedOrders: number;
  deliveredOrders: number;
  reroutingOrders: number;
  escalatedOrders: number;
  fulfillmentRatePct: number;
  avgEstimatedEtaMin: number;
  impassableCorridors: number;
  degradedTelemetryEdges: number;
  rbacDenials: number;
  routeCacheHitRatePct: number;
}

