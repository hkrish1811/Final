import type { AuditExportBundle } from '../services/api-client.ts';

const FORMULA_TRIGGER_PATTERN = /^[=+\-@\t\r]/;

/**
 * Escapes a single CSV field per RFC 4180 while neutralizing spreadsheet formula injection
 * (cells starting with =, +, -, @, tab, or carriage return are prefixed with a single quote).
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (FORMULA_TRIGGER_PATTERN.test(text)) {
    text = `'${text}`;
  }
  const needsQuotes = /[",\r\n]/.test(text);
  const escaped = text.replace(/"/g, '""');
  return needsQuotes ? `"${escaped}"` : escaped;
}

function formatCsvRow(cells: unknown[]): string {
  return cells.map((cell) => escapeCsvCell(cell)).join(',');
}

/**
 * Builds a deterministic UTC-stamped filename for compliance exports.
 */
export function buildExportFilename(ext: 'csv' | 'pdf', generatedAtIso: string): string {
  const safeStamp = generatedAtIso
    .replace(/[:.]/g, '')
    .replace('T', '-')
    .replace(/Z.*$/, '')
    .slice(0, 15);
  return `aegisgrid-compliance-report-${safeStamp || 'export'}.${ext}`;
}

/**
 * Compiles filtered decision traces, SLA metrics, and security audit logs
 * into a structured, multi-section RFC 4180 CSV document.
 */
export function compileAuditCsv(bundle: AuditExportBundle): string {
  const lines: string[] = [];
  const { slaMetrics, decisionTraces, auditLogs } = bundle;

  // Section 1: Report Metadata & SLA Metrics Summary
  lines.push(formatCsvRow(['SECTION', 'KEY', 'VALUE', 'NOTES']));
  lines.push(formatCsvRow(['REPORT_META', 'Platform', 'AegisGrid Emergency Relief Orchestrator', bundle.district]));
  lines.push(formatCsvRow(['REPORT_META', 'GeneratedAtUTC', bundle.generatedAt, `Filter: ${bundle.filterQuery || 'ALL'}`]));
  lines.push(formatCsvRow(['REPORT_META', 'ExportedBy', bundle.exportedBy.actorId, `Role: ${bundle.exportedBy.role}`]));
  lines.push(formatCsvRow(['SLA_METRIC', 'TotalOrders', slaMetrics.totalOrders, 'All relief orders in current EOC cycle']));
  lines.push(formatCsvRow(['SLA_METRIC', 'DispatchedOrders', slaMetrics.dispatchedOrders, 'Active ground convoys']));
  lines.push(formatCsvRow(['SLA_METRIC', 'DeliveredOrders', slaMetrics.deliveredOrders, 'Completed relief drops']));
  lines.push(formatCsvRow(['SLA_METRIC', 'ReroutingOrders', slaMetrics.reroutingOrders, 'Awaiting detour lock or auto-accept']));
  lines.push(formatCsvRow(['SLA_METRIC', 'EscalatedOrders', slaMetrics.escalatedOrders, 'NDRF boat / air-drop / mutual aid']));
  lines.push(formatCsvRow(['SLA_METRIC', 'FulfillmentRatePct', `${slaMetrics.fulfillmentRatePct}%`, 'Dispatched + Delivered / Total Orders']));
  lines.push(formatCsvRow(['SLA_METRIC', 'AvgEstimatedEtaMin', slaMetrics.avgEstimatedEtaMin, 'Minutes across active sub-dispatches']));
  lines.push(formatCsvRow(['SLA_METRIC', 'ImpassableCorridors', slaMetrics.impassableCorridors, 'Road edges with H >= 85 or WASHED_OUT']));
  lines.push(formatCsvRow(['SLA_METRIC', 'DegradedTelemetryEdges', slaMetrics.degradedTelemetryEdges, 'Edges applying +20 stale-sensor penalty']));
  lines.push(formatCsvRow(['SLA_METRIC', 'RbacDenials', slaMetrics.rbacDenials, 'Recorded 403 least-privilege denials']));
  lines.push(formatCsvRow(['SLA_METRIC', 'RouteCacheHitRatePct', `${slaMetrics.routeCacheHitRatePct}%`, 'A* shortest-safe-path cache efficiency']));

  // Section 2: Filtered Multi-Agent Decision Traces
  lines.push('');
  lines.push(
    formatCsvRow([
      'SECTION',
      'TRACE_ID',
      'ORDER_ID',
      'CREATED_AT_UTC',
      'DISASTER_PROFILE',
      'FSM_TRANSITION',
      'DEGRADED_TELEMETRY',
      'AGENT_PIPELINE_SUMMARY',
      'TRACE_HASH_SHA256',
    ])
  );
  for (const trace of decisionTraces) {
    const pipelineSummary = trace.steps
      .map((s) => `${s.agent}[${s.outcome}]: ${s.summary}`)
      .join(' | ');
    lines.push(
      formatCsvRow([
        'DECISION_TRACE',
        trace.traceId,
        trace.orderId,
        trace.createdAt,
        trace.disasterProfile,
        `${trace.fromState} -> ${trace.toState}`,
        trace.degradedTelemetry ? 'YES' : 'NO',
        pipelineSummary,
        trace.traceHash,
      ])
    );
  }

  // Section 3: Filtered Security & Operational Audit Logs
  lines.push('');
  lines.push(
    formatCsvRow([
      'SECTION',
      'AUDIT_ID',
      'TIMESTAMP_UTC',
      'ACTOR_ID',
      'ROLE',
      'ACTION',
      'RESOURCE_ID',
      'STATE_TRANSITION',
      'SUMMARY_PII_REDACTED',
      'DECISION_TRACE_HASH',
    ])
  );
  for (const rec of auditLogs) {
    lines.push(
      formatCsvRow([
        'SECURITY_AUDIT_LOG',
        rec.id,
        rec.timestamp,
        rec.actorId,
        rec.role,
        rec.action,
        rec.resourceId,
        `${rec.previousState} -> ${rec.nextState}`,
        rec.summary,
        rec.decisionTraceHash,
      ])
    );
  }

  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Compiles filtered decision traces, SLA metrics, and security audit logs
 * into a multi-page formatted PDF summary report using jsPDF.
 */
export async function compileAuditPdfBytes(bundle: AuditExportBundle): Promise<Uint8Array> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 40;
  const contentWidth = pageWidth - marginX * 2;
  let y = 44;

  const ensureSpace = (neededPt: number) => {
    if (y + neededPt > pageHeight - 48) {
      doc.addPage();
      y = 44;
    }
  };

  // Header Banner
  doc.setFillColor(11, 19, 43); // #0B132B Deep Navy
  doc.rect(0, 0, pageWidth, 82, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text('AEGISGRID — DEOC COMPLIANCE & DECISION AUDIT REPORT', marginX, 34);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(
    `${bundle.district}  |  Generated: ${bundle.generatedAt.replace('T', ' ').slice(0, 19)} UTC`,
    marginX,
    52
  );
  doc.text(
    `Exported By: ${bundle.exportedBy.actorId} (${bundle.exportedBy.role})  |  Active Filter: ${bundle.filterQuery || 'NONE (ALL RECORDS)'}`,
    marginX,
    67
  );

  y = 104;
  doc.setTextColor(11, 19, 43);

  // Section 1: Operational SLA Metrics Summary
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('1. Operational SLA & Resilience Metrics', marginX, y);
  y += 8;
  doc.setDrawColor(29, 78, 216);
  doc.setLineWidth(1.2);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 16;

  const { slaMetrics } = bundle;
  const kpiRows: Array<[string, string, string, string]> = [
    [
      'Fulfillment Rate',
      `${slaMetrics.fulfillmentRatePct}% (${slaMetrics.dispatchedOrders + slaMetrics.deliveredOrders}/${slaMetrics.totalOrders})`,
      'Avg Estimated ETA',
      `${slaMetrics.avgEstimatedEtaMin} min`,
    ],
    [
      'Active Rerouting',
      String(slaMetrics.reroutingOrders),
      'Escalated (Air / Boat)',
      String(slaMetrics.escalatedOrders),
    ],
    [
      'Impassable Corridors',
      String(slaMetrics.impassableCorridors),
      'Degraded Telemetry Edges',
      String(slaMetrics.degradedTelemetryEdges),
    ],
    [
      'RBAC 403 Denials',
      String(slaMetrics.rbacDenials),
      'A* Route Cache Hit Rate',
      `${slaMetrics.routeCacheHitRatePct}%`,
    ],
  ];

  doc.setFontSize(9);
  for (const [k1, v1, k2, v2] of kpiRows) {
    ensureSpace(22);
    doc.setFillColor(248, 250, 252);
    doc.rect(marginX, y - 11, contentWidth, 18, 'F');
    doc.setDrawColor(213, 220, 230);
    doc.rect(marginX, y - 11, contentWidth, 18, 'S');
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(51, 65, 85);
    doc.text(k1, marginX + 6, y + 1);
    doc.setFont('courier', 'bold');
    doc.setTextColor(11, 19, 43);
    doc.text(v1, marginX + 128, y + 1);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(51, 65, 85);
    doc.text(k2, marginX + 275, y + 1);
    doc.setFont('courier', 'bold');
    doc.setTextColor(11, 19, 43);
    doc.text(v2, marginX + 412, y + 1);
    y += 22;
  }

  // Section 2: Filtered Multi-Agent Decision Traces
  y += 10;
  ensureSpace(44);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(11, 19, 43);
  doc.text(`2. Multi-Agent Decision Traces (${bundle.decisionTraces.length} matched)`, marginX, y);
  y += 8;
  doc.setDrawColor(29, 78, 216);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 15;

  if (bundle.decisionTraces.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.setTextColor(71, 85, 105);
    doc.text('No multi-agent decision traces match the active search filter.', marginX, y);
    y += 18;
  } else {
    for (const trace of bundle.decisionTraces.slice(0, 40)) {
      const stepLines = trace.steps.map(
        (step) => `- ${step.agent} [${step.outcome}, ${step.durationMs}ms]: ${step.summary}`
      );
      const wrappedSteps = stepLines.flatMap((line) =>
        doc.splitTextToSize(line, contentWidth - 16) as string[]
      );
      const blockHeight = 32 + wrappedSteps.length * 11 + 10;
      ensureSpace(blockHeight);

      doc.setFillColor(239, 246, 255);
      doc.rect(marginX, y - 10, contentWidth, 24, 'F');
      doc.setFont('courier', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(11, 19, 43);
      doc.text(
        `${trace.traceId} | Order ${trace.orderId} | ${trace.fromState} -> ${trace.toState} | ${trace.disasterProfile}`,
        marginX + 6,
        y + 1
      );
      doc.setFont('courier', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(71, 85, 105);
      doc.text(
        `UTC: ${trace.createdAt.replace('T', ' ').slice(0, 19)} | Degraded: ${trace.degradedTelemetry ? 'YES' : 'NO'} | SHA-256: ${trace.traceHash.slice(0, 24)}...`,
        marginX + 6,
        y + 11
      );
      y += 22;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(30, 41, 59);
      for (const sLine of wrappedSteps) {
        ensureSpace(14);
        doc.text(sLine, marginX + 10, y);
        y += 11;
      }
      y += 8;
    }
  }

  // Section 3: Filtered Security & Operational Audit Ledger
  y += 6;
  ensureSpace(44);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(11, 19, 43);
  doc.text(`3. Immutable Security Audit Ledger (${bundle.auditLogs.length} matched, PII-Redacted)`, marginX, y);
  y += 8;
  doc.setDrawColor(29, 78, 216);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 15;

  if (bundle.auditLogs.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.setTextColor(71, 85, 105);
    doc.text('No security audit entries match the active search filter.', marginX, y);
  } else {
    for (const rec of bundle.auditLogs.slice(0, 80)) {
      const summaryLines = doc.splitTextToSize(rec.summary, contentWidth - 12) as string[];
      const entryHeight = 24 + summaryLines.length * 11 + 8;
      ensureSpace(entryHeight);

      doc.setFont('courier', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(11, 19, 43);
      doc.text(
        `${rec.timestamp.replace('T', ' ').slice(0, 19)} UTC | ${rec.action} | ${rec.resourceId} (${rec.previousState} -> ${rec.nextState})`,
        marginX,
        y
      );
      y += 11;

      doc.setFont('courier', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(71, 85, 105);
      doc.text(
        `Actor: ${rec.actorId} (${rec.role}) | SHA-256: ${rec.decisionTraceHash.slice(0, 24)}...`,
        marginX,
        y
      );
      y += 11;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(30, 41, 59);
      for (const sLine of summaryLines) {
        ensureSpace(14);
        doc.text(sLine, marginX + 6, y);
        y += 11;
      }

      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.5);
      doc.line(marginX, y + 1, pageWidth - marginX, y + 1);
      y += 9;
    }
  }

  // Footer page numbering
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `AegisGrid Compliance Export — Strictly Read-Only Audit Record — Page ${p} of ${totalPages}`,
      marginX,
      pageHeight - 22
    );
  }

  const arrayBuffer = doc.output('arraybuffer');
  return new Uint8Array(arrayBuffer);
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadAuditCsv(bundle: AuditExportBundle): string {
  const csvText = compileAuditCsv(bundle);
  const filename = buildExportFilename('csv', bundle.generatedAt);
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
  triggerBlobDownload(blob, filename);
  return filename;
}

export async function downloadAuditPdf(bundle: AuditExportBundle): Promise<string> {
  const pdfBytes = await compileAuditPdfBytes(bundle);
  const filename = buildExportFilename('pdf', bundle.generatedAt);
  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  const blob = new Blob([copy.buffer], { type: 'application/pdf' });
  triggerBlobDownload(blob, filename);
  return filename;
}
