import { z } from 'zod';
import { DisasterProfile, SeverityTier } from '../types/domain.ts';

export const SkuCodeSchema = z.enum([
  'WATER_PURIFICATION_KITS',
  'INSULIN_VIALS',
  'DRY_RATION_PACKS',
  'MEDICAL_TRAUMA_KITS',
  'TARPAULIN_SHEETS',
  'ORS_PACKETS',
]);

export const OrderItemRequestSchema = z
  .object({
    sku: SkuCodeSchema,
    quantity: z.number().int().min(1).max(10000),
  })
  .strict();

export const CreateOrderSchema = z
  .object({
    campId: z.string().trim().min(2).max(40),
    disasterProfile: z.nativeEnum(DisasterProfile),
    severityTier: z.nativeEnum(SeverityTier),
    items: z.array(OrderItemRequestSchema).min(1).max(6),
    incidentNotes: z.string().trim().max(500).default(''),
  })
  .strict();

export const OverrideOrderSchema = z
  .object({
    action: z.enum([
      'ACCEPT_REROUTE',
      'FORCE_MANUAL_ROUTE',
      'APPROVE_ESCALATION_AIRDROP',
      'MARK_DELIVERED',
    ]),
    overrideReason: z.string().trim().min(5).max(300),
    manualEdgeIds: z.array(z.string().trim().min(2).max(20)).max(25).optional(),
  })
  .strict();

export const UpdateInventorySchema = z
  .object({
    sku: SkuCodeSchema,
    quantity: z.number().int().min(0).max(50000),
    requiresColdChain: z.boolean().optional(),
    reason: z.string().trim().min(3).max(200),
  })
  .strict();

export const PaginationQuerySchema = z
  .object({
    cursor: z.string().trim().max(64).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(25),
    search: z.string().trim().max(100).optional(),
    state: z.string().trim().max(32).optional(),
  })
  .strict();

export const OrderIdParamSchema = z
  .object({
    orderId: z.string().trim().min(3).max(40),
  })
  .strict();

export const WarehouseIdParamSchema = z
  .object({
    warehouseId: z.string().trim().min(3).max(40),
  })
  .strict();
