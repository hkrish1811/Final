import { useEffect, useState } from 'react';
import { OrderState, type ReliefOrder } from '../../../shared/types/domain.ts';

interface HazardBannerProps {
  orders: ReliefOrder[];
  canCommanderOverride: boolean;
  onQuickApproveReroute: (order: ReliefOrder) => Promise<void>;
  onOpenOverrideModal: (order: ReliefOrder | null) => void;
  onDenyAction: (actionLabel: string) => void;
}

export function HazardBanner({
  orders,
  canCommanderOverride,
  onQuickApproveReroute,
  onOpenOverrideModal,
  onDenyAction,
}: HazardBannerProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set());
  const [approvingId, setApprovingId] = useState<string | null>(null);

  const reroutingOrder = orders.find(
    (o) => o.state === OrderState.REROUTING && o.rerouteProposal && !dismissedIds.has(o.id)
  );
  const escalatedOrder = orders.find(
    (o) => o.state === OrderState.ESCALATED && o.escalation && !dismissedIds.has(o.id)
  );

  const activeAlertOrder = reroutingOrder ?? escalatedOrder ?? null;
  const isTimed = Boolean(reroutingOrder?.rerouteProposal);

  useEffect(() => {
    if (!isTimed) return;
    const interval = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [isTimed]);

  const remainingSec = reroutingOrder?.rerouteProposal
    ? Math.max(0, Math.ceil((Date.parse(reroutingOrder.rerouteProposal.autoAcceptDeadlineIso) - nowMs) / 1000))
    : 0;
  const progressPct = `${Math.min(100, Math.max(0, Math.round((remainingSec / 30) * 100)))}%`;

  const alertTitle = reroutingOrder?.rerouteProposal
    ? `REROUTE · ${reroutingOrder.id} · ${reroutingOrder.rerouteProposal.triggeredByEdgeId} impassable`
    : escalatedOrder?.escalation
      ? `ESCALATED · ${escalatedOrder.escalation.code}`
      : '';

  const alertText = reroutingOrder?.rerouteProposal
    ? `Convoy is holding position. Safe detour found: +${reroutingOrder.rerouteProposal.detourDeltaKm} km, ETA ${reroutingOrder.rerouteProposal.newEtaMin} min via ${reroutingOrder.rerouteProposal.proposedRouteNodeIds.join(' › ')}.`
    : escalatedOrder?.escalation
      ? `${escalatedOrder.id}: ${escalatedOrder.escalation.reason}. NDRF ${escalatedOrder.escalation.stagingMode.replace(/_/g, ' ')} staging computed (${escalatedOrder.escalation.stagingCoord.label}).`
      : '';

  return (
    <div role="alert" aria-live="assertive" aria-atomic="true">
      {activeAlertOrder && (
        <div className="mx-4 mt-5 flex flex-wrap items-center gap-4 rounded-[18px] border-2 border-[#FFD6DD] bg-[#FF5C7A] px-5 py-4 text-[#1B0007] sm:mx-7">
          <svg
            width="40"
            height="40"
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="shrink-0"
          >
            <path d="M12 3 2 20h20z" fill="#1B0007" />
            <path
              d="M12 9v5M12 17v.5"
              stroke="#FF5C7A"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>

          <div className="min-w-0 flex-[1_1_320px]">
            <div className="font-display text-xl font-bold leading-snug">{alertTitle}</div>
            <div className="font-display text-[15px] font-medium">{alertText}</div>
          </div>

          {isTimed && (
            <div className="min-w-[150px]">
              <div className="font-mono text-[13px] font-semibold tabular-nums">
                AUTO-ACCEPT IN {remainingSec}s
              </div>
              <div className="mt-1.5 h-2 rounded-[6px] bg-[#8A1230]">
                <div
                  className="h-2 rounded-[6px] bg-[#1B0007] transition-[width] duration-300"
                  style={{ width: progressPct }}
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {isTimed && reroutingOrder && (
              <button
                type="button"
                aria-disabled={!canCommanderOverride || approvingId === reroutingOrder.id}
                onClick={() => {
                  if (!canCommanderOverride) {
                    onDenyAction('approve:reroute');
                    return;
                  }
                  setApprovingId(reroutingOrder.id);
                  void onQuickApproveReroute(reroutingOrder).finally(() => setApprovingId(null));
                }}
                className="btn !border-[#1B0007] !bg-[#1B0007] !text-[#FFE3E8] hover:!bg-[#330812]"
              >
                {approvingId === reroutingOrder.id ? 'Approving…' : 'Approve detour now'}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                if (!canCommanderOverride) {
                  onDenyAction('override');
                  return;
                }
                onOpenOverrideModal(activeAlertOrder);
              }}
              className="btn !border-[#1B0007] !bg-[#FFE3E8] !text-[#1B0007] hover:!bg-white"
            >
              Override…
            </button>

            <button
              type="button"
              aria-label="Dismiss alert"
              onClick={() =>
                setDismissedIds((prev) => {
                  const next = new Set(prev);
                  next.add(activeAlertOrder.id);
                  return next;
                })
              }
              className="btn !border-[#1B0007] !bg-transparent !text-[#1B0007] hover:!bg-[#1B0007]/10"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
