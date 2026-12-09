import type { ReliefOrder } from '../../shared/types/domain.ts';
import type { DecisionTrace, OperationalBriefing } from '../../shared/types/agents.ts';

export interface PaginatedResult<T> {
  items: T[];
  nextCursor: string | null;
  total: number;
}

export class OrderRepository {
  private orders = new Map<string, ReliefOrder>();
  private traces = new Map<string, DecisionTrace>();
  private briefings: OperationalBriefing[] = [];
  private sequence = 100;

  reset(): void {
    this.orders.clear();
    this.traces.clear();
    this.briefings = [];
    this.sequence = 100;
  }

  nextOrderId(): string {
    this.sequence += 1;
    return `ORD-${this.sequence}`;
  }

  saveOrder(order: ReliefOrder): void {
    this.orders.set(order.id, structuredClone(order));
  }

  getOrder(id: string): ReliefOrder | undefined {
    const order = this.orders.get(id);
    return order ? structuredClone(order) : undefined;
  }

  listAllOrders(): ReliefOrder[] {
    return Array.from(this.orders.values())
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map((o) => structuredClone(o));
  }

  listOrdersPaginated(params: {
    cursor?: string;
    limit: number;
    search?: string;
    state?: string;
  }): PaginatedResult<ReliefOrder> {
    let all = this.listAllOrders();
    if (params.state && params.state !== 'ALL') {
      all = all.filter((o) => o.state === params.state);
    }
    if (params.search && params.search.trim().length > 0) {
      const q = params.search.trim().toLowerCase();
      all = all.filter(
        (o) =>
          o.id.toLowerCase().includes(q) ||
          o.campName.toLowerCase().includes(q) ||
          o.incidentNotes.toLowerCase().includes(q) ||
          o.items.some((i) => i.sku.toLowerCase().includes(q))
      );
    }

    const total = all.length;
    let startIndex = 0;
    if (params.cursor) {
      const idx = all.findIndex((o) => o.id === params.cursor);
      if (idx >= 0) startIndex = idx + 1;
    }

    const slice = all.slice(startIndex, startIndex + params.limit);
    const hasMore = startIndex + params.limit < total;
    const lastItem = slice[slice.length - 1];

    return {
      items: slice,
      nextCursor: hasMore && lastItem ? lastItem.id : null,
      total,
    };
  }

  saveTrace(trace: DecisionTrace): void {
    this.traces.set(trace.traceId, structuredClone(trace));
  }

  getTrace(traceId: string): DecisionTrace | undefined {
    const t = this.traces.get(traceId);
    return t ? structuredClone(t) : undefined;
  }

  listTracesForOrder(orderId: string): DecisionTrace[] {
    return Array.from(this.traces.values())
      .filter((t) => t.orderId === orderId)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map((t) => structuredClone(t));
  }

  listAllTraces(): DecisionTrace[] {
    return Array.from(this.traces.values())
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map((t) => structuredClone(t));
  }

  saveBriefing(briefing: OperationalBriefing): void {
    this.briefings.unshift(structuredClone(briefing));
    if (this.briefings.length > 60) {
      this.briefings.length = 60;
    }
  }

  listBriefings(limit = 20): OperationalBriefing[] {
    return this.briefings.slice(0, limit).map((b) => structuredClone(b));
  }
}
