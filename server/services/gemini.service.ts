import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { DecisionTrace } from '../../shared/types/agents.ts';
import { GeminiBriefingOutputSchema } from '../../shared/schemas/telemetry.schema.ts';
import { logger } from '../utils/logger.ts';

export interface SynthesizedBriefingFields {
  headline: string;
  rationale: string;
  rejectedAlternatives: string[];
  recommendedAction: string;
  tags: string[];
}

export interface GeminiSynthesisResult {
  ok: true;
  data: SynthesizedBriefingFields;
}

export interface GeminiSynthesisFailure {
  ok: false;
  reason: string;
}

let cachedClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY' || apiKey.trim().length < 10) {
    return null;
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

export async function synthesizeBriefingWithGemini(
  trace: DecisionTrace,
  contextSummary: string
): Promise<GeminiSynthesisResult | GeminiSynthesisFailure> {
  const client = getGeminiClient();
  if (!client) {
    return { ok: false, reason: 'GEMINI_API_KEY_NOT_CONFIGURED' };
  }

  try {
    const prompt = [
      'Translate this deterministic disaster-logistics decision trace into a crisp Incident Commander briefing.',
      'Be factual, cite exact warehouse IDs, vehicle callsigns, edge IDs, and hazard scores from the trace.',
      'Never invent data not present in the trace.',
      `Context: ${contextSummary}`,
      `DecisionTrace JSON: ${JSON.stringify(trace)}`,
    ].join('\n\n');

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('GEMINI_TIMEOUT')), 4500);
    });

    const response = await Promise.race([
      client.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction:
            'You are AegisGrid AssistantBriefingAgent for a District Emergency Operations Centre. Produce concise, authoritative operational briefings in JSON matching the exact schema.',
          responseMimeType: 'application/json',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              headline: { type: Type.STRING, description: 'Concise operational headline under 140 chars' },
              rationale: {
                type: Type.STRING,
                description: '2-3 sentence explanation of why hub, vehicle, and route were selected or escalated',
              },
              rejectedAlternatives: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'List of concrete rejected hubs, vehicles, or blocked road edges',
              },
              recommendedAction: {
                type: Type.STRING,
                description: 'Clear next action for the Incident Commander or Dispatcher',
              },
              tags: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Up to 4 short operational tags such as SPLIT_COLD_CHAIN or DEGRADED_TELEMETRY',
              },
            },
            required: ['headline', 'rationale', 'rejectedAlternatives', 'recommendedAction', 'tags'],
          },
        },
      }),
      timeoutPromise,
    ]);

    const rawText = (response.text ?? '').trim();
    if (!rawText) {
      return { ok: false, reason: 'EMPTY_GEMINI_RESPONSE' };
    }

    const parsedUnknown: unknown = JSON.parse(rawText);
    const validated = GeminiBriefingOutputSchema.safeParse(parsedUnknown);
    if (!validated.success) {
      logger.warn('Gemini briefing output failed strict Zod validation', {
        issues: validated.error.issues.map((i) => i.message),
      });
      return { ok: false, reason: 'GEMINI_SCHEMA_MISMATCH' };
    }

    return { ok: true, data: validated.data };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'UNKNOWN_GEMINI_ERROR';
    logger.warn('Gemini synthesis unavailable; falling back to deterministic briefing', {
      reason: message,
    });
    return { ok: false, reason: message };
  }
}
