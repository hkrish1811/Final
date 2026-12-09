import { useEffect, useRef, useState } from 'react';
import type { ReliefOrder, RoadEdge, Vehicle } from '../../shared/types/domain.ts';
import { isStaticRuntimeMode, loadBrowserRuntime, subscribeRuntimeMode } from '../services/api-client.ts';

export interface TelemetryDeltaEvent {
  type: 'STATE_DELTA';
  timestamp: string;
  changedEdges?: RoadEdge[];
  changedVehicles?: Vehicle[];
  changedOrders?: ReliefOrder[];
  latestBriefingId?: string;
  alert?: {
    level: 'URGENT' | 'INFO';
    message: string;
    orderId?: string;
  };
}

export function useTelemetryStream(
  enabled: boolean,
  onDelta: (delta: TelemetryDeltaEvent) => void
): { connected: boolean; lastEventAt: string | null } {
  const [connected, setConnected] = useState(false);
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);
  const [staticMode, setStaticMode] = useState<boolean>(() => isStaticRuntimeMode());
  const onDeltaRef = useRef(onDelta);
  onDeltaRef.current = onDelta;

  useEffect(() => {
    return subscribeRuntimeMode((isStatic) => {
      setStaticMode(isStatic);
    });
  }, []);

  useEffect(() => {
    if (!enabled) return;

    if (staticMode) {
      let cancelled = false;
      let unsubscribe: (() => void) | null = null;
      setConnected(true);
      void loadBrowserRuntime().then((runtime) => {
        if (cancelled) return;
        unsubscribe = runtime.subscribe((delta) => {
          setLastEventAt(delta.timestamp);
          onDeltaRef.current(delta);
        });
      });
      return () => {
        cancelled = true;
        unsubscribe?.();
        setConnected(false);
      };
    }

    let closed = false;
    let source: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const connect = () => {
      if (closed || isStaticRuntimeMode()) return;
      source = new EventSource('/api/v1/telemetry/stream', { withCredentials: true });

      source.addEventListener('connected', () => {
        if (closed) return;
        attempt = 0;
        setConnected(true);
      });

      source.addEventListener('delta', (event: MessageEvent<string>) => {
        if (closed) return;
        try {
          const parsed = JSON.parse(event.data) as TelemetryDeltaEvent;
          setLastEventAt(parsed.timestamp);
          onDeltaRef.current(parsed);
        } catch {
          // ignore malformed event frame
        }
      });

      source.onerror = () => {
        if (closed) return;
        setConnected(false);
        source?.close();
        source = null;
        if (isStaticRuntimeMode()) {
          setStaticMode(true);
          return;
        }
        attempt = Math.min(attempt + 1, 5);
        const backoffMs = Math.min(15_000, 1000 * 2 ** (attempt - 1));
        reconnectTimer = window.setTimeout(connect, backoffMs);
      };
    };

    connect();

    return () => {
      closed = true;
      setConnected(false);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      source?.close();
    };
  }, [enabled, staticMode]);

  return { connected, lastEventAt };
}
