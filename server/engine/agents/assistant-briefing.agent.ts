import crypto from 'node:crypto';
import type { DecisionTrace, OperationalBriefing } from '../../../shared/types/agents.ts';
import { OrderState } from '../../../shared/types/domain.ts';
import { synthesizeBriefingWithGemini } from '../../services/gemini.service.ts';

export interface BriefingContext {
  campName: string;
  headlineHint: string;
  etaDeltaMin: number;
  riskScore: number;
  recommendedAction: string;
  extraTags?: string[];
  preferOfflineDeterministic?: boolean;
}

function buildDeterministicBriefing(
  trace: DecisionTrace,
  ctx: BriefingContext
): OperationalBriefing {
  const rejected = Array.from(
    new Set(trace.steps.flatMap((s) => s.rejectedAlternatives))
  ).slice(0, 5);

  const summarySentences = trace.steps
    .map((s) => `${s.agent}: ${s.summary}.`)
    .join(' ');

  const severity: OperationalBriefing['severity'] =
    trace.toState === OrderState.ESCALATED || trace.toState === OrderState.REROUTING
      ? 'CRITICAL'
      : trace.degradedTelemetry || ctx.riskScore >= 55
        ? 'WARNING'
        : 'INFO';

  const tags = new Set<string>(ctx.extraTags ?? []);
  if (trace.degradedTelemetry) {
    tags.add('DEGRADED_TELEMETRY');
  }
  if (trace.toState === OrderState.ESCALATED) {
    tags.add('NDRF_ESCALATION');
  }
  if (trace.toState === OrderState.REROUTING) {
    tags.add('AUTONOMOUS_REROUTE');
  }

  return {
    id: `BRF-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    orderId: trace.orderId,
    traceId: trace.traceId,
    createdAt: new Date().toISOString(),
    source: 'DETERMINISTIC_FALLBACK',
    severity,
    headline: ctx.headlineHint,
    rationale: summarySentences,
    rejectedAlternatives: rejected,
    riskScore: ctx.riskScore,
    etaDeltaMin: ctx.etaDeltaMin,
    recommendedAction: ctx.recommendedAction,
    tags: Array.from(tags),
  };
}

export async function generateOperationalBriefing(
  trace: DecisionTrace,
  ctx: BriefingContext
): Promise<OperationalBriefing> {
  const deterministic = buildDeterministicBriefing(trace, ctx);

  if (ctx.preferOfflineDeterministic || process.env.NODE_ENV === 'test') {
    return deterministic;
  }

  const contextSummary = `Camp=${ctx.campName}; Transition=${trace.fromState}->${trace.toState}; Risk=${ctx.riskScore}/100; ETA_Delta=${ctx.etaDeltaMin >= 0 ? `+${ctx.etaDeltaMin}` : ctx.etaDeltaMin}m; DegradedTelemetry=${trace.degradedTelemetry}`;
  const aiResult = await synthesizeBriefingWithGemini(trace, contextSummary);

  if (!aiResult.ok) {
    return deterministic;
  }

  const mergedTags = Array.from(new Set([...deterministic.tags, ...aiResult.data.tags])).slice(0, 6);

  return {
    ...deterministic,
    source: 'GEMINI_FLASH',
    headline: aiResult.data.headline,
    rationale: aiResult.data.rationale,
    rejectedAlternatives:
      aiResult.data.rejectedAlternatives.length > 0
        ? aiResult.data.rejectedAlternatives
        : deterministic.rejectedAlternatives,
    recommendedAction: aiResult.data.recommendedAction,
    tags: mergedTags,
  };
}
