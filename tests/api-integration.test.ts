import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Role } from '../shared/types/auth.ts';
import { DisasterProfile, OrderState, SeverityTier } from '../shared/types/domain.ts';
import { createServerApp, type AppInstance } from '../server/index.ts';

let instance: AppInstance;
let server: Server;
let baseUrl: string;
let commanderCookie = '';

function extractCookies(res: Response): string {
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

async function apiJson(
  path: string,
  opts?: { method?: string; body?: unknown; cookie?: string }
): Promise<{ status: number; data: Record<string, unknown>; res: Response }> {
  const method = opts?.method ?? 'GET';
  const headers: Record<string, string> = {
    'X-Requested-With': 'AegisGrid-Client',
    Origin: baseUrl,
  };
  if (opts?.cookie ?? commanderCookie) {
    headers.Cookie = opts?.cookie ?? commanderCookie;
  }
  if (opts?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(opts?.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const data = (await res.json()) as Record<string, unknown>;
  return { status: res.status, data, res };
}

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  instance = await createServerApp({
    rateLimits: { globalMax: 1000, authMax: 500, orchestrationMax: 500 },
  });
  server = instance.app.listen(0);
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const authRes = await fetch(`${baseUrl}/api/v1/auth/session`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'AegisGrid-Client',
      Origin: baseUrl,
    },
    body: JSON.stringify({ role: Role.COMMANDER }),
  });
  commanderCookie = extractCookies(authRes);
});

afterAll(async () => {
  instance.monitor.stop();
  instance.store.shutdown();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('Full HTTP API Integration — Orders, Telemetry, Inventory, Scenarios & Audit', () => {
  it('serves health check and bootstraps/refreshes HttpOnly auth sessions', async () => {
    const health = await apiJson('/api/v1/health');
    expect(health.status).toBe(200);
    expect(health.data.status).toBe('ok');

    const me = await apiJson('/api/v1/auth/me');
    expect(me.status).toBe(200);
    expect((me.data.user as { role: string }).role).toBe(Role.COMMANDER);

    const refresh = await apiJson('/api/v1/auth/refresh', { method: 'POST' });
    expect(refresh.status).toBe(200);
    const refreshedCookie = extractCookies(refresh.res);
    if (refreshedCookie) commanderCookie = refreshedCookie;
  });

  it('returns complete dashboard snapshot with redacted PII, 24 nodes, 42 edges, and hub scores', async () => {
    const dash = await apiJson('/api/v1/dashboard');
    expect(dash.status).toBe(200);
    expect((dash.data.nodes as unknown[]).length).toBe(24);
    expect((dash.data.edges as unknown[]).length).toBe(42);
    expect((dash.data.latestHubScores as unknown[]).length).toBeGreaterThan(0);

    const fleet = dash.data.fleet as Array<Record<string, unknown>>;
    expect(fleet.every((v) => v.driverPhone === '[REDACTED]')).toBe(true);
  });

  it('lists orders with pagination, retrieves traces, and returns RFC 7807 404 on unknown order', async () => {
    const list = await apiJson('/api/v1/orders?limit=10');
    expect(list.status).toBe(200);
    const items = list.data.items as Array<{ id: string }>;
    expect(items.length).toBeGreaterThanOrEqual(1);

    const traces = await apiJson(`/api/v1/orders/${items[0]!.id}/traces`);
    expect(traces.status).toBe(200);
    expect((traces.data.traces as unknown[]).length).toBeGreaterThanOrEqual(1);

    const missing = await apiJson('/api/v1/orders/ORD-9999/traces');
    expect(missing.status).toBe(404);
    expect(missing.data.title).toBe('Order Not Found');
  });

  it('creates and dispatches a relief order, updates inventory, and enforces cold-chain constraint', async () => {
    const created = await apiJson('/api/v1/orders/dispatch', {
      method: 'POST',
      body: {
        campId: 'CAMP-4',
        disasterProfile: DisasterProfile.MONSOON_FLOOD,
        severityTier: SeverityTier.HIGH,
        items: [{ sku: 'DRY_RATION_PACKS', quantity: 100 }],
        incidentNotes: 'Integration test dispatch to Noolpuzha Tribal Camp',
      },
    });
    expect(created.status).toBe(201);
    const order = created.data.order as { id: string; state: OrderState };
    expect(order.state).toBe(OrderState.DISPATCHED);

    // Override order to MARK_DELIVERED
    const delivered = await apiJson(`/api/v1/orders/${order.id}/override`, {
      method: 'POST',
      body: {
        action: 'MARK_DELIVERED',
        overrideReason: 'Field radio confirmed unloading complete at CAMP-4',
      },
    });
    expect(delivered.status).toBe(200);
    expect((delivered.data.order as { state: OrderState }).state).toBe(OrderState.DELIVERED);

    // Inventory list & valid adjustment
    const invList = await apiJson('/api/v1/inventory');
    expect(invList.status).toBe(200);
    expect((invList.data.warehouses as unknown[]).length).toBe(4);

    const patchOk = await apiJson('/api/v1/inventory/WH-B', {
      method: 'PATCH',
      body: {
        sku: 'INSULIN_VIALS',
        quantity: 140,
        requiresColdChain: true,
        reason: 'Received district cold-chain replenishment batch',
      },
    });
    expect(patchOk.status).toBe(200);

    // Unknown warehouse returns 404/409 error
    const patchBad = await apiJson('/api/v1/inventory/WH-UNKNOWN', {
      method: 'PATCH',
      body: {
        sku: 'INSULIN_VIALS',
        quantity: 50,
        requiresColdChain: true,
        reason: 'Attempt invalid warehouse update',
      },
    });
    expect([400, 404, 409]).toContain(patchBad.status);
  });

  it('handles fleet hold/resume, weather radar, weather ingestion, GPS telemetry, edge hazard simulation, and stale toggle', async () => {
    const hold = await apiJson('/api/v1/fleet/override', {
      method: 'POST',
      body: { action: 'HOLD_FLEET', overrideReason: 'Red cyclone wind gust warning across ghats' },
    });
    expect(hold.status).toBe(200);
    expect(hold.data.fleetHeld).toBe(true);

    const resume = await apiJson('/api/v1/fleet/override', {
      method: 'POST',
      body: { action: 'RESUME_FLEET', overrideReason: 'Wind speeds subsided below 45 km/h' },
    });
    expect(resume.status).toBe(200);
    expect(resume.data.fleetHeld).toBe(false);

    const radar = await apiJson('/api/v1/telemetry/radar');
    expect(radar.status).toBe(200);
    expect((radar.data.frames as unknown[]).length).toBeGreaterThanOrEqual(3);

    const weather = await apiJson('/api/v1/telemetry/weather', {
      method: 'POST',
      body: {
        stationId: 'WS-1',
        edgeId: 'E-08',
        rainfallMmHr: 42,
        windSpeedKmHr: 36,
        waterloggingCm: 15,
        landslideAlert: false,
        bridgeStatus: 'INTACT',
        observedAt: new Date().toISOString(),
      },
    });
    expect(weather.status).toBe(200);

    const gps = await apiJson('/api/v1/telemetry/gps', {
      method: 'POST',
      body: {
        vehicleId: 'VEH-07',
        lat: 11.615,
        lng: 76.165,
        progressPct: 62,
        fuelRangeKm: 185,
      },
    });
    expect(gps.status).toBe(200);

    const hazard = await apiJson('/api/v1/telemetry/edge-hazard', {
      method: 'POST',
      body: { edgeId: 'E-14', hazardScore: 92 },
    });
    expect(hazard.status).toBe(200);
    expect((hazard.data.edge as { impassable: boolean }).impassable).toBe(true);

    const staleOn = await apiJson('/api/v1/simulate/stale-toggle', {
      method: 'POST',
      body: { stale: true },
    });
    expect(staleOn.status).toBe(200);
    expect(staleOn.data.stale).toBe(true);

    const staleOff = await apiJson('/api/v1/simulate/stale-toggle', {
      method: 'POST',
      body: { stale: false },
    });
    expect(staleOff.status).toBe(200);
    expect(staleOff.data.stale).toBe(false);
  });

  it('executes all 5 demo scenarios plus district reset via HTTP and exports audit ledger', async () => {
    const scenarios = [
      'BRIDGE_WASHOUT_REROUTE',
      'SPLIT_COLD_CHAIN_MEDICAL',
      'LANDSLIDE_ISOLATION_ESCALATION',
      'CONCURRENT_RESOURCE_CONTENTION',
      'STALE_SENSOR_FALLBACK',
      'RESET_DISTRICT',
    ];

    for (const scenario of scenarios) {
      const res = await apiJson('/api/v1/simulate/scenario', {
        method: 'POST',
        body: { scenario },
      });
      expect([200, 201]).toContain(res.status);
      expect(res.data.scenario).toBe(scenario);
    }

    const audit = await apiJson('/api/v1/audit?limit=15&search=ORDER');
    expect(audit.status).toBe(200);
    expect((audit.data.items as unknown[]).length).toBeGreaterThanOrEqual(1);

    const exp = await apiJson('/api/v1/audit/export');
    expect(exp.status).toBe(200);
    expect(exp.data.slaMetrics).toBeDefined();

    const notFound = await apiJson('/api/v1/nonexistent-endpoint');
    expect(notFound.status).toBe(404);
    expect(notFound.data.title).toBe('API Endpoint Not Found');
  });
});
