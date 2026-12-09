import { z } from 'zod';
import { BridgeStatus } from '../types/domain.ts';

export const WeatherTelemetrySchema = z
  .object({
    stationId: z.string().trim().min(2).max(40),
    edgeId: z.string().trim().min(2).max(20),
    rainfallMmHr: z.number().finite().min(0).max(400),
    windSpeedKmHr: z.number().finite().min(0).max(320),
    waterloggingCm: z.number().finite().min(0).max(500),
    landslideAlert: z.boolean(),
    bridgeStatus: z.nativeEnum(BridgeStatus),
    observedAt: z.string().datetime(),
  })
  .strict();

export const VehicleGpsUpdateSchema = z
  .object({
    vehicleId: z.string().trim().min(2).max(30),
    lat: z.number().finite().min(-90).max(90),
    lng: z.number().finite().min(-180).max(180),
    progressPct: z.number().finite().min(0).max(100),
    fuelRangeKm: z.number().finite().min(0).max(1200),
  })
  .strict();

export const DemoScenarioSchema = z
  .object({
    scenario: z.enum([
      'BRIDGE_WASHOUT_REROUTE',
      'SPLIT_COLD_CHAIN_MEDICAL',
      'LANDSLIDE_ISOLATION_ESCALATION',
      'CONCURRENT_RESOURCE_CONTENTION',
      'STALE_SENSOR_FALLBACK',
      'RESET_DISTRICT',
    ]),
  })
  .strict();

export const GeminiBriefingOutputSchema = z
  .object({
    headline: z.string().min(8).max(180),
    rationale: z.string().min(20).max(900),
    rejectedAlternatives: z.array(z.string().min(4).max(240)).max(6),
    recommendedAction: z.string().min(6).max(260),
    tags: z.array(z.string().min(2).max(40)).max(6),
  })
  .strict();

export const EdgeHazardSimulationSchema = z
  .object({
    edgeId: z.string().trim().min(2).max(20),
    hazardScore: z.number().int().min(0).max(100),
  })
  .strict();

export const StaleTelemetryToggleSchema = z
  .object({
    stale: z.boolean(),
  })
  .strict();

export const FleetOverrideSchema = z
  .object({
    action: z.enum(['HOLD_FLEET', 'RESUME_FLEET']),
    overrideReason: z.string().trim().min(5).max(300),
  })
  .strict();

