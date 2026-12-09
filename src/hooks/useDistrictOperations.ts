import { useCallback, useEffect, useRef, useState } from 'react';
import {
  OrderState,
  type DisasterProfile,
  type OrderItemRequest,
  type ReliefOrder,
  type SeverityTier,
} from '../../shared/types/domain.ts';
import type { SessionUser } from '../../shared/types/auth.ts';
import { ApiError, apiClient, type DashboardSnapshot } from '../services/api-client.ts';
import { useTelemetryStream, type TelemetryDeltaEvent } from './useTelemetryStream.ts';
import type { DemoScenarioId } from '../components/demos/DemoScenarioLauncher.tsx';
import type { CommanderOverrideOption } from '../components/orders/OverrideModal.tsx';

export interface DistrictOperationsState {
  snapshot: DashboardSnapshot | null;
  loading: boolean;
  error: string | null;
  selectedOrderId: string | null;
  runningScenario: DemoScenarioId | null;
  runNote: string;
  resolvingTriage: boolean;
  triageNote: string;
  togglingStale: boolean;
  creatingOrder: boolean;
  orderFormError: string | null;
  overrideModalOpen: boolean;
  overrideOrder: ReliefOrder | null;
  overriding: boolean;
  overrideError: string | null;
  toast: string | null;
  showToast: (message: string) => void;
  denyAction: (actionLabel: string) => void;
  refreshSnapshot: () => Promise<void>;
  selectOrder: (orderId: string | null) => void;
  runScenario: (scenario: DemoScenarioId) => Promise<void>;
  resolveContention: () => Promise<void>;
  simulateEdgeHazard: (edgeId: string, hazardScore: number) => Promise<void>;
  toggleStale: (nextStale: boolean) => Promise<void>;
  createOrder: (payload: {
    campId: string;
    disasterProfile: DisasterProfile;
    severityTier: SeverityTier;
    items: OrderItemRequest[];
    incidentNotes: string;
  }) => Promise<void>;
  quickApproveReroute: (order: ReliefOrder) => Promise<void>;
  openOverrideModal: (order: ReliefOrder | null) => void;
  closeOverrideModal: () => void;
  submitOverride: (payload: {
    action: CommanderOverrideOption;
    orderId?: string;
    overrideReason: string;
  }) => Promise<void>;
}

export function useDistrictOperations(user: SessionUser | null): DistrictOperationsState {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);

  const [runningScenario, setRunningScenario] = useState<DemoScenarioId | null>(null);
  const [runNote, setRunNote] = useState<string>('');
  const [resolvingTriage, setResolvingTriage] = useState(false);
  const [triageNote, setTriageNote] = useState<string>('');
  const [togglingStale, setTogglingStale] = useState(false);

  const [creatingOrder, setCreatingOrder] = useState(false);
  const [orderFormError, setOrderFormError] = useState<string | null>(null);

  const [overrideModalOpen, setOverrideModalOpen] = useState(false);
  const [overrideOrder, setOverrideOrder] = useState<ReliefOrder | null>(null);
  const [overriding, setOverriding] = useState(false);
  const [overrideError, setOverrideError] = useState<string | null>(null);

  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const refreshSnapshot = useCallback(async () => {
    try {
      const data = await apiClient.getDashboard();
      setSnapshot(data);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load district command telemetry');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    void refreshSnapshot();
  }, [user, refreshSnapshot]);

  const handleDelta = useCallback(
    (delta: TelemetryDeltaEvent) => {
      setSnapshot((prev) => {
        if (!prev) return prev;
        let nextEdges = prev.edges;
        let nextFleet = prev.fleet;
        let nextOrders = prev.orders;

        if (delta.changedEdges && delta.changedEdges.length > 0) {
          const edgeMap = new Map(prev.edges.map((e) => [e.id, e]));
          for (const e of delta.changedEdges) edgeMap.set(e.id, e);
          nextEdges = Array.from(edgeMap.values());
        }

        if (delta.changedVehicles && delta.changedVehicles.length > 0) {
          const fleetMap = new Map(prev.fleet.map((v) => [v.id, v]));
          for (const v of delta.changedVehicles) fleetMap.set(v.id, v);
          nextFleet = Array.from(fleetMap.values());
        }

        if (delta.changedOrders && delta.changedOrders.length > 0) {
          const orderMap = new Map(prev.orders.map((o) => [o.id, o]));
          for (const o of delta.changedOrders) orderMap.set(o.id, o);
          nextOrders = Array.from(orderMap.values()).sort((a, b) =>
            b.createdAt.localeCompare(a.createdAt)
          );
        }

        return {
          ...prev,
          edges: nextEdges,
          fleet: nextFleet,
          orders: nextOrders,
        };
      });

      if (delta.latestBriefingId || (delta.changedOrders && delta.changedOrders.length > 0)) {
        void refreshSnapshot();
      }
    },
    [refreshSnapshot]
  );

  useTelemetryStream(Boolean(user), handleDelta);

  const denyAction = useCallback(
    (actionLabel: string) => {
      const roleName = user?.role ?? 'UNKNOWN';
      showToast(`403 Forbidden · ${roleName} cannot perform "${actionLabel}"`);
    },
    [user?.role, showToast]
  );

  const runScenario = useCallback(
    async (scenario: DemoScenarioId) => {
      setRunningScenario(scenario);
      try {
        const res = await apiClient.runDemoScenario(scenario);
        await refreshSnapshot();
        if (scenario === 'RESET_DISTRICT') {
          setSelectedOrderId(null);
          setTriageNote('');
          setRunNote('District reset to baseline monsoon telemetry.');
          showToast('Simulation reset to baseline.');
        } else {
          if (res.order) {
            setSelectedOrderId(res.order.id);
          }
          const summary =
            res.message ??
            (res.order ? `${res.order.id} transitioned to ${res.order.state}.` : `${scenario} completed.`);
          setRunNote(summary);
          showToast(summary);
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Scenario execution failed';
        setRunNote(message);
        showToast(message);
      } finally {
        setRunningScenario(null);
      }
    },
    [refreshSnapshot, showToast]
  );

  const resolveContention = useCallback(async () => {
    setResolvingTriage(true);
    try {
      const res = await apiClient.runDemoScenario('CONCURRENT_RESOURCE_CONTENTION');
      await refreshSnapshot();
      if (res.order) {
        setSelectedOrderId(res.order.id);
      }
      const msg =
        res.message ??
        'Atomic inventory mutex resolved tarpaulin contention via deterministic triage priority.';
      setTriageNote(msg);
      showToast('Atomic lock resolved tarpaulin contention.');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Contention resolution failed';
      setTriageNote(msg);
      showToast(msg);
    } finally {
      setResolvingTriage(false);
    }
  }, [refreshSnapshot, showToast]);

  const simulateEdgeHazard = useCallback(
    async (edgeId: string, hazardScore: number) => {
      try {
        const res = await apiClient.simulateEdgeHazard({ edgeId, hazardScore });
        await refreshSnapshot();
        if (res.triggeredReroutes.length > 0) {
          showToast(
            `${edgeId} H=${res.edge.hazardScore} triggered reroute evaluation for ${res.triggeredReroutes.join(', ')}.`
          );
        } else {
          showToast(`${edgeId} hazard updated to H=${res.edge.hazardScore}.`);
        }
      } catch (err: unknown) {
        if (err instanceof ApiError && err.status === 403) {
          denyAction('simulate:telemetry');
        } else {
          showToast(err instanceof Error ? err.message : 'Failed to update edge hazard');
        }
      }
    },
    [refreshSnapshot, showToast, denyAction]
  );

  const toggleStale = useCallback(
    async (nextStale: boolean) => {
      setTogglingStale(true);
      try {
        const res = await apiClient.toggleStaleTelemetry(nextStale);
        await refreshSnapshot();
        showToast(
          res.stale
            ? `WS-2 stale fallback active (+20 hazard on ${res.affectedEdges.join(', ')}).`
            : 'WS-2 telemetry restored to fresh readings.'
        );
      } catch (err: unknown) {
        if (err instanceof ApiError && err.status === 403) {
          denyAction('simulate:telemetry');
        } else {
          showToast(err instanceof Error ? err.message : 'Failed to toggle sensor telemetry');
        }
      } finally {
        setTogglingStale(false);
      }
    },
    [refreshSnapshot, showToast, denyAction]
  );

  const createOrder = useCallback(
    async (payload: {
      campId: string;
      disasterProfile: DisasterProfile;
      severityTier: SeverityTier;
      items: OrderItemRequest[];
      incidentNotes: string;
    }) => {
      setCreatingOrder(true);
      setOrderFormError(null);
      try {
        const res = await apiClient.createAndDispatchOrder(payload);
        await refreshSnapshot();
        setSelectedOrderId(res.order.id);
        showToast(`${res.order.id} → ${res.order.state}`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Unable to dispatch relief order';
        setOrderFormError(msg);
        showToast(msg);
      } finally {
        setCreatingOrder(false);
      }
    },
    [refreshSnapshot, showToast]
  );

  const quickApproveReroute = useCallback(
    async (order: ReliefOrder) => {
      try {
        await apiClient.overrideOrder(order.id, {
          action: 'ACCEPT_REROUTE',
          overrideReason: 'Commander approved AI safe detour via alert banner.',
        });
        await refreshSnapshot();
        showToast(`${order.id} detour approved and resumed.`);
      } catch (err: unknown) {
        if (err instanceof ApiError && err.status === 403) {
          denyAction('order:override');
        } else {
          showToast(err instanceof Error ? err.message : 'Failed to approve detour');
        }
      }
    },
    [refreshSnapshot, showToast, denyAction]
  );

  const openOverrideModal = useCallback((order: ReliefOrder | null) => {
    setOverrideOrder(order);
    setOverrideError(null);
    setOverrideModalOpen(true);
  }, []);

  const closeOverrideModal = useCallback(() => {
    setOverrideModalOpen(false);
    setOverrideError(null);
  }, []);

  const submitOverride = useCallback(
    async (payload: {
      action: CommanderOverrideOption;
      orderId?: string;
      overrideReason: string;
    }) => {
      setOverriding(true);
      setOverrideError(null);
      try {
        if (payload.action === 'HOLD_FLEET' || payload.action === 'RESUME_FLEET') {
          const res = await apiClient.overrideFleetHold({
            action: payload.action,
            overrideReason: payload.overrideReason,
          });
          await refreshSnapshot();
          setOverrideModalOpen(false);
          showToast(
            res.fleetHeld
              ? `Commander hold applied (${res.affectedVehicles.length} vehicle(s) held).`
              : `Commander resumed fleet (${res.affectedVehicles.length} vehicle(s)).`
          );
          return;
        }

        const orders = snapshot?.orders ?? [];
        const targetId =
          payload.orderId ??
          (payload.action === 'ACCEPT_REROUTE'
            ? orders.find((o) => o.state === OrderState.REROUTING)?.id
            : orders.find((o) => o.state === OrderState.ESCALATED)?.id);

        if (!targetId) {
          setOverrideError(
            payload.action === 'ACCEPT_REROUTE'
              ? 'No order is currently awaiting reroute approval.'
              : 'No escalated order is currently awaiting NDRF air-drop approval.'
          );
          return;
        }

        await apiClient.overrideOrder(targetId, {
          action: payload.action,
          overrideReason: payload.overrideReason,
        });
        await refreshSnapshot();
        setOverrideModalOpen(false);
        showToast(
          payload.action === 'ACCEPT_REROUTE'
            ? `Commander override accepted detour for ${targetId}.`
            : `Commander approved NDRF emergency air-drop for ${targetId}.`
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Commander override failed';
        setOverrideError(msg);
      } finally {
        setOverriding(false);
      }
    },
    [snapshot?.orders, refreshSnapshot, showToast]
  );

  return {
    snapshot,
    loading,
    error,
    selectedOrderId,
    runningScenario,
    runNote,
    resolvingTriage,
    triageNote,
    togglingStale,
    creatingOrder,
    orderFormError,
    overrideModalOpen,
    overrideOrder,
    overriding,
    overrideError,
    toast,
    showToast,
    denyAction,
    refreshSnapshot,
    selectOrder: setSelectedOrderId,
    runScenario,
    resolveContention,
    simulateEdgeHazard,
    toggleStale,
    createOrder,
    quickApproveReroute,
    openOverrideModal,
    closeOverrideModal,
    submitOverride,
  };
}
