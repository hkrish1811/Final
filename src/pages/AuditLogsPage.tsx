import { useCallback, useEffect, useState } from 'react';
import type { AuditRecord, SlaMetrics } from '../../shared/types/domain.ts';
import { hasPermission, type SessionUser } from '../../shared/types/auth.ts';
import { useDebouncedValue } from '../hooks/useDebouncedValue.ts';
import { ApiError, apiClient } from '../services/api-client.ts';
import { downloadAuditCsv, downloadAuditPdf } from '../utils/audit-export.ts';

interface AuditLogsPageProps {
  user: SessionUser;
  onShowToast: (message: string) => void;
}

export default function AuditLogsPage({ user, onShowToast }: AuditLogsPageProps) {
  const [records, setRecords] = useState<AuditRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [slaMetrics, setSlaMetrics] = useState<SlaMetrics | null>(null);
  const [matchedTraceCount, setMatchedTraceCount] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [deniedByServer, setDeniedByServer] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<'csv' | 'pdf' | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 250);

  const canReadAudit = hasPermission(user.role, 'audit:read');

  const fetchLogs = useCallback(
    async (cursor?: string, append = false) => {
      try {
        if (append) setLoadingMore(true);
        else setLoading(true);
        setDeniedByServer(false);

        const auditRes = await apiClient.getAuditLogs({
          limit: 25,
          ...(cursor ? { cursor } : {}),
          ...(debouncedSearch ? { search: debouncedSearch } : {}),
        });

        setRecords((prev) => (append ? [...prev, ...auditRes.items] : auditRes.items));
        setNextCursor(auditRes.nextCursor);
        setTotal(auditRes.total);

        if (!append) {
          const exportPreview = await apiClient.getAuditExportData(debouncedSearch);
          setSlaMetrics(exportPreview.slaMetrics);
          setMatchedTraceCount(exportPreview.decisionTraces.length);
        }
        setError(null);
      } catch (err: unknown) {
        if (err instanceof ApiError && err.status === 403) {
          setDeniedByServer(true);
          setRecords([]);
          setSlaMetrics(null);
          setError(null);
        } else {
          setError(err instanceof Error ? err.message : 'Unable to retrieve audit log stream');
        }
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [debouncedSearch, user.role]
  );

  useEffect(() => {
    void fetchLogs(undefined, false);
  }, [fetchLogs]);

  const handleExport = useCallback(
    async (format: 'csv' | 'pdf') => {
      if (!canReadAudit || exportingFormat) return;
      setExportingFormat(format);
      setExportNotice(null);
      setError(null);
      try {
        const bundle = await apiClient.getAuditExportData(debouncedSearch);
        setSlaMetrics(bundle.slaMetrics);
        setMatchedTraceCount(bundle.decisionTraces.length);
        const filename =
          format === 'csv' ? downloadAuditCsv(bundle) : await downloadAuditPdf(bundle);
        const msg = `Downloaded ${filename} (${bundle.auditLogs.length} audit logs, ${bundle.decisionTraces.length} decision traces, SLA metrics).`;
        setExportNotice(msg);
        onShowToast(msg);
      } catch (err: unknown) {
        setError(
          err instanceof Error
            ? err.message
            : `Failed to compile ${format.toUpperCase()} compliance report`
        );
      } finally {
        setExportingFormat(null);
      }
    },
    [canReadAudit, debouncedSearch, exportingFormat, onShowToast]
  );

  const isDenied = deniedByServer || !canReadAudit;

  return (
    <section className="tile" aria-labelledby="aud-h">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="aud-h" className="h2-label !mb-0">
          Immutable decision &amp; security audit trail
        </h2>

        {!isDenied && (
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="audit-search" className="sr-only">
              Search audit records by action, resource ID, role, or SHA-256 hash
            </label>
            <input
              id="audit-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter action, order ID, hash…"
              className="fld !w-[230px]"
            />

            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={() => void handleExport('csv')}
              className="btn whitespace-nowrap"
            >
              {exportingFormat === 'csv' ? 'Compiling CSV…' : 'Export CSV'}
            </button>

            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={() => void handleExport('pdf')}
              className="btn whitespace-nowrap !border-[#FFD166] !bg-[#FFD166] !text-[#1A1200] hover:!bg-[#FFE08A]"
            >
              {exportingFormat === 'pdf' ? 'Building PDF…' : 'Export PDF Report'}
            </button>
          </div>
        )}
      </div>

      {isDenied ? (
        <div className="rounded-[14px] border-2 border-[#FF5C7A] bg-[#2A0A12] p-[18px]">
          <div className="font-display text-lg font-bold text-[#FFB3C0]">403 · Forbidden</div>
          <div className="mt-1.5 font-mono text-[13px] text-[#EAF1F8]">
            Role {user.role} cannot read audit logs. Switch to COMMANDER or AUDITOR. This denial
            was itself logged.
          </div>
        </div>
      ) : (
        <>
          <div className="mb-3 font-mono text-xs text-[#9FB0C3]">
            {total} records · {matchedTraceCount} decision traces · append-only · read-only for{' '}
            {user.role}
          </div>

          {slaMetrics && (
            <div
              aria-label="Operational SLA compliance metrics"
              className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4"
            >
              <div className="rounded-[14px] border border-[#26364A] bg-[#0A1420] p-3">
                <div className="font-display text-[11px] font-semibold tracking-wider text-[#9FB0C3] uppercase">
                  Fulfillment SLA
                </div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#C6FF4A]">
                  {slaMetrics.fulfillmentRatePct}%
                </div>
                <div className="font-mono text-[11px] text-[#9FB0C3]">
                  {slaMetrics.dispatchedOrders + slaMetrics.deliveredOrders}/{slaMetrics.totalOrders}{' '}
                  active · {slaMetrics.escalatedOrders} esc
                </div>
              </div>

              <div className="rounded-[14px] border border-[#26364A] bg-[#0A1420] p-3">
                <div className="font-display text-[11px] font-semibold tracking-wider text-[#9FB0C3] uppercase">
                  Avg Convoy ETA
                </div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#4CC9F0]">
                  {slaMetrics.avgEstimatedEtaMin} min
                </div>
                <div className="font-mono text-[11px] text-[#9FB0C3]">
                  {slaMetrics.reroutingOrders} active reroutes
                </div>
              </div>

              <div className="rounded-[14px] border border-[#26364A] bg-[#0A1420] p-3">
                <div className="font-display text-[11px] font-semibold tracking-wider text-[#9FB0C3] uppercase">
                  Hazard Corridors
                </div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#FFB703]">
                  {slaMetrics.impassableCorridors} blocked
                </div>
                <div className="font-mono text-[11px] text-[#9FB0C3]">
                  {slaMetrics.degradedTelemetryEdges} degraded (+20 risk)
                </div>
              </div>

              <div className="rounded-[14px] border border-[#26364A] bg-[#0A1420] p-3">
                <div className="font-display text-[11px] font-semibold tracking-wider text-[#9FB0C3] uppercase">
                  Engine &amp; RBAC
                </div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#D9B8FF]">
                  {slaMetrics.routeCacheHitRatePct}% cache
                </div>
                <div className="font-mono text-[11px] text-[#9FB0C3]">
                  {slaMetrics.rbacDenials} 403 denials logged
                </div>
              </div>
            </div>
          )}

          {exportNotice && (
            <output
              aria-live="polite"
              className="mb-3 block rounded-[12px] border border-[#C6FF4A]/40 bg-[#10200A] px-3.5 py-2.5 font-mono text-xs text-[#C6FF4A]"
            >
              {exportNotice}
            </output>
          )}

          {error && (
            <div
              role="alert"
              className="mb-3 rounded-[12px] border border-[#FF5C7A] bg-[#2A0A12] px-3.5 py-2.5 font-mono text-xs text-[#FFB3C0]"
            >
              {error}
            </div>
          )}

          {loading ? (
            <div className="font-mono text-xs text-[#9FB0C3]">Loading audit ledger…</div>
          ) : records.length === 0 ? (
            <div className="font-mono text-xs text-[#9FB0C3]">
              No audit records match your filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="tbl">
                <caption className="sr-only">
                  Immutable DEOC audit ledger with correlation IDs, actor roles, state transitions, and SHA-256 decision trace hashes
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">Correlation</th>
                    <th scope="col">Actor</th>
                    <th scope="col">Action</th>
                    <th scope="col">Resource</th>
                    <th scope="col">State change</th>
                    <th scope="col">Trace hash</th>
                  </tr>
                </thead>
                <tbody>
                  {records.map((rec) => {
                    const actionColor = rec.action.includes('DENIED') || rec.action.includes('ESCALATED')
                      ? 'text-[#FF5C7A]'
                      : rec.action.includes('OVERRIDE') || rec.action.includes('REROUTE')
                        ? 'text-[#FFD166]'
                        : 'text-[#4CC9F0]';
                    return (
                      <tr key={rec.id}>
                        <td className="whitespace-nowrap tabular-nums">
                          {rec.timestamp.slice(11, 19)}
                        </td>
                        <td className="whitespace-nowrap text-[#9FB0C3]">
                          {rec.correlationId.slice(0, 10)}
                        </td>
                        <td className="whitespace-nowrap">
                          {rec.actorId} ({rec.role})
                        </td>
                        <td className={`whitespace-nowrap font-semibold ${actionColor}`}>
                          {rec.action}
                        </td>
                        <td className="whitespace-nowrap">{rec.resourceId}</td>
                        <td>
                          {rec.previousState} → {rec.nextState}
                          <div className="text-[11px] text-[#9FB0C3]">{rec.summary}</div>
                        </td>
                        <td className="whitespace-nowrap text-[#9FB0C3]">
                          {rec.decisionTraceHash.slice(0, 14)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {nextCursor && (
            <div className="mt-4 flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void fetchLogs(nextCursor, true)}
                className="btn"
              >
                {loadingMore ? 'Loading older records…' : 'Load older audit records'}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
