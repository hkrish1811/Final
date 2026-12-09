import { useCallback, useEffect, useState } from 'react';
import type { SkuCode, SupplierWarehouse } from '../../shared/types/domain.ts';
import { hasPermission, type SessionUser } from '../../shared/types/auth.ts';
import { ApiError, apiClient } from '../services/api-client.ts';

interface InventoryHubProps {
  user: SessionUser;
  onInventoryChanged: () => Promise<void>;
  onShowToast: (message: string) => void;
}

const TRACKED_SKUS: ReadonlyArray<{ sku: SkuCode; label: string; step: number }> = [
  { sku: 'WATER_PURIFICATION_KITS', label: 'Water kits', step: 50 },
  { sku: 'DRY_RATION_PACKS', label: 'Dry rations', step: 50 },
  { sku: 'INSULIN_VIALS', label: 'Insulin vials', step: 10 },
  { sku: 'TARPAULIN_SHEETS', label: 'Tarpaulins', step: 50 },
];

export default function InventoryHub({
  user,
  onInventoryChanged,
  onShowToast,
}: InventoryHubProps) {
  const [warehouses, setWarehouses] = useState<SupplierWarehouse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatingCell, setUpdatingCell] = useState<string | null>(null);

  const canWrite = hasPermission(user.role, 'inventory:mutate');

  const fetchInventory = useCallback(async () => {
    try {
      const res = await apiClient.getInventory();
      setWarehouses(res.warehouses);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load warehouse stock');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchInventory();
  }, [fetchInventory]);

  const handleAdjust = async (wh: SupplierWarehouse, sku: SkuCode, delta: number) => {
    const cellKey = `${wh.id}:${sku}`;
    setUpdatingCell(cellKey);
    const currentQty = wh.inventory[sku].quantity;
    const nextQty = Math.max(0, currentQty + delta);

    try {
      // Send directly to the backend even for read-only roles so the server logs RBAC_DENIED on 403
      const res = await apiClient.updateInventory(wh.id, {
        sku,
        quantity: nextQty,
        reason: `${delta > 0 ? 'Restock' : 'Depletion'} adjustment (${delta > 0 ? '+' : ''}${delta}) via Inventory Hub`,
      });
      setWarehouses((prev) => prev.map((w) => (w.id === res.warehouse.id ? res.warehouse : w)));
      await onInventoryChanged();
      onShowToast(`${wh.id} ${sku.replace(/_/g, ' ').toLowerCase()} → ${nextQty}`);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 403) {
        onShowToast(`403 Forbidden · ${user.role} cannot adjust stock (logged in audit trail)`);
      } else {
        onShowToast(err instanceof Error ? err.message : 'Failed to adjust inventory');
      }
    } finally {
      setUpdatingCell(null);
    }
  };

  const invNote = canWrite
    ? `Active role ${user.role} has stock write permissions. Adjustments update hub scoring immediately.`
    : `Read-only for ${user.role}. Attempting a stock change triggers a logged 403 Forbidden RBAC denial.`;

  return (
    <section className="tile" aria-labelledby="inv-h">
      <h2 id="inv-h" className="h2-label">
        Regional warehouse stock
      </h2>

      <div className="mb-3 font-mono text-xs text-[#C9D6E3]">{invNote}</div>

      {error && (
        <div
          role="alert"
          className="mb-3 rounded-[12px] border border-[#FF5C7A] bg-[#2A0A12] px-4 py-3 font-mono text-xs text-[#FFB3C0]"
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="font-mono text-xs text-[#9FB0C3]">Loading warehouse ledgers…</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="tbl">
            <thead>
              <tr>
                <th scope="col" className="!px-1.5">Hub</th>
                <th scope="col" className="!px-1.5">Cold chain</th>
                {TRACKED_SKUS.map((col) => (
                  <th key={col.sku} scope="col" className="!px-1">
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {warehouses.map((wh) => (
                <tr key={wh.id}>
                  <th scope="row" className="!px-1.5 whitespace-nowrap text-[#EAF1F8]">
                    <div>{wh.id}</div>
                    <div className="max-w-[90px] truncate text-[11px] font-normal text-[#9FB0C3]">
                      {wh.name.split(' ')[0]}
                    </div>
                  </th>
                  <td className="!px-1.5 whitespace-nowrap text-xs">
                    <span className={wh.coldChainCapable ? 'font-semibold text-[#7FD3F3]' : 'text-[#9FB0C3]'}>
                      {wh.coldChainCapable ? 'Yes · 2–8°C' : 'No'}
                    </span>
                  </td>
                  {TRACKED_SKUS.map((col) => {
                    const entry = wh.inventory[col.sku];
                    const cellKey = `${wh.id}:${col.sku}`;
                    const busy = updatingCell === cellKey;
                    const available = Math.max(0, entry.quantity - entry.reserved);
                    return (
                      <td key={col.sku} className="!px-1">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={busy}
                            aria-disabled={!canWrite || busy}
                            aria-label={`Decrease ${col.label} at ${wh.name} by ${col.step}`}
                            onClick={() => void handleAdjust(wh, col.sku, -col.step)}
                            className="btn !min-h-[44px] !w-[44px] !min-w-[44px] !p-0"
                          >
                            −
                          </button>
                          <div className="min-w-[40px] text-center">
                            <div className="text-sm font-semibold tabular-nums text-[#EAF1F8]">
                              {entry.quantity}
                            </div>
                            {entry.reserved > 0 && (
                              <div className="text-[10px] text-[#FFB703]">
                                {available} free
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            aria-disabled={!canWrite || busy}
                            aria-label={`Increase ${col.label} at ${wh.name} by ${col.step}`}
                            onClick={() => void handleAdjust(wh, col.sku, col.step)}
                            className="btn !min-h-[44px] !w-[44px] !min-w-[44px] !p-0"
                          >
                            +
                          </button>
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
