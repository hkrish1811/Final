import type { ReliefCamp, ReliefOrder, SupplierWarehouse } from '../../../shared/types/domain.ts';
import type { HubScoreGroup } from '../../services/api-client.ts';

interface HubScoringTriageRowProps {
  latestOrder: ReliefOrder | null;
  hubScoreGroups: HubScoreGroup[];
  camps: ReliefCamp[];
  warehouses: SupplierWarehouse[];
  canResolveTriage: boolean;
  resolvingTriage: boolean;
  triageNote: string;
  onResolveContention: () => Promise<void>;
  onDenyAction: (action: string) => void;
}

function computeClientTriageDisplay(camp: ReliefCamp): number {
  const sevWeight = camp.severityTier === 'CRITICAL' ? 40 : camp.severityTier === 'HIGH' ? 25 : 12;
  const popFactor = Math.min(25, (camp.population / 2000) * 25);
  const vulnFactor = Math.min(20, camp.vulnerabilityIndex * 20);
  const hrsFactor = Math.min(15, (camp.hoursSinceLastResupply / 48) * 15);
  return Math.round((sevWeight + popFactor + vulnFactor + hrsFactor) * 10) / 10;
}

export function HubScoringTriageRow({
  latestOrder,
  hubScoreGroups,
  camps,
  warehouses,
  canResolveTriage,
  resolvingTriage,
  triageNote,
  onResolveContention,
  onDenyAction,
}: HubScoringTriageRowProps) {
  const tarpTotal = warehouses.reduce(
    (sum, wh) => sum + Math.max(0, wh.inventory.TARPAULIN_SHEETS.quantity - wh.inventory.TARPAULIN_SHEETS.reserved),
    0
  );

  // Pick the two contending camps matching Scenario 4 (CAMP-2 vs CAMP-6)
  const campA = camps.find((c) => c.id === 'CAMP-2') ?? camps[0];
  const campB = camps.find((c) => c.id === 'CAMP-6') ?? camps[1];
  const contenders = [campA, campB]
    .filter((c): c is ReliefCamp => Boolean(c))
    .map((camp) => ({ camp, score: computeClientTriageDisplay(camp) }));
  const maxScore = Math.max(1, ...contenders.map((c) => c.score));
  const winnerId = contenders.slice().sort((a, b) => b.score - a.score)[0]?.camp.id;

  return (
    <div className="flex flex-wrap gap-5">
      {/* Left Tile: Hub Scoring Breakdown */}
      <section className="tile flex-[2_1_420px]" aria-labelledby="alloc-h">
        <h2 id="alloc-h" className="h2-label">
          Hub scoring · S = .40 Coverage + .25 Proximity + .20 Reliability + .15 ColdChain
        </h2>

        {hubScoreGroups.length === 0 ? (
          <div className="font-mono text-[13px] text-[#9FB0C3]">
            Run a scenario or submit an order to see how hubs are ranked.
          </div>
        ) : (
          <div>
            {hubScoreGroups.map((group) => (
              <div key={group.sku} className="mb-3.5">
                <div className="mb-1.5 font-mono text-[13px] font-semibold text-[#EAF1F8]">
                  {group.sku.replace(/_/g, ' ')} · requested {group.requestedQty.toLocaleString()}
                </div>
                {group.rows.map((row) => {
                  const pct = `${Math.max(4, Math.min(100, Math.round(row.totalScore * 100)))}%`;
                  const isSelected = row.allocatedQty > 0;
                  const statusLabel = isSelected
                    ? `take ${row.allocatedQty}`
                    : row.rejectedReason?.includes('cold-chain')
                      ? 'no cold chain'
                      : row.rejectedReason?.includes('0 unreserved')
                        ? 'no stock'
                        : 'standby';

                  return (
                    <div key={row.warehouseId} className="mb-1.5 flex items-center gap-2.5">
                      <div
                        className={`w-[72px] shrink-0 font-mono text-xs ${
                          isSelected ? 'text-[#EAF1F8]' : 'text-[#9FB0C3]'
                        }`}
                      >
                        {row.warehouseId}
                      </div>
                      <div className="h-3.5 flex-1 overflow-hidden rounded-[7px] border border-[#26364A] bg-[#0A1420]">
                        <div
                          className="h-3.5 transition-[width] duration-300"
                          style={{
                            width: pct,
                            backgroundColor: isSelected ? '#C6FF4A' : '#5A7089',
                          }}
                        />
                      </div>
                      <div
                        className={`w-[165px] shrink-0 font-mono text-xs tabular-nums ${
                          isSelected ? 'text-[#EAF1F8]' : 'text-[#9FB0C3]'
                        }`}
                      >
                        S={row.totalScore.toFixed(2)} · {statusLabel}
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}

            {latestOrder && latestOrder.subDispatches.length > 0 && (
              <div className="mt-2">
                {latestOrder.subDispatches.map((leg) => (
                  <div
                    key={leg.subDispatchId}
                    className="border-t border-[#26364A] py-2 font-mono text-xs text-[#C9D6E3]"
                  >
                    <span className="font-semibold text-[#C6FF4A]">{leg.warehouseId}</span> →{' '}
                    {leg.vehicleCallsign} ·{' '}
                    {leg.items.map((i) => `${i.quantity} ${i.sku.replace(/_/g, ' ').toLowerCase()}`).join(' + ')}{' '}
                    · {leg.distanceKm} km · ETA {leg.estimatedEtaMin} min · peak H {leg.maxEdgeHazard}
                    {leg.coldChainEnforced ? ' · 2–8°C' : ''}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Right Tile: Tarpaulin Contention Priority Triage */}
      <section className="tile flex-[1_1_300px]" aria-labelledby="tri-h">
        <h2 id="tri-h" className="h2-label">
          Tarpaulin contention · triage score
        </h2>

        <div className="mb-2.5 font-mono text-xs text-[#9FB0C3]">
          Two camps request the last <span className="tabular-nums text-[#EAF1F8]">{tarpTotal}</span>{' '}
          tarpaulins.
        </div>

        {contenders.map(({ camp, score }) => {
          const pct = `${Math.round((score / maxScore) * 100)}%`;
          const isWinner = camp.id === winnerId;
          return (
            <div key={camp.id} className="mb-2.5">
              <div className="flex justify-between font-display text-[13px] font-semibold text-[#EAF1F8]">
                <span>{camp.name}</span>
                <span className="font-mono tabular-nums">{score.toFixed(1)}</span>
              </div>
              <div className="my-1.5 h-3 overflow-hidden rounded-[6px] border border-[#26364A] bg-[#0A1420]">
                <div
                  className="h-3"
                  style={{
                    width: pct,
                    backgroundColor: isWinner ? '#C6FF4A' : '#B794FF',
                  }}
                />
              </div>
              <div className="font-mono text-[11px] text-[#9FB0C3]">
                pop {camp.population.toLocaleString()} · vuln {camp.vulnerabilityIndex} ·{' '}
                {camp.hoursSinceLastResupply}h since resupply · {camp.severityTier}
              </div>
            </div>
          );
        })}

        <button
          type="button"
          aria-disabled={resolvingTriage}
          onClick={() => {
            if (!canResolveTriage) {
              onDenyAction('order:create');
              return;
            }
            if (resolvingTriage) return;
            void onResolveContention();
          }}
          className="btn mt-1"
        >
          {resolvingTriage ? 'Resolving lock…' : 'Resolve under atomic lock'}
        </button>

        {triageNote && (
          <div className="mt-2 font-mono text-xs text-[#C9D6E3]">{triageNote}</div>
        )}
      </section>
    </div>
  );
}
