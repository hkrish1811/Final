import { OrderState } from '../../shared/types/domain.ts';

export const ALLOWED_ORDER_TRANSITIONS: Readonly<Record<OrderState, readonly OrderState[]>> = {
  [OrderState.PENDING]: [OrderState.ASSESSING],
  [OrderState.ASSESSING]: [OrderState.ROUTING, OrderState.ESCALATED],
  [OrderState.ROUTING]: [OrderState.DISPATCHED, OrderState.ESCALATED],
  [OrderState.DISPATCHED]: [OrderState.REROUTING, OrderState.DELIVERED],
  [OrderState.REROUTING]: [OrderState.DISPATCHED, OrderState.ESCALATED],
  [OrderState.DELIVERED]: [],
  [OrderState.ESCALATED]: [OrderState.DISPATCHED],
};

export interface StateTransitionMeta {
  orderId: string;
  from: OrderState;
  to: OrderState;
  reason: string;
  actorId: string;
  transitionedAt: string;
}

export type TransitionResult =
  | { ok: true; meta: StateTransitionMeta }
  | { ok: false; error: string; from: OrderState; attemptedTo: OrderState };

export function canTransitionOrder(from: OrderState, to: OrderState): boolean {
  return ALLOWED_ORDER_TRANSITIONS[from].includes(to);
}

export function transitionOrderState(params: {
  orderId: string;
  from: OrderState;
  to: OrderState;
  reason: string;
  actorId: string;
  now?: Date;
}): TransitionResult {
  if (!canTransitionOrder(params.from, params.to)) {
    return {
      ok: false,
      error: `Illegal FSM transition for order ${params.orderId}: ${params.from} -> ${params.to}`,
      from: params.from,
      attemptedTo: params.to,
    };
  }

  return {
    ok: true,
    meta: {
      orderId: params.orderId,
      from: params.from,
      to: params.to,
      reason: params.reason,
      actorId: params.actorId,
      transitionedAt: (params.now ?? new Date()).toISOString(),
    },
  };
}
