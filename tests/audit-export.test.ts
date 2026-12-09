import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createServerApp } from '../server/index.ts';
import { DisasterProfile, OrderState } from '../shared/types/domain.ts';
import type { AuditExportBundle } from '../src/services/api-client.ts';
import {
  buildExportFilename,
  compileAuditCsv,
  compileAuditPdfBytes,
  escapeCsvCell,
} from '../src/utils/audit-export.ts';

function buildSampleBundle(): AuditExportBundle {
  return {
    generatedAt: '2026-12-08T14:35:00.000Z',
    filterQuery: 'ORD-1001',
    district: 'Wayanad DEOC — Sector 04',
    exportedBy: {
      actorId: 'usr-auditor-01',
      role: 'AUDITOR',
    },
    slaMetrics: {
      generatedAt: '2026-12-08T14:35:00.000Z',
      totalOrders: 4,
      dispatchedOrders: 2,
      deliveredOrders: 1,
      reroutingOrders: 1,
      escalatedOrders: 0,
      fulfillmentRatePct: 75,
      avgEstimatedEtaMin: 42,
      impassableCorridors: 2,
      degradedTelemetryEdges: 1,
      rbacDenials: 1,
      routeCacheHitRatePct: 68,
    },
    decisionTraces: [
      {
        traceId: 'TRC-2026-001',
        orderId: 'ORD-1001',
        disasterProfile: DisasterProfile.MONSOON_FLOOD,
        createdAt: '2026-12-08T14:30:00.000Z',
        fromState: OrderState.ASSESSING,
        toState: OrderState.DISPATCHED,
        degradedTelemetry: false,
        steps: [
          {
            agent: 'WeatherHazardAgent',
            timestamp: '2026-12-08T14:30:00.100Z',
            durationMs: 4,
            outcome: 'OK',
            summary: 'Evaluated 42 corridors; E-14 marked impassable (H=94).',
            metrics: { impassable: 1 },
            rejectedAlternatives: ['E-14 (WASHED_OUT)'],
          },
          {
            agent: 'RouteSafetyAgent',
            timestamp: '2026-12-08T14:30:00.250Z',
            durationMs: 7,
            outcome: 'OK',
            summary: 'Selected 14 km upland detour via J-05 -> J-09.',
            metrics: { distanceKm: 34.2 },
            rejectedAlternatives: ['Direct lowland path'],
          },
        ],
        traceHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
      },
    ],
    auditLogs: [
      {
        id: 'AUD-1001',
        timestamp: '2026-12-08T14:31:00.000Z',
        correlationId: 'corr-1001',
        actorId: 'usr-commander-01',
        role: 'COMMANDER',
        action: 'ORDER_DISPATCHED',
        resourceId: 'ORD-1001',
        previousState: 'ROUTING',
        nextState: 'DISPATCHED',
        decisionTraceHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
        summary: 'Dispatched convoy; field contact [REDACTED] notified.',
      },
    ],
  };
}

describe('Audit Export Utility (CSV & PDF)', () => {
  it('neutralizes CSV formula injection triggers and applies RFC 4180 quoting', () => {
    expect(escapeCsvCell('=SUM(A1:A10)')).toBe("'=SUM(A1:A10)");
    expect(escapeCsvCell('+cmd|calc')).toBe("'+cmd|calc");
    expect(escapeCsvCell('-2+3')).toBe("'-2+3");
    expect(escapeCsvCell('@HYPERLINK("x")')).toBe(`"'@HYPERLINK(""x"")"`);
    expect(escapeCsvCell('Safe, "quoted" text')).toBe('"Safe, ""quoted"" text"');
    expect(escapeCsvCell(null)).toBe('');
  });

  it('compiles SLA metrics, filtered decision traces, and PII-redacted audit logs into CSV', () => {
    const csv = compileAuditCsv(buildSampleBundle());
    expect(csv).toContain('SLA_METRIC,FulfillmentRatePct,75%');
    expect(csv).toContain('SLA_METRIC,RouteCacheHitRatePct,68%');
    expect(csv).toContain('DECISION_TRACE,TRC-2026-001,ORD-1001');
    expect(csv).toContain('WeatherHazardAgent[OK]');
    expect(csv).toContain('SECURITY_AUDIT_LOG,AUD-1001');
    expect(csv).toContain('[REDACTED]');
    expect(buildExportFilename('csv', '2026-12-08T14:35:00.000Z')).toBe(
      'aegisgrid-compliance-report-2026-12-08-1435.csv'
    );
  });

  it('compiles a valid multi-section PDF binary starting with %PDF-', async () => {
    const bytes = await compileAuditPdfBytes(buildSampleBundle());
    expect(bytes.byteLength).toBeGreaterThan(1500);
    const header = String.fromCharCode(
      bytes[0] ?? 0,
      bytes[1] ?? 0,
      bytes[2] ?? 0,
      bytes[3] ?? 0,
      bytes[4] ?? 0
    );
    expect(header).toBe('%PDF-');
  });
});

describe('Weather Radar & Audit Export API Endpoints', () => {
  async function withTestServer<T>(fn: (baseUrl: string) => Promise<T>): Promise<T> {
    process.env.NODE_ENV = 'test';
    const instance = await createServerApp();
    const server = await new Promise<Server>((resolve) => {
      const s = instance.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    try {
      return await fn(baseUrl);
    } finally {
      instance.store.shutdown();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  async function loginAs(baseUrl: string, role: string): Promise<string> {
    const res = await fetch(`${baseUrl}/api/v1/auth/session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'AegisGrid-Client',
      },
      body: JSON.stringify({ role }),
    });
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie');
    expect(cookie).toBeTruthy();
    return cookie!.split(';')[0] ?? '';
  }

  it('serves 7 animated weather radar frames with precipitation cells', async () => {
    await withTestServer(async (baseUrl) => {
      const cookie = await loginAs(baseUrl, 'DISPATCHER');
      const res = await fetch(`${baseUrl}/api/v1/telemetry/radar`, {
        headers: { Cookie: cookie },
      });
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        stationCluster: string;
        frames: Array<{ label: string; peakRainfallMmHr: number; cells: unknown[] }>;
      };
      expect(data.stationCluster).toBeTruthy();
      expect(data.frames).toHaveLength(7);
      expect(data.frames[3]?.label).toContain('LIVE');
      expect(data.frames[3]?.cells.length).toBeGreaterThanOrEqual(4);
      expect(data.frames[3]?.peakRainfallMmHr).toBeGreaterThan(0);
    });
  });

  it('enforces RBAC on /api/v1/audit/export and returns SLA metrics, traces, and logs for AUDITOR', async () => {
    await withTestServer(async (baseUrl) => {
      const warehouseCookie = await loginAs(baseUrl, 'WAREHOUSE_OPERATOR');
      const deniedRes = await fetch(`${baseUrl}/api/v1/audit/export`, {
        headers: { Cookie: warehouseCookie },
      });
      expect(deniedRes.status).toBe(403);

      const auditorCookie = await loginAs(baseUrl, 'AUDITOR');
      const okRes = await fetch(`${baseUrl}/api/v1/audit/export`, {
        headers: { Cookie: auditorCookie },
      });
      expect(okRes.status).toBe(200);
      const bundle = (await okRes.json()) as AuditExportBundle;
      expect(bundle.slaMetrics.totalOrders).toBeGreaterThan(0);
      expect(Array.isArray(bundle.decisionTraces)).toBe(true);
      expect(Array.isArray(bundle.auditLogs)).toBe(true);
      expect(bundle.exportedBy.role).toBe('AUDITOR');
    });
  });
});
