import { describe, expect, it } from 'vitest';
import { OrderState } from '../shared/types/domain.ts';
import { canTransitionOrder, transitionOrderState } from '../server/engine/state-machine.ts';

describe('Order Finite State Machine (FSM)', () => {
  it('permits valid lifecycle transitions and emits structured transition metadata', () => {
    const validPairs: Array<[OrderState, OrderState]> = [
      [OrderState.PENDING, OrderState.ASSESSING],
      [OrderState.ASSESSING, OrderState.ROUTING],
      [OrderState.ASSESSING, OrderState.ESCALATED],
      [OrderState.ROUTING, OrderState.DISPATCHED],
      [OrderState.ROUTING, OrderState.ESCALATED],
      [OrderState.DISPATCHED, OrderState.REROUTING],
      [OrderState.DISPATCHED, OrderState.DELIVERED],
      [OrderState.REROUTING, OrderState.DISPATCHED],
      [OrderState.REROUTING, OrderState.ESCALATED],
    ];

    for (const [from, to] of validPairs) {
      expect(canTransitionOrder(from, to)).toBe(true);
      const res = transitionOrderState({
        orderId: 'ORD-501',
        from,
        to,
        reason: `Test transition ${from} -> ${to}`,
        actorId: 'cmd-01',
        now: new Date('2026-07-15T10:00:00.000Z'),
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.meta).toEqual({
          orderId: 'ORD-501',
          from,
          to,
          reason: `Test transition ${from} -> ${to}`,
          actorId: 'cmd-01',
          transitionedAt: '2026-07-15T10:00:00.000Z',
        });
      }
    }
  });

  it('blocks illegal jumps such as PENDING -> DELIVERED and DELIVERED -> DISPATCHED', () => {
    const illegalPairs: Array<[OrderState, OrderState]> = [
      [OrderState.PENDING, OrderState.DELIVERED],
      [OrderState.PENDING, OrderState.DISPATCHED],
      [OrderState.ASSESSING, OrderState.DELIVERED],
      [OrderState.ROUTING, OrderState.REROUTING],
      [OrderState.DELIVERED, OrderState.DISPATCHED],
      [OrderState.DELIVERED, OrderState.REROUTING],
    ];

    for (const [from, to] of illegalPairs) {
      expect(canTransitionOrder(from, to)).toBe(false);
      const res = transitionOrderState({
        orderId: 'ORD-999',
        from,
        to,
        reason: 'Illegal jump attempt',
        actorId: 'dsp-02',
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.from).toBe(from);
        expect(res.attemptedTo).toBe(to);
        expect(res.error).toContain('Illegal FSM transition');
      }
    }
  });
});
