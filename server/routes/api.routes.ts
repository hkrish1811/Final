import { Router, type NextFunction, type Request, type Response } from 'express';
import { Role } from '../../shared/types/auth.ts';
import { SwitchRoleSchema } from '../../shared/schemas/auth.schema.ts';
import { createAuditController } from '../controllers/audit.controller.ts';
import { createOrderController } from '../controllers/order.controller.ts';
import { createSimulationController } from '../controllers/simulation.controller.ts';
import { createTelemetryController } from '../controllers/telemetry.controller.ts';
import {
  authenticateSession,
  clearAuthCookies,
  PERSONA_DIRECTORY,
  rotateRefreshToken,
  setAuthCookies,
  verifyCsrfOrigin,
} from '../middleware/auth.middleware.ts';
import { ProblemError } from '../middleware/error.handler.ts';
import { createRateLimiter } from '../middleware/rate-limit.middleware.ts';
import { requireRole } from '../middleware/rbac.middleware.ts';
import { sanitizeRequestMiddleware } from '../middleware/sanitize.middleware.ts';
import type { DistrictStore } from '../repositories/district-store.ts';

export interface ApiRateLimitOverrides {
  globalMax?: number;
  authMax?: number;
  orchestrationMax?: number;
}

export function createApiRouter(store: DistrictStore, rateLimits?: ApiRateLimitOverrides): Router {
  const router = Router();

  const globalLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: rateLimits?.globalMax ?? 120,
    keyPrefix: 'global',
  });

  const authLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: rateLimits?.authMax ?? 10,
    keyPrefix: 'auth',
  });

  const orchestrationLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: rateLimits?.orchestrationMax ?? 30,
    keyPrefix: 'orchestration',
    keyGenerator: (req) => req.user?.id ?? req.ip ?? 'anon',
  });

  const orderCtrl = createOrderController(store);
  const telemetryCtrl = createTelemetryController(store);
  const simCtrl = createSimulationController(store);
  const auditCtrl = createAuditController(store);

  // Strict security headers on all /api/v1/* responses
  router.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'");
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (!req.path.includes('/telemetry/stream')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  router.use(globalLimiter);
  router.use(verifyCsrfOrigin);
  router.use(sanitizeRequestMiddleware);

  // Health probe
  router.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'aegisgrid-api', timestamp: new Date().toISOString() });
  });

  // --- Auth & Session Routes (HttpOnly JWT cookies, zero localStorage) ---
  router.post('/auth/session', authLimiter, (req: Request, res: Response, next: NextFunction) => {
    try {
      const { role } = SwitchRoleSchema.parse(req.body);
      const user = PERSONA_DIRECTORY[role];
      setAuthCookies(req, res, user);
      store.audit.append({
        correlationId: req.correlationId ?? 'auth',
        actorId: user.id,
        role: user.role,
        action: 'SESSION_ESTABLISHED',
        resourceId: `ROLE:${user.role}`,
        previousState: 'UNAUTHENTICATED',
        nextState: 'AUTHENTICATED',
        summary: `HttpOnly JWT session issued for ${user.title} (${user.role})`,
      });
      res.json({ user, personas: Object.values(PERSONA_DIRECTORY) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/refresh', authLimiter, (req: Request, res: Response, next: NextFunction) => {
    const rotated = rotateRefreshToken(req, res);
    if (!rotated) {
      next(new ProblemError(401, 'Invalid Refresh Token', 'Session refresh failed; please establish a new session'));
      return;
    }
    res.json({ user: rotated });
  });

  router.post('/auth/logout', (req: Request, res: Response) => {
    clearAuthCookies(req, res);
    res.json({ ok: true });
  });

  router.get('/auth/me', (req: Request, res: Response) => {
    // Auto-bootstrap default COMMANDER HttpOnly session on first visit for instant demo readiness
    const cookies = req.cookies as Record<string, string | undefined> | undefined;
    if (!cookies?.aegis_access_token && !cookies?.aegis_refresh_token) {
      const defaultUser = PERSONA_DIRECTORY[Role.COMMANDER];
      setAuthCookies(req, res, defaultUser);
      res.json({ user: defaultUser, personas: Object.values(PERSONA_DIRECTORY) });
      return;
    }
    authenticateSession(req, res, (err) => {
      if (err) {
        const defaultUser = PERSONA_DIRECTORY[Role.COMMANDER];
        setAuthCookies(req, res, defaultUser);
        res.json({ user: defaultUser, personas: Object.values(PERSONA_DIRECTORY) });
        return;
      }
      res.json({ user: req.user, personas: Object.values(PERSONA_DIRECTORY) });
    });
  });

  // --- Protected Operational Routes ---
  router.use(authenticateSession);

  // Dashboard & Live Telemetry (All 4 Roles)
  router.get(
    '/dashboard',
    requireRole([Role.COMMANDER, Role.DISPATCHER, Role.WAREHOUSE_OPERATOR, Role.AUDITOR], store.audit),
    orderCtrl.getDashboardSnapshot
  );

  router.get(
    '/telemetry/stream',
    requireRole([Role.COMMANDER, Role.DISPATCHER, Role.WAREHOUSE_OPERATOR, Role.AUDITOR], store.audit),
    telemetryCtrl.streamEvents
  );

  router.get(
    '/telemetry/radar',
    requireRole([Role.COMMANDER, Role.DISPATCHER, Role.WAREHOUSE_OPERATOR, Role.AUDITOR], store.audit),
    telemetryCtrl.getWeatherRadarFeed
  );

  // Orders Read (All 4 Roles)
  router.get(
    '/orders',
    requireRole([Role.COMMANDER, Role.DISPATCHER, Role.WAREHOUSE_OPERATOR, Role.AUDITOR], store.audit),
    orderCtrl.listOrders
  );

  router.get(
    '/orders/:orderId/traces',
    requireRole([Role.COMMANDER, Role.DISPATCHER, Role.WAREHOUSE_OPERATOR, Role.AUDITOR], store.audit),
    orderCtrl.getOrderTraces
  );

  // Create Relief Order & Run Auto-Dispatch (COMMANDER, DISPATCHER)
  router.post(
    '/orders/dispatch',
    requireRole([Role.COMMANDER, Role.DISPATCHER], store.audit),
    orchestrationLimiter,
    orderCtrl.createAndDispatchOrder
  );

  // Override AI Route / Approve Escalation / Accept Reroute (COMMANDER ONLY)
  router.post(
    '/orders/:orderId/override',
    requireRole([Role.COMMANDER], store.audit),
    orchestrationLimiter,
    orderCtrl.overrideOrder
  );

  // Fleet-Wide Hold / Resume Command Override (COMMANDER ONLY)
  router.post(
    '/fleet/override',
    requireRole([Role.COMMANDER], store.audit),
    orchestrationLimiter,
    orderCtrl.overrideFleetHold
  );

  // Regional Warehouse Stock (Read: All; Mutate: COMMANDER, WAREHOUSE_OPERATOR)
  router.get(
    '/inventory',
    requireRole([Role.COMMANDER, Role.DISPATCHER, Role.WAREHOUSE_OPERATOR, Role.AUDITOR], store.audit),
    orderCtrl.listInventory
  );

  router.patch(
    '/inventory/:warehouseId',
    requireRole([Role.COMMANDER, Role.WAREHOUSE_OPERATOR], store.audit),
    orderCtrl.updateWarehouseInventory
  );

  // Live Telemetry Ingestion & Edge Hazard Slider Simulation (COMMANDER, DISPATCHER)
  router.post(
    '/telemetry/weather',
    requireRole([Role.COMMANDER, Role.DISPATCHER], store.audit),
    orchestrationLimiter,
    telemetryCtrl.ingestWeather
  );

  router.post(
    '/telemetry/edge-hazard',
    requireRole([Role.COMMANDER, Role.DISPATCHER], store.audit),
    orchestrationLimiter,
    telemetryCtrl.simulateEdgeHazard
  );

  router.post(
    '/telemetry/gps',
    requireRole([Role.COMMANDER, Role.DISPATCHER], store.audit),
    telemetryCtrl.updateVehicleGps
  );

  // One-Click Demo Scenarios & Stale Sensor Toggle (COMMANDER, DISPATCHER)
  router.post(
    '/simulate/scenario',
    requireRole([Role.COMMANDER, Role.DISPATCHER], store.audit),
    orchestrationLimiter,
    simCtrl.runDemoScenario
  );

  router.post(
    '/simulate/stale-toggle',
    requireRole([Role.COMMANDER, Role.DISPATCHER], store.audit),
    orchestrationLimiter,
    simCtrl.toggleStaleTelemetry
  );

  // Immutable Security & Decision Audit Logs (COMMANDER, AUDITOR)
  router.get(
    '/audit',
    requireRole([Role.COMMANDER, Role.AUDITOR], store.audit),
    auditCtrl.listAuditLogs
  );

  router.get(
    '/audit/export',
    requireRole([Role.COMMANDER, Role.AUDITOR], store.audit),
    auditCtrl.getAuditExportData
  );

  return router;
}
