import { lazy, Suspense, useCallback, useState } from 'react';
import { hasPermission, type Role } from '../shared/types/auth.ts';
import { useAuth } from './hooks/useAuth.ts';
import { useDistrictOperations } from './hooks/useDistrictOperations.ts';
import { AppShell } from './components/layout/AppShell.tsx';
import type { NavTab } from './components/layout/TopBar.tsx';
import { HazardBanner } from './components/telemetry/HazardBanner.tsx';
import { AgentBriefingPanel } from './components/assistant/AgentBriefingPanel.tsx';
import { ErrorBoundary } from './components/common/ErrorBoundary.tsx';
import { OverrideModal } from './components/orders/OverrideModal.tsx';

const CommandDashboard = lazy(() => import('./pages/CommandDashboard.tsx'));
const InventoryHub = lazy(() => import('./pages/InventoryHub.tsx'));
const AuditLogsPage = lazy(() => import('./pages/AuditLogsPage.tsx'));

export default function App() {
  const { user, personas, loading, switching, error, switchRole } = useAuth();
  const [activeTab, setActiveTab] = useState<NavTab>('command');
  const ops = useDistrictOperations(user);

  const handleSwitchRole = useCallback(
    (role: Role) => {
      void switchRole(role).then(() => {
        ops.showToast(`Switched active role to ${role}`);
      });
    },
    [switchRole, ops]
  );

  const canCommanderOverride = user ? hasPermission(user.role, 'order:override') : false;
  const degradedTelemetry = Boolean(
    ops.snapshot?.edges.some((edge) => edge.sensorStale)
  );

  return (
    <>
      <AppShell
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        user={user}
        personas={personas}
        switchingRole={switching}
        onSwitchRole={handleSwitchRole}
        toast={ops.toast}
        alertBanner={
          ops.snapshot ? (
            <HazardBanner
              orders={ops.snapshot.orders}
              canCommanderOverride={canCommanderOverride}
              onQuickApproveReroute={ops.quickApproveReroute}
              onOpenOverrideModal={ops.openOverrideModal}
              onDenyAction={ops.denyAction}
            />
          ) : null
        }
        sidebar={
          <AgentBriefingPanel
            briefings={ops.snapshot?.briefings ?? []}
            recentTraces={ops.snapshot?.recentTraces ?? []}
            degradedTelemetry={degradedTelemetry}
          />
        }
      >
        {loading ? (
          <section className="tile" aria-busy="true">
            <div className="font-mono text-sm text-[#9FB0C3]">
              Establishing secure DEOC operator session…
            </div>
          </section>
        ) : error || !user ? (
          <section className="tile !border-[#FF5C7A] !bg-[#2A0A12]" role="alert">
            <div className="font-display text-lg font-bold text-[#FFB3C0]">
              Session Initialization Error
            </div>
            <div className="mt-1 font-mono text-xs text-[#EAF1F8]">
              {error ?? 'Unable to initialize operator role.'}
            </div>
          </section>
        ) : (
          <ErrorBoundary fallbackTitle="Workspace Module Interrupted">
            <Suspense
              fallback={
                <section className="tile" aria-busy="true">
                  <div className="font-mono text-xs text-[#9FB0C3]">
                    Loading workspace module…
                  </div>
                </section>
              }
            >
              {activeTab === 'command' && <CommandDashboard user={user} ops={ops} />}
              {activeTab === 'inventory' && (
                <InventoryHub
                  user={user}
                  onInventoryChanged={ops.refreshSnapshot}
                  onShowToast={ops.showToast}
                />
              )}
              {activeTab === 'audit' && (
                <AuditLogsPage user={user} onShowToast={ops.showToast} />
              )}
            </Suspense>
          </ErrorBoundary>
        )}
      </AppShell>

      <OverrideModal
        order={ops.overrideOrder}
        open={ops.overrideModalOpen}
        submitting={ops.overriding}
        error={ops.overrideError}
        onClose={ops.closeOverrideModal}
        onSubmit={ops.submitOverride}
      />
    </>
  );
}
