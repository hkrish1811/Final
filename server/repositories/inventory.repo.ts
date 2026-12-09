import type {
  InventoryItem,
  OrderItemRequest,
  SkuCode,
  SupplierWarehouse,
} from '../../shared/types/domain.ts';

export const SKU_CATALOG: Record<
  SkuCode,
  { label: string; unitWeightKg: number; requiresColdChain: boolean; minTempC?: number; maxTempC?: number }
> = {
  WATER_PURIFICATION_KITS: {
    label: 'Water Purification Kits',
    unitWeightKg: 1.8,
    requiresColdChain: false,
  },
  INSULIN_VIALS: {
    label: 'Insulin Vials (2-8°C)',
    unitWeightKg: 0.15,
    requiresColdChain: true,
    minTempC: 2,
    maxTempC: 8,
  },
  DRY_RATION_PACKS: {
    label: 'Dry Ration Family Packs',
    unitWeightKg: 2.5,
    requiresColdChain: false,
  },
  MEDICAL_TRAUMA_KITS: {
    label: 'Medical Trauma Kits',
    unitWeightKg: 3.2,
    requiresColdChain: false,
  },
  TARPAULIN_SHEETS: {
    label: 'Heavy-Duty Tarpaulin Sheets',
    unitWeightKg: 2.0,
    requiresColdChain: false,
  },
  ORS_PACKETS: {
    label: 'ORS Hydration Packets',
    unitWeightKg: 0.2,
    requiresColdChain: false,
  },
};

function buildInventory(quantities: Record<SkuCode, number>): Record<SkuCode, InventoryItem> {
  const result = {} as Record<SkuCode, InventoryItem>;
  for (const sku of Object.keys(SKU_CATALOG) as SkuCode[]) {
    const meta = SKU_CATALOG[sku];
    result[sku] = {
      sku,
      label: meta.label,
      quantity: quantities[sku],
      reserved: 0,
      unitWeightKg: meta.unitWeightKg,
      requiresColdChain: meta.requiresColdChain,
      ...(meta.minTempC !== undefined ? { minTempC: meta.minTempC } : {}),
      ...(meta.maxTempC !== undefined ? { maxTempC: meta.maxTempC } : {}),
    };
  }
  return result;
}

export function createSeededWarehouses(): SupplierWarehouse[] {
  return [
    {
      id: 'WH-A',
      name: 'Kalpetta Central Depot (Hub A)',
      nodeId: 'WH-A',
      sector: 'CENTRAL_VALLEY',
      reliabilityScore: 0.96,
      coldChainCapable: false,
      coordinatorContact: 'ananya.nair@deoc-wayanad.gov.in',
      inventory: buildInventory({
        WATER_PURIFICATION_KITS: 1400,
        INSULIN_VIALS: 0,
        DRY_RATION_PACKS: 2600,
        MEDICAL_TRAUMA_KITS: 420,
        TARPAULIN_SHEETS: 180,
        ORS_PACKETS: 4500,
      }),
    },
    {
      id: 'WH-B',
      name: 'Sulthan Cold-Chain Hub (Hub B)',
      nodeId: 'WH-B',
      sector: 'NORTH_RIDGE',
      reliabilityScore: 0.94,
      coldChainCapable: true,
      coordinatorContact: 'rahul.menon@deoc-wayanad.gov.in',
      inventory: buildInventory({
        WATER_PURIFICATION_KITS: 650,
        INSULIN_VIALS: 120,
        DRY_RATION_PACKS: 480,
        MEDICAL_TRAUMA_KITS: 310,
        TARPAULIN_SHEETS: 0,
        ORS_PACKETS: 1800,
      }),
    },
    {
      id: 'WH-C',
      name: 'Vythiri Medical Vault (Hub C)',
      nodeId: 'WH-C',
      sector: 'RIVER_DELTA',
      reliabilityScore: 0.92,
      coldChainCapable: true,
      coordinatorContact: 'meera.krishnan@deoc-wayanad.gov.in',
      inventory: buildInventory({
        WATER_PURIFICATION_KITS: 400,
        INSULIN_VIALS: 80,
        DRY_RATION_PACKS: 320,
        MEDICAL_TRAUMA_KITS: 260,
        TARPAULIN_SHEETS: 0,
        ORS_PACKETS: 1200,
      }),
    },
    {
      id: 'WH-D',
      name: 'Mananthavady East Hub (Hub D)',
      nodeId: 'WH-D',
      sector: 'EAST_HIGHLANDS',
      reliabilityScore: 0.89,
      coldChainCapable: false,
      coordinatorContact: 'deepak.varma@deoc-wayanad.gov.in',
      inventory: buildInventory({
        WATER_PURIFICATION_KITS: 520,
        INSULIN_VIALS: 0,
        DRY_RATION_PACKS: 900,
        MEDICAL_TRAUMA_KITS: 180,
        TARPAULIN_SHEETS: 120,
        ORS_PACKETS: 2100,
      }),
    },
  ];
}

export class InventoryRepository {
  private warehouses = new Map<string, SupplierWarehouse>();
  private lockQueue: Promise<void> = Promise.resolve();

  constructor(initial?: SupplierWarehouse[]) {
    this.reset(initial);
  }

  reset(initial?: SupplierWarehouse[]): void {
    this.warehouses.clear();
    for (const wh of initial ?? createSeededWarehouses()) {
      this.warehouses.set(wh.id, structuredClone(wh));
    }
  }

  listAll(): SupplierWarehouse[] {
    return Array.from(this.warehouses.values()).map((w) => structuredClone(w));
  }

  getById(id: string): SupplierWarehouse | undefined {
    const wh = this.warehouses.get(id);
    return wh ? structuredClone(wh) : undefined;
  }

  /**
   * Executes a critical section inside a serialized atomic inventory lock
   * so concurrent multi-camp requests cannot double-allocate or cause negative stock.
   */
  async withAtomicLock<T>(fn: () => Promise<T> | T): Promise<T> {
    let release!: () => void;
    const nextLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.lockQueue;
    this.lockQueue = prev.then(() => nextLock);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /**
   * Atomically reserves stock across multiple warehouse buckets.
   * Rolls back completely if any single warehouse lacks unreserved stock.
   */
  reserveBuckets(
    allocations: Array<{ warehouseId: string; items: OrderItemRequest[] }>
  ): { ok: true } | { ok: false; error: string } {
    // Phase 1: Validate every bucket before mutating
    for (const alloc of allocations) {
      const wh = this.warehouses.get(alloc.warehouseId);
      if (!wh) {
        return { ok: false, error: `Warehouse ${alloc.warehouseId} not found` };
      }
      for (const req of alloc.items) {
        const item = wh.inventory[req.sku];
        const available = item.quantity - item.reserved;
        if (available < req.quantity) {
          return {
            ok: false,
            error: `Insufficient unreserved ${req.sku} at ${alloc.warehouseId} (requested ${req.quantity}, available ${available})`,
          };
        }
      }
    }

    // Phase 2: Commit reservations atomically
    for (const alloc of allocations) {
      const wh = this.warehouses.get(alloc.warehouseId);
      if (!wh) continue;
      for (const req of alloc.items) {
        wh.inventory[req.sku].reserved += req.quantity;
      }
    }

    return { ok: true };
  }

  /**
   * Deducts reserved stock when an order is delivered.
   */
  commitDeliveryDeduction(
    allocations: Array<{ warehouseId: string; items: OrderItemRequest[] }>
  ): void {
    for (const alloc of allocations) {
      const wh = this.warehouses.get(alloc.warehouseId);
      if (!wh) continue;
      for (const req of alloc.items) {
        const item = wh.inventory[req.sku];
        item.reserved = Math.max(0, item.reserved - req.quantity);
        item.quantity = Math.max(0, item.quantity - req.quantity);
      }
    }
  }

  updateStock(params: {
    warehouseId: string;
    sku: SkuCode;
    quantity: number;
    requiresColdChain?: boolean;
  }): { ok: true; warehouse: SupplierWarehouse; previousQty: number } | { ok: false; error: string } {
    const wh = this.warehouses.get(params.warehouseId);
    if (!wh) {
      return { ok: false, error: `Warehouse ${params.warehouseId} not found` };
    }
    const item = wh.inventory[params.sku];
    if (params.quantity < item.reserved) {
      return {
        ok: false,
        error: `Cannot set ${params.sku} stock (${params.quantity}) below currently reserved quantity (${item.reserved})`,
      };
    }
    const previousQty = item.quantity;
    item.quantity = params.quantity;
    if (params.requiresColdChain !== undefined) {
      item.requiresColdChain = params.requiresColdChain;
    }
    return { ok: true, warehouse: structuredClone(wh), previousQty };
  }
}
