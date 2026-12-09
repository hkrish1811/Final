import { useMemo } from 'react';
import { OrderState } from '../../shared/types/domain.ts';
import { hasPermission, type SessionUser } from '../../shared/types/auth.ts';
import type { DistrictOperationsState } from '../hooks/useDistrictOperations.ts';
import { DistrictNetworkMap } from '../components/map/DistrictNetworkMap.tsx';
import { DemoScenarioLauncher } from '../components/demos/DemoScenarioLauncher.tsx';
import { OrderStateMachinePanel } from '../components/orders/OrderStateMachinePanel.tsx';
import { HubScoringTriageRow } from '../components/orders/HubScoringTriageRow.tsx';
import { SensorFleetRow } from '../components/telemetry/SensorFleetRow.tsx';
import { OrderForm } from '../components/orders/OrderForm.tsx';

interface CommandDashboardProps {
  user: SessionUser;
  ops: DistrictOperationsState;
}

export default function CommandDashboard({ user, ops }: CommandDashboardProps) {
  const { snapshot, loading, error } = ops;

  const canCreateOrder = hasPermission(user.role, 'order:create');
  const canSimulate = hasPermission(user.role, 'simulation:run');

  const kpis = useMemo(() => {
    if (!snapshot) {
      return {
        activeOrders: 0,
        orderNote: 'Standing by',
        unitsOnHand: 0,
        unitsNote: '4 hubs · cold chain on WH-B, WH-C',
        fleetAvailable: 0,
        fleetTotal: 8,
        fleetNote: '0 en route',
        impassableEdges: 0,
        totalEdges: 42,
        impassableNote: 'All corridors open',
        staleCount: 0,
      };
    }

    const activeOrders = snapshot.orders.filter(
      (o) => o.state !== OrderState.DELIVERED && o.state !== OrderState.ESCALATED
    ).length;
    const latestOrder = snapshot.orders[0] ?? null;
    const orderNote = latestOrder
      ? `${latestOrder.id} · ${latestOrder.state}`
      : 'No active orders';

    let unitsOnHand = 0;
    for (const wh of snapshot.warehouses) {
      for (const item of Object.values(wh.inventory)) {
        unitsOnHand += Math.max(0, item.quantity - item.reserved);
      }
    }

    const fleetAvailable = snapshot.fleet.filter((v) => v.status === 'IDLE').length;
    const fleetEnRoute = snapshot.fleet.filter((v) => v.status !== 'IDLE').length;
    const fleetNote = snapshot.fleetHeld
      ? 'FLEET HELD BY COMMANDER'
      : `${fleetEnRoute} en route`;

    const impassableEdges = snapshot.edges.filter((e) => e.impassable).length;
    const cautionEdges = snapshot.edges.filter(
      (e) => !e.impassable && (e.hazardScore >= 40 || e.sensorStale)
    ).length;
    const staleCount = snapshot.edges.filter((e) => e.sensorStale).length;

    return {
      activeOrders,
      orderNote,
      unitsOnHand,
      unitsNote: `${snapshot.warehouses.length} hubs · cold chain on WH-B, WH-C`,
      fleetAvailable,
      fleetTotal: snapshot.fleet.length,
      fleetNote,
      impassableEdges,
      totalEdges: snapshot.edges.length,
      impassableNote:
        impassableEdges > 0
          ? `${cautionEdges} caution · ${staleCount} stale`
          : `${cautionEdges} caution corridors`,
      staleCount,
    };
  }, [snapshot]);

  const focusedOrder = useMemo(() => {
    if (!snapshot || snapshot.orders.length === 0) return null;
    if (ops.selectedOrderId) {
      const match = snapshot.orders.find((o) => o.id === ops.selectedOrderId);
      if (match) return match;
    }
    return snapshot.orders[0] ?? null;
  }, [snapshot, ops.selectedOrderId]);

  if (loading && !snapshot) {
    return (
      <section className="tile" aria-busy="true">
        <div className="font-mono text-sm text-[#9FB0C3]">
          Loading Nilgiri Ghat DEOC command telemetry…
        </div>
      </section>
    );
  }

  if (error && !snapshot) {
    return (
      <section className="tile !border-[#FF5C7A] !bg-[#2A0A12]" role="alert">
        <div className="font-display text-lg font-bold text-[#FFB3C0]">
          Telemetry Initialization Error
        </div>
        <div className="mt-1 font-mono text-xs text-[#EAF1F8]">{error}</div>
      </section>
    );
  }

  if (!snapshot) return null;

  return (
    <>
      {/* 4 Vibrant Bento KPI Tiles */}
      <section aria-label="Key indicators" className="flex flex-wrap gap-4">
        <div className="flex-[1_1_200px] rounded-[18px] bg-[#4CC9F0] p-[18px] text-[#04141C]">
          <div className="font-display text-xs font-semibold tracking-[0.1em]">ACTIVE ORDERS</div>
          <div className="font-mono text-[44px] font-semibold leading-[1.1] tabular-nums">
            {kpis.activeOrders}
          </div>
          <div className="text-[13px] font-medium">{kpis.orderNote}</div>
        </div>

        <div className="flex-[1_1_200px] rounded-[18px] bg-[#FFB703] p-[18px] text-[#1A1200]">
          <div className="font-display text-xs font-semibold tracking-[0.1em]">
            RELIEF UNITS ON HAND
          </div>
          <div className="font-mono text-[44px] font-semibold leading-[1.1] tabular-nums">
            {kpis.unitsOnHand.toLocaleString()}
          </div>
          <div className="text-[13px] font-medium">{kpis.unitsNote}</div>
        </div>

        <div className="flex-[1_1_200px] rounded-[18px] bg-[#B794FF] p-[18px] text-[#12062B]">
          <div className="font-display text-xs font-semibold tracking-[0.1em]">FLEET AVAILABLE</div>
          <div className="font-mono text-[44px] font-semibold leading-[1.1] tabular-nums">
            {kpis.fleetAvailable}
            <span className="text-[22px]"> / {kpis.fleetTotal}</span>
          </div>
          <div className="text-[13px] font-medium">{kpis.fleetNote}</div>
        </div>

        <div className="flex-[1_1_200px] rounded-[18px] bg-[#FF5C7A] p-[18px] text-[#1B0007]">
          <div className="font-display text-xs font-semibold tracking-[0.1em]">
            IMPASSABLE EDGES
          </div>
          <div className="font-mono text-[44px] font-semibold leading-[1.1] tabular-nums">
            {kpis.impassableEdges}
            <span className="text-[22px]"> / {kpis.totalEdges}</span>
          </div>
          <div className="text-[13px] font-medium">{kpis.impassableNote}</div>
        </div>
      </section>

      {/* Road Network Map + Data Table Twin + Weather Radar + Edge Hazard Slider */}
      <DistrictNetworkMap
        nodes={snapshot.nodes}
        edges={snapshot.edges}
        fleet={snapshot.fleet}
        orders={snapshot.orders}
        selectedOrderId={ops.selectedOrderId}
        canSimulateHazard={canSimulate}
        onSimulateEdgeHazard={ops.simulateEdgeHazard}
        onDenySimulate={() => ops.denyAction('simulate:telemetry')}
      />

      {/* Scenarios + Order State Machine Row */}
      <div className="flex flex-wrap gap-5">
        <DemoScenarioLauncher
          canRunSimulations={canCreateOrder}
          runningScenario={ops.runningScenario}
          runNote={ops.runNote}
          onRunScenario={ops.runScenario}
          onDenyAction={ops.denyAction}
        />

        <OrderStateMachinePanel order={focusedOrder} />
      </div>

      {/* Hub Scoring + Tarpaulin Contention Triage Row */}
      <HubScoringTriageRow
        latestOrder={focusedOrder}
        hubScoreGroups={snapshot.latestHubScores}
        camps={snapshot.camps}
        warehouses={snapshot.warehouses}
        canResolveTriage={canCreateOrder}
        resolvingTriage={ops.resolvingTriage}
        triageNote={ops.triageNote}
        onResolveContention={ops.resolveContention}
        onDenyAction={ops.denyAction}
      />

      {/* Sensor Stations + Fleet Telemetry Row */}
      <SensorFleetRow
        fleet={snapshot.fleet}
        staleCount={kpis.staleCount}
        canSimulateTelemetry={canSimulate}
        togglingStale={ops.togglingStale}
        onToggleStale={ops.toggleStale}
        onDenyAction={ops.denyAction}
      />

      {/* Create Relief Order · Auto-Dispatch */}
      <OrderForm
        camps={snapshot.camps}
        canCreateOrder={canCreateOrder}
        submitting={ops.creatingOrder}
        error={ops.orderFormError}
        onSubmitOrder={ops.createOrder}
        onDenyAction={ops.denyAction}
      />
    </>
  );
}
