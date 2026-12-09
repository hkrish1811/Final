import type { NextFunction, Request, Response } from 'express';
import { BridgeStatus } from '../../shared/types/domain.ts';
import {
  DemoScenarioSchema,
  StaleTelemetryToggleSchema,
} from '../../shared/schemas/telemetry.schema.ts';
import type { DistrictStore } from '../repositories/district-store.ts';
import {
  runBridgeWashoutScenario,
  runLandslideIsolationScenario,
  runResourceContentionScenario,
  runSplitColdChainScenario,
  runStaleSensorScenario,
} from '../services/scenario-runner.service.ts';

export function createSimulationController(store: DistrictStore) {
  return {
    async runDemoScenario(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const { scenario } = DemoScenarioSchema.parse(req.body);
        const actor = req.user!;
        const correlationId = req.correlationId ?? 'demo-sim';

        if (scenario === 'RESET_DISTRICT') {
          await store.seedInitialOperations();
          store.audit.append({
            correlationId,
            actorId: actor.id,
            role: actor.role,
            action: 'DISTRICT_RESET',
            resourceId: 'DISTRICT-SECTOR-IV',
            previousState: 'SIMULATED',
            nextState: 'BASELINE_NOMINAL',
            summary: 'District topology, fleet, and warehouse stocks reset to clean baseline',
          });
          res.json({
            scenario,
            message: 'District operations reset to nominal baseline.',
          });
          return;
        }

        const ctx = { store, actor, correlationId };
        if (scenario === 'BRIDGE_WASHOUT_REROUTE') {
          res.status(201).json(await runBridgeWashoutScenario(ctx));
          return;
        }
        if (scenario === 'SPLIT_COLD_CHAIN_MEDICAL') {
          res.status(201).json(await runSplitColdChainScenario(ctx));
          return;
        }
        if (scenario === 'LANDSLIDE_ISOLATION_ESCALATION') {
          res.status(201).json(await runLandslideIsolationScenario(ctx));
          return;
        }
        if (scenario === 'CONCURRENT_RESOURCE_CONTENTION') {
          res.status(201).json(await runResourceContentionScenario(ctx));
          return;
        }

        res.status(201).json(await runStaleSensorScenario(ctx));
      } catch (err) {
        next(err);
      }
    },

    toggleStaleTelemetry(req: Request, res: Response, next: NextFunction): void {
      try {
        const { stale } = StaleTelemetryToggleSchema.parse(req.body);
        const actor = req.user!;
        const correlationId = req.correlationId ?? 'stale-toggle';
        const targetEdges = ['E-05', 'E-06', 'E-11', 'E-12'];
        const updatedIds: string[] = [];

        for (const eid of targetEdges) {
          const edge = store.graph.getEdge(eid);
          if (!edge) continue;

          if (stale && !edge.sensorStale) {
            const nextHazard = Math.min(100, edge.hazardScore + 20);
            const updated = store.graph.updateEdgeHazard(eid, {
              hazardScore: nextHazard,
              impassable: nextHazard >= 85 || edge.bridgeStatus === BridgeStatus.WASHED_OUT,
              sensorStale: true,
              lastSensorAt: new Date(Date.now() - 17 * 60_000).toISOString(),
              hazardReason: 'DEGRADED_TELEMETRY: WS-2 silent 17m (+20 conservative penalty)',
            });
            if (updated) {
              store.queueEdgeDelta(updated);
              updatedIds.push(eid);
            }
          } else if (!stale && edge.sensorStale) {
            const restoredHazard = Math.max(12, edge.hazardScore - 20);
            const updated = store.graph.updateEdgeHazard(eid, {
              hazardScore: restoredHazard,
              impassable: restoredHazard >= 85 || edge.bridgeStatus === BridgeStatus.WASHED_OUT,
              sensorStale: false,
              lastSensorAt: new Date().toISOString(),
              hazardReason: 'WS-2 telemetry restored; nominal lowland corridor',
            });
            if (updated) {
              store.queueEdgeDelta(updated);
              updatedIds.push(eid);
            }
          }
        }

        store.audit.append({
          correlationId,
          actorId: actor.id,
          role: actor.role,
          action: stale ? 'TELEMETRY_STALE' : 'TELEMETRY_RESTORED',
          resourceId: 'WS-2',
          previousState: stale ? 'FRESH' : 'STALE',
          nextState: stale ? 'STALE_DEGRADED' : 'FRESH',
          summary: stale
            ? `WS-2 silent 17m: +20 uncertainty penalty applied to ${updatedIds.join(', ') || targetEdges.join(', ')}`
            : `WS-2 telemetry restored; conservative penalties cleared on ${updatedIds.join(', ') || targetEdges.join(', ')}`,
        });

        res.json({
          stale,
          affectedEdges: updatedIds,
        });
      } catch (err) {
        next(err);
      }
    },
  };
}
