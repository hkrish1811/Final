import { OrderState, type ReliefOrder } from '../../../shared/types/domain.ts';

interface OrderStateMachinePanelProps {
  order: ReliefOrder | null;
}

const FSM_STAGES: ReadonlyArray<OrderState> = [
  OrderState.PENDING,
  OrderState.ASSESSING,
  OrderState.ROUTING,
  OrderState.DISPATCHED,
  OrderState.REROUTING,
  OrderState.DELIVERED,
  OrderState.ESCALATED,
];

function inferCompletedStages(order: ReliefOrder | null): Set<OrderState> {
  const visited = new Set<OrderState>();
  if (!order) return visited;

  visited.add(OrderState.PENDING);
  if (order.state === OrderState.PENDING) return visited;

  visited.add(OrderState.ASSESSING);
  if (order.state === OrderState.ASSESSING) return visited;

  if (order.state === OrderState.ESCALATED) {
    if (order.escalation?.code !== 'ZERO_REGIONAL_STOCK') {
      visited.add(OrderState.ROUTING);
    }
    visited.add(OrderState.ESCALATED);
    return visited;
  }

  visited.add(OrderState.ROUTING);
  if (order.state === OrderState.ROUTING) return visited;

  visited.add(OrderState.DISPATCHED);
  if (order.rerouteProposal) {
    visited.add(OrderState.REROUTING);
  }
  if (order.state === OrderState.DELIVERED) {
    visited.add(OrderState.DELIVERED);
  }
  return visited;
}

export function OrderStateMachinePanel({ order }: OrderStateMachinePanelProps) {
  const completed = inferCompletedStages(order);
  const current = order?.state ?? null;

  const orderTitle = order
    ? `${order.id} · ${order.items.map((i) => `${i.quantity.toLocaleString()} ${i.sku.replace(/_/g, ' ').toLowerCase()}`).join(' + ')} → ${order.campName}`
    : 'No order yet';

  return (
    <section className="tile flex-[1_1_320px]" aria-labelledby="fsm-h">
      <h2 id="fsm-h" className="h2-label">
        Order state machine
      </h2>

      <div className="mb-2.5 font-mono text-[13px] text-[#EAF1F8]">{orderTitle}</div>

      <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
        {FSM_STAGES.map((stage) => {
          const isCurrent = current === stage;
          const isDone = !isCurrent && completed.has(stage);

          let rowClass =
            'flex items-center gap-2 rounded-[10px] border border-dashed border-[#3A4E66] px-3 py-2 text-[#9FB0C3]';
          let mark = '·';
          let tag = '—';

          if (isCurrent) {
            const bgClass =
              stage === OrderState.ESCALATED
                ? 'bg-[#D9B8FF]'
                : stage === OrderState.REROUTING
                  ? 'bg-[#FFB703]'
                  : 'bg-[#C6FF4A]';
            rowClass = `flex items-center gap-2 rounded-[10px] border-2 border-white ${bgClass} px-3 py-2 text-[#10101A]`;
            mark = stage === OrderState.ESCALATED ? '!' : '▶';
            tag = 'CURRENT';
          } else if (isDone) {
            rowClass =
              'flex items-center gap-2 rounded-[10px] border border-[#3A4E66] bg-[#16212F] px-3 py-2 text-[#EAF1F8]';
            mark = '✓';
            tag = 'DONE';
          }

          return (
            <li key={stage} className={rowClass}>
              <span className="w-6 text-center font-mono font-bold">{mark}</span>
              <span className="font-semibold">{stage}</span>
              <span className="ml-auto font-mono text-[11px]">{tag}</span>
            </li>
          );
        })}
      </ol>

      {order?.state === OrderState.ESCALATED && order.escalation && (
        <div className="mt-3 rounded-[12px] border-2 border-dashed border-[#D9B8FF] bg-[#1A1030] p-3">
          <div className="font-display text-sm font-bold text-[#D9B8FF]">
            {order.escalation.code}
          </div>
          <div className="mt-1.5 font-mono text-xs text-[#EAF1F8]">
            Staging ({order.escalation.stagingMode.replace(/_/g, ' ')}):{' '}
            {order.escalation.stagingCoord.label}
          </div>
          <div className="mt-0.5 font-mono text-xs text-[#EAF1F8]">
            Coordinates: {order.escalation.stagingCoord.lat.toFixed(4)}°N{' '}
            {order.escalation.stagingCoord.lng.toFixed(4)}°E
          </div>
          <div className="mt-1.5 font-mono text-xs text-[#C9B8E6]">
            Awaiting commander approval to release NDRF emergency launch.
          </div>
        </div>
      )}
    </section>
  );
}
