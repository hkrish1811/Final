import crypto from 'node:crypto';
import type { AuditRecord } from '../../shared/types/domain.ts';
import { redactPii } from '../utils/pii-redactor.ts';
import type { PaginatedResult } from './order.repo.ts';

export class AuditRepository {
  private records: AuditRecord[] = [];

  reset(): void {
    this.records = [];
  }

  append(params: {
    correlationId: string;
    actorId: string;
    role: string;
    action: string;
    resourceId: string;
    previousState: string;
    nextState: string;
    decisionTraceHash?: string;
    summary: string;
    metadata?: Record<string, unknown>;
  }): AuditRecord {
    const timestamp = new Date().toISOString();
    const safeMetadata = params.metadata ? redactPii(params.metadata) : undefined;
    const hashPayload = JSON.stringify({
      timestamp,
      actorId: params.actorId,
      action: params.action,
      resourceId: params.resourceId,
      previousState: params.previousState,
      nextState: params.nextState,
      summary: redactPii(params.summary),
    });

    const record: AuditRecord = {
      id: `AUD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      timestamp,
      correlationId: params.correlationId,
      actorId: params.actorId,
      role: params.role,
      action: params.action,
      resourceId: params.resourceId,
      previousState: params.previousState,
      nextState: params.nextState,
      decisionTraceHash:
        params.decisionTraceHash ??
        crypto.createHash('sha256').update(hashPayload).digest('hex'),
      summary: redactPii(params.summary),
      ...(safeMetadata ? { metadata: safeMetadata } : {}),
    };

    // Immutable append at head for reverse-chronological reads
    this.records.unshift(Object.freeze(record));
    return structuredClone(record);
  }

  listPaginated(params: {
    cursor?: string;
    limit: number;
    search?: string;
  }): PaginatedResult<AuditRecord> {
    let all = this.records;
    if (params.search && params.search.trim().length > 0) {
      const q = params.search.trim().toLowerCase();
      all = all.filter(
        (r) =>
          r.action.toLowerCase().includes(q) ||
          r.resourceId.toLowerCase().includes(q) ||
          r.role.toLowerCase().includes(q) ||
          r.summary.toLowerCase().includes(q) ||
          r.decisionTraceHash.toLowerCase().includes(q)
      );
    }

    const total = all.length;
    let startIndex = 0;
    if (params.cursor) {
      const idx = all.findIndex((r) => r.id === params.cursor);
      if (idx >= 0) startIndex = idx + 1;
    }

    const slice = all.slice(startIndex, startIndex + params.limit).map((r) => structuredClone(r));
    const hasMore = startIndex + params.limit < total;
    const last = slice[slice.length - 1];

    return {
      items: slice,
      nextCursor: hasMore && last ? last.id : null,
      total,
    };
  }
}
