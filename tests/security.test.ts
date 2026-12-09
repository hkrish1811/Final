import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Role } from '../shared/types/auth.ts';
import { createServerApp, type AppInstance } from '../server/index.ts';
import { errorHandlerMiddleware } from '../server/middleware/error.handler.ts';
import { sanitizeDeep, sanitizeString } from '../server/middleware/sanitize.middleware.ts';

describe('Security Middleware, RBAC, Validation & RFC 7807 Error Handling', () => {
  let instance: AppInstance;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    instance = await createServerApp({
      rateLimits: {
        globalMax: 200,
        authMax: 50,
        orchestrationMax: 12, // Deterministic quota headroom for functional tests + 429 check
      },
    });

    // Test-only routes for non-API global security headers and RFC 7807 internal error handling
    instance.app.get('/__test_non_api_page', (_req, res) => {
      res.type('text/html').send('<!doctype html><p>ok</p>');
    });
    instance.app.get('/__test_internal_error', () => {
      throw new Error('Sensitive internal database connection string leaked here');
    });
    instance.app.use(errorHandlerMiddleware);

    await new Promise<void>((resolve) => {
      server = instance.app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    instance.store.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function loginAs(role: Role): Promise<string> {
    const res = await fetch(`${baseUrl}/api/v1/auth/session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'AegisGrid-Test',
      },
      body: JSON.stringify({ role }),
    });
    expect(res.status).toBe(200);
    const setCookies = res.headers.getSetCookie();
    expect(setCookies.some((c) => c.includes('HttpOnly'))).toBe(true);
    return setCookies.map((c) => c.split(';')[0]).join('; ');
  }

  it('sets strict security headers on API responses', async () => {
    const res = await fetch(`${baseUrl}/api/v1/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('strict-transport-security')).toContain('max-age=');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('permissions-policy')).toContain('camera=()');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('blocks state-changing requests lacking both X-Requested-With and same-host Origin (CSRF)', async () => {
    const cookie = await loginAs(Role.COMMANDER);
    const res = await fetch(`${baseUrl}/api/v1/fleet/override`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
      },
      body: JSON.stringify({
        action: 'HOLD_FLEET',
        overrideReason: 'CSRF probe without header or origin',
      }),
    });

    expect(res.status).toBe(403);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.title).toBe('CSRF Protection Triggered');
  });

  it('rejects malformed Zod payloads and unknown strict keys with 400 RFC 7807 response', async () => {
    const cookie = await loginAs(Role.COMMANDER);
    const res = await fetch(`${baseUrl}/api/v1/orders/dispatch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'AegisGrid-Test',
        Cookie: cookie,
      },
      body: JSON.stringify({
        campId: 'CAMP-1',
        disasterProfile: 'MONSOON_FLOOD',
        severityTier: 'HIGH',
        items: [{ sku: 'ORS_PACKETS', quantity: 50 }],
        unexpectedEvilField: true,
      }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.title).toBe('Request Validation Failed');
    expect(body.status).toBe(400);
    expect(typeof body.correlationId).toBe('string');
  });

  it('strips <script> XSS payloads from incidentNotes before persistence', async () => {
    const cookie = await loginAs(Role.COMMANDER);
    const res = await fetch(`${baseUrl}/api/v1/orders/dispatch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'AegisGrid-Test',
        Cookie: cookie,
      },
      body: JSON.stringify({
        campId: 'CAMP-1',
        disasterProfile: 'MONSOON_FLOOD',
        severityTier: 'MODERATE',
        items: [{ sku: 'ORS_PACKETS', quantity: 25 }],
        incidentNotes: 'Urgent <script>alert("xss")</script><b>medical</b> note',
      }),
    });

    expect(res.status).toBe(201);
    const data = (await res.json()) as { order: { incidentNotes: string } };
    expect(data.order.incidentNotes).not.toContain('<script>');
    expect(data.order.incidentNotes).not.toContain('alert(');
    expect(data.order.incidentNotes).not.toContain('<b>');
    expect(data.order.incidentNotes).toContain('Urgent');
  });

  it('returns 403 Forbidden when WAREHOUSE_OPERATOR attempts commander override', async () => {
    const cookie = await loginAs(Role.WAREHOUSE_OPERATOR);
    const existingOrder = instance.store.orders.listAllOrders()[0]!;
    const res = await fetch(`${baseUrl}/api/v1/orders/${existingOrder.id}/override`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'AegisGrid-Test',
        Cookie: cookie,
      },
      body: JSON.stringify({
        action: 'FORCE_MANUAL_ROUTE',
        overrideReason: 'Unauthorized role attempt',
      }),
    });

    expect(res.status).toBe(403);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.title).toBe('Insufficient Role Permissions');
  });

  it('enforces COMMANDER-only access on fleet hold override and supports live edge hazard + stale sensor toggle', async () => {
    const dispatcherCookie = await loginAs(Role.DISPATCHER);
    const deniedFleetRes = await fetch(`${baseUrl}/api/v1/fleet/override`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'AegisGrid-Test',
        Cookie: dispatcherCookie,
      },
      body: JSON.stringify({
        action: 'HOLD_FLEET',
        overrideReason: 'Dispatcher attempting fleet hold',
      }),
    });
    expect(deniedFleetRes.status).toBe(403);

    const commanderCookie = await loginAs(Role.COMMANDER);
    const holdRes = await fetch(`${baseUrl}/api/v1/fleet/override`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'AegisGrid-Test',
        Cookie: commanderCookie,
      },
      body: JSON.stringify({
        action: 'HOLD_FLEET',
        overrideReason: 'Flash flood safety hold across valley',
      }),
    });
    expect(holdRes.status).toBe(200);
    const holdData = (await holdRes.json()) as { fleetHeld: boolean };
    expect(holdData.fleetHeld).toBe(true);

    const resumeRes = await fetch(`${baseUrl}/api/v1/fleet/override`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'AegisGrid-Test',
        Cookie: commanderCookie,
      },
      body: JSON.stringify({
        action: 'RESUME_FLEET',
        overrideReason: 'Valley clearance verified',
      }),
    });
    expect(resumeRes.status).toBe(200);
    expect(((await resumeRes.json()) as { fleetHeld: boolean }).fleetHeld).toBe(false);

    // Edge hazard simulation
    const edgeRes = await fetch(`${baseUrl}/api/v1/telemetry/edge-hazard`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'AegisGrid-Test',
        Cookie: dispatcherCookie,
      },
      body: JSON.stringify({ edgeId: 'E-14', hazardScore: 92 }),
    });
    expect(edgeRes.status).toBe(200);
    const edgeBody = (await edgeRes.json()) as { edge: { hazardScore: number; impassable: boolean } };
    expect(edgeBody.edge.hazardScore).toBe(92);
    expect(edgeBody.edge.impassable).toBe(true);

    // Stale telemetry toggle on and off
    const staleOn = await fetch(`${baseUrl}/api/v1/simulate/stale-toggle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'AegisGrid-Test',
        Cookie: dispatcherCookie,
      },
      body: JSON.stringify({ stale: true }),
    });
    expect(staleOn.status).toBe(200);
    const staleOnBody = (await staleOn.json()) as { stale: boolean; affectedEdges: string[] };
    expect(staleOnBody.stale).toBe(true);
    expect(staleOnBody.affectedEdges.length).toBeGreaterThan(0);

    const staleOff = await fetch(`${baseUrl}/api/v1/simulate/stale-toggle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'AegisGrid-Test',
        Cookie: dispatcherCookie,
      },
      body: JSON.stringify({ stale: false }),
    });
    expect(staleOff.status).toBe(200);
    expect(((await staleOff.json()) as { stale: boolean }).stale).toBe(false);
  });

  it('enforces 429 Too Many Requests when orchestration rate limit is exceeded', async () => {
    const cookie = await loginAs(Role.DISPATCHER);
    const statuses: number[] = [];

    for (let i = 0; i < 13; i += 1) {
      const res = await fetch(`${baseUrl}/api/v1/orders/dispatch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'AegisGrid-Test',
          Cookie: cookie,
        },
        body: JSON.stringify({
          campId: 'CAMP-1',
          disasterProfile: 'MONSOON_FLOOD',
          severityTier: 'MODERATE',
          items: [{ sku: 'ORS_PACKETS', quantity: 10 }],
          incidentNotes: `Rate limit check ${i}`,
        }),
      });
      statuses.push(res.status);
    }

    expect(statuses.includes(429)).toBe(true);
  });

  it('returns RFC 7807 JSON with zero stack trace on internal server errors', async () => {
    const res = await fetch(`${baseUrl}/__test_internal_error`);
    expect(res.status).toBe(500);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.title).toBe('Internal Server Error');
    expect(body.status).toBe(500);
    expect(typeof body.correlationId).toBe('string');
    expect(JSON.stringify(body)).not.toContain('Sensitive internal database');
    expect(JSON.stringify(body)).not.toContain('at ');
    expect(body.stack).toBeUndefined();
  });

  it('applies strict security headers globally even on non-API routes', async () => {
    const res = await fetch(`${baseUrl}/__test_non_api_page`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('strict-transport-security')).toContain('max-age=');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('permissions-policy')).toContain('camera=()');
  });

  it('rejects cross-origin Origin headers on state-changing API requests even when X-Requested-With is set', async () => {
    const cookie = await loginAs(Role.COMMANDER);
    const res = await fetch(`${baseUrl}/api/v1/fleet/override`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'AegisGrid-Test',
        Origin: 'https://evil-attacker.example',
        Cookie: cookie,
      },
      body: JSON.stringify({
        action: 'HOLD_FLEET',
        overrideReason: 'Cross-origin forged request',
      }),
    });

    expect(res.status).toBe(403);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.title).toBe('CSRF Origin Mismatch');
  });

  it('rejects cross-origin Referer headers on state-changing API requests', async () => {
    const cookie = await loginAs(Role.COMMANDER);
    const res = await fetch(`${baseUrl}/api/v1/fleet/override`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'AegisGrid-Test',
        Referer: 'https://evil-phishing.example/dashboard',
        Cookie: cookie,
      },
      body: JSON.stringify({
        action: 'HOLD_FLEET',
        overrideReason: 'Cross-origin Referer probe',
      }),
    });

    expect(res.status).toBe(403);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.title).toBe('CSRF Origin Mismatch');
  });

  it('blocks dev-only screenshot and export zip endpoints outside development mode', async () => {
    const zipRes = await fetch(`${baseUrl}/aegisgrid-netlify.zip`);
    const ssZipRes = await fetch(`${baseUrl}/aegisgrid-linkedin-screenshots.zip`);
    const imgRes = await fetch(`${baseUrl}/screenshots/01-command-center-overview.png`);
    expect(zipRes.status).toBe(404);
    expect(ssZipRes.status).toBe(404);
    expect(imgRes.status).toBe(404);
  });

  it('hardened sanitizer defeats nested script tags, inline event handlers, and obfuscated dangerous URIs', () => {
    const nested = sanitizeString('safe <scr<script>ipt>alert(1)</scr</script>ipt> text');
    expect(nested).not.toMatch(/<|>/);
    expect(nested).not.toMatch(/script/i);
    expect(nested).toContain('safe');

    const imgEvent = sanitizeString('<img src=x onerror=alert(1)> hello onclick="steal()"');
    expect(imgEvent).not.toMatch(/onerror/i);
    expect(imgEvent).not.toMatch(/onclick/i);
    expect(imgEvent).not.toMatch(/<img/i);
    expect(imgEvent).toContain('hello');

    const uris = sanitizeString(
      'link j a v a s c r i p t:alert(1) data:text/html,<svg onload=1> data:image/svg+xml,payload'
    );
    expect(uris).not.toMatch(/javascript\s*:/i);
    expect(uris).not.toMatch(/data\s*:\s*text\/html/i);
    expect(uris).not.toMatch(/data\s*:\s*image\/svg\+xml/i);
    expect(uris).not.toMatch(/onload/i);
  });

  it('sanitizeDeep strips prototype pollution keys while preserving safe nested payload fields', () => {
    const raw = JSON.parse('{"__proto__":{"polluted":true},"constructor":"bad","safe":"<b>ok</b>"}');
    const cleaned = sanitizeDeep(raw) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(cleaned, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(cleaned, 'constructor')).toBe(false);
    expect(cleaned.safe).toBe('ok');
  });
});
