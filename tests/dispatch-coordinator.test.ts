import { describe, expect, it } from 'vitest';
import { BridgeStatus, DisasterProfile, VehicleClass } from '../shared/types/domain.ts';
import { EscalationCode } from '../shared/types/agents.ts';
import { createSeededDistrictGraph } from '../server/engine/graph/road-graph.ts';
import { InventoryRepository } from '../server/repositories/inventory.repo.ts';
import { FleetRepository } from '../server/repositories/fleet.repo.ts';
import { RouteSafetyAgent } from '../server/engine/agents/route-safety.agent.ts';
import {
  calculateBucketPayloadKg,
  FUEL_RESERVE_MULTIPLIER,
  matchVehicleAndRoute,
} from '../server/engine/agents/dispatch-coordinator.agent.ts';
import type { WarehouseAllocationBucket } from '../server/engine/agents/inventory-allocation.agent.ts';

function makeDryBucket(warehouseId: string, qty = 200): WarehouseAllocationBucket {
  return {
    warehouseId,
    warehouseName: `Hub ${warehouseId}`,
    nodeId: warehouseId,
    coldChainRequired: false,
    items: [{ sku: 'ORS_PACKETS', quantity: qty }],
    avgSupplierScore: 92,
  };
}

function makeColdBucket(warehouseId: string, qty = 80): WarehouseAllocationBucket {
  return {
    warehouseId,
    warehouseName: `Hub ${warehouseId}`,
    nodeId: warehouseId,
    coldChainRequired: true,
    items: [{ sku: 'INSULIN_VIALS', quantity: qty }],
    avgSupplierScore: 95,
  };
}

function getWh(inv: InventoryRepository, id: string) {
  return inv.listAll().find((w) => w.id === id)!;
}

describe('DispatchCoordinatorAgent — Fleet Eligibility, Cold-Chain & Fuel SLA', () => {
  it('computes accurate bucket payload weight in kg from warehouse SKU metadata', () => {
    const inv = new InventoryRepository();
    const whA = getWh(inv, 'WH-A');
    const bucket: WarehouseAllocationBucket = {
      warehouseId: 'WH-A',
      warehouseName: whA.name,
      nodeId: 'WH-A',
      coldChainRequired: false,
      items: [
        { sku: 'DRY_RATION_PACKS', quantity: 100 },
        { sku: 'ORS_PACKETS', quantity: 200 },
      ],
      avgSupplierScore: 90,
    };
    const expected =
      Math.round(
        (whA.inventory.DRY_RATION_PACKS.unitWeightKg * 100 +
          whA.inventory.ORS_PACKETS.unitWeightKg * 200) *
          10
      ) / 10;
    expect(calculateBucketPayloadKg(bucket, whA)).toBe(expected);
  });

  it('enforces cold-chain certification and selects a refrigerated unit for insulin shipments', () => {
    const graph = createSeededDistrictGraph();
    const inv = new InventoryRepository();
    const fleetRepo = new FleetRepository();
    const routeSafety = new RouteSafetyAgent();
    const whB = getWh(inv, 'WH-B');

    const res = matchVehicleAndRoute({
      bucket: makeColdBucket('WH-B', 80),
      warehouse: whB,
      destNodeId: 'CAMP-3',
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
      fleet: fleetRepo.listVehicles(),
      alreadyAssignedVehicleIds: new Set(),
      graph,
      routeSafetyAgent: routeSafety,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.vehicle.coldChainEquipped).toBe(true);
    expect(res.requiredFuelRangeKm).toBeCloseTo(
      Math.round(res.path.totalDistanceKm * 2 * FUEL_RESERVE_MULTIPLIER * 10) / 10,
      1
    );
  });

  it('escalates with COLD_CHAIN_UNAVAILABLE when all refrigerated vans are already assigned', () => {
    const graph = createSeededDistrictGraph();
    const inv = new InventoryRepository();
    const fleetRepo = new FleetRepository();
    const routeSafety = new RouteSafetyAgent();
    const whB = getWh(inv, 'WH-B');
    const reeferIds = new Set(
      fleetRepo
        .listVehicles()
        .filter((v) => v.coldChainEquipped)
        .map((v) => v.id)
    );

    const res = matchVehicleAndRoute({
      bucket: makeColdBucket('WH-B', 60),
      warehouse: whB,
      destNodeId: 'CAMP-3',
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
      fleet: fleetRepo.listVehicles(),
      alreadyAssignedVehicleIds: reeferIds,
      graph,
      routeSafetyAgent: routeSafety,
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe(EscalationCode.COLD_CHAIN_UNAVAILABLE);
    expect(res.rejectedVehicles.some((r) => r.includes('no active cold-chain unit'))).toBe(true);
  });

  it('preserves refrigerated units for cold-chain cargo by preferring non-refrigerated vehicles for dry goods', () => {
    const graph = createSeededDistrictGraph();
    const inv = new InventoryRepository();
    const fleetRepo = new FleetRepository();
    const routeSafety = new RouteSafetyAgent();
    const whA = getWh(inv, 'WH-A');

    const res = matchVehicleAndRoute({
      bucket: makeDryBucket('WH-A', 120),
      warehouse: whA,
      destNodeId: 'CAMP-1',
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
      fleet: fleetRepo.listVehicles(),
      alreadyAssignedVehicleIds: new Set(),
      graph,
      routeSafetyAgent: routeSafety,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.vehicle.coldChainEquipped).toBe(false);
  });

  it('rejects vehicles that fail the 1.25x round-trip fuel reserve SLA and returns INSUFFICIENT_FUEL_RESERVE', () => {
    const graph = createSeededDistrictGraph();
    const inv = new InventoryRepository();
    const fleetRepo = new FleetRepository();
    const routeSafety = new RouteSafetyAgent();
    const whA = getWh(inv, 'WH-A');
    const starvedFleet = fleetRepo.listVehicles().map((v) => ({ ...v, fuelRangeKm: 10 }));

    const res = matchVehicleAndRoute({
      bucket: makeDryBucket('WH-A', 50),
      warehouse: whA,
      destNodeId: 'CAMP-1',
      disasterProfile: DisasterProfile.MONSOON_FLOOD,
      fleet: starvedFleet,
      alreadyAssignedVehicleIds: new Set(),
      graph,
      routeSafetyAgent: routeSafety,
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe(EscalationCode.INSUFFICIENT_FUEL_RESERVE);
    expect(res.rejectedVehicles.some((r) => r.includes('1.25x round-trip'))).toBe(true);
  });

  it('rejects overloaded cargo buckets with NO_ELIGIBLE_VEHICLE when payload exceeds fleet maxPayloadKg', () => {
    const graph = createSeededDistrictGraph();
    const inv = new InventoryRepository();
    const fleetRepo = new FleetRepository();
    const routeSafety = new RouteSafetyAgent();
    const whA = getWh(inv, 'WH-A');

    const massiveBucket: WarehouseAllocationBucket = {
      warehouseId: 'WH-A',
      warehouseName: whA.name,
      nodeId: 'WH-A',
      coldChainRequired: false,
      items: [{ sku: 'DRY_RATION_PACKS', quantity: 100_000 }],
      avgSupplierScore: 95,
    };

    const res = matchVehicleAndRoute({
      bucket: massiveBucket,
      warehouse: whA,
      destNodeId: 'CAMP-1',
      disasterProfile: DisasterProfile.CYCLONE,
      fleet: fleetRepo.listVehicles(),
      alreadyAssignedVehicleIds: new Set(),
      graph,
      routeSafetyAgent: routeSafety,
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe(EscalationCode.NO_ELIGIBLE_VEHICLE);
    expect(res.rejectedVehicles.some((r) => r.includes('exceeds'))).toBe(true);
  });

  it('returns NO_SAFE_TERRESTRIAL_ROUTE when all ingress corridors to destination are impassable', () => {
    const graph = createSeededDistrictGraph();
    const inv = new InventoryRepository();
    const fleetRepo = new FleetRepository();
    const routeSafety = new RouteSafetyAgent();
    const whA = getWh(inv, 'WH-A');

    graph.updateEdgeHazard('E-41', {
      hazardScore: 98,
      impassable: true,
      bridgeStatus: BridgeStatus.WASHED_OUT,
    });
    graph.updateEdgeHazard('E-42', {
      hazardScore: 96,
      impassable: true,
      bridgeStatus: BridgeStatus.WASHED_OUT,
    });

    const onlyHighClearance = fleetRepo
      .listVehicles()
      .filter((v) => v.vehicleClass === VehicleClass.HIGH_CLEARANCE_4X4);

    const res = matchVehicleAndRoute({
      bucket: makeDryBucket('WH-A', 40),
      warehouse: whA,
      destNodeId: 'CAMP-5',
      disasterProfile: DisasterProfile.LANDSLIDE,
      fleet: onlyHighClearance,
      alreadyAssignedVehicleIds: new Set(),
      graph,
      routeSafetyAgent: routeSafety,
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe(EscalationCode.NO_SAFE_TERRESTRIAL_ROUTE);
  });
});
