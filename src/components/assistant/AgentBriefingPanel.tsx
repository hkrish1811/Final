import type { AgentName, DecisionTrace, OperationalBriefing } from '../../../shared/types/agents.ts';

interface AgentBriefingPanelProps {
  briefings: OperationalBriefing[];
  recentTraces: DecisionTrace[];
  degradedTelemetry: boolean;
}

const ALL_AGENTS: ReadonlyArray<AgentName> = [
  'WeatherHazardAgent',
  'InventoryAllocationAgent',
  'RouteSafetyAgent',
  'DispatchCoordinatorAgent',
  'AssistantBriefingAgent',
];

const AGENT_BORDER_COLOR: Record<AgentName, string> = {
  WeatherHazardAgent: '#4CC9F0',
  InventoryAllocationAgent: '#FFB703',
  RouteSafetyAgent: '#C6FF4A',
  DispatchCoordinatorAgent: '#D9B8FF',
  AssistantBriefingAgent: '#FF8FD8',
};

export function AgentBriefingPanel({
  briefings,
  recentTraces,
  degradedTelemetry,
}: AgentBriefingPanelProps) {
  const latestBriefing = briefings[0] ?? null;

  const feedEntries = recentTraces
    .flatMap((trace) =>
      trace.steps.map((step, index) => ({
        key: `${trace.traceId}-${index}`,
        time: step.timestamp.slice(11, 19),
        agent: step.agent,
        outcome: step.outcome,
        text: `[${trace.orderId}] ${step.summary}`,
      }))
    )
    .slice(0, 24);

  const activeAgent: AgentName | null = feedEntries[0]?.agent ?? (latestBriefing ? 'AssistantBriefingAgent' : null);

  const rationaleLines = latestBriefing
    ? latestBriefing.rationale
        .split(/(?<=\.)\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : [
        'All five agents are online and the hazard field is fresh.',
        'Launch a demo scenario to watch hub, vehicle and route decisions explained here, including every rejected alternative.',
      ];

  return (
    <aside
      aria-labelledby="ast-h"
      className="flex min-w-0 flex-[1_1_360px] flex-col gap-4"
    >
      {/* Assistant Briefing Tile */}
      <section className="tile !border-[#5B46A8] !bg-[#14102A]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="ast-h" className="h2-label !mb-0 !text-[#D9B8FF]">
            Assistant briefing
          </h2>
          <span className="chip !bg-[#0A1420] !text-[#C9D6E3]">
            {latestBriefing?.source === 'GEMINI_FLASH' ? 'GEMINI FLASH' : 'TEMPLATE · OFFLINE'}
          </span>
        </div>

        <div className="mt-3 mb-2 font-display text-xl font-bold leading-snug text-[#EAF1F8]">
          {latestBriefing?.headline ?? 'Standing by. No active orders.'}
        </div>

        {(degradedTelemetry || latestBriefing?.tags.includes('DEGRADED_TELEMETRY')) && (
          <span className="chip mb-2 !border-[#FFB703] !bg-[#3A2A00] !text-[#FFD166]">
            DEGRADED_TELEMETRY
          </span>
        )}

        <ul className="mt-2 flex list-disc flex-col gap-2 pl-[18px] text-sm leading-relaxed text-[#E4DCF5]">
          {rationaleLines.map((line, idx) => (
            <li key={idx}>{line}</li>
          ))}
          {latestBriefing?.recommendedAction && (
            <li className="text-[#FFD166]">{latestBriefing.recommendedAction}</li>
          )}
        </ul>

        {latestBriefing && latestBriefing.rejectedAlternatives.length > 0 && (
          <>
            <div className="lbl !mt-3.5 !text-[#D9B8FF]">Rejected alternatives</div>
            <ul className="flex list-disc flex-col gap-1.5 pl-[18px] font-mono text-xs text-[#C9B8E6]">
              {latestBriefing.rejectedAlternatives.map((alt, idx) => (
                <li key={idx}>{alt}</li>
              ))}
            </ul>
          </>
        )}
      </section>

      {/* Agent Relay Tile */}
      <section className="tile" aria-label="Agent relay">
        <h2 className="h2-label">Agent relay</h2>
        <div className="flex flex-wrap gap-2">
          {ALL_AGENTS.map((agent) => {
            const isActive = activeAgent === agent;
            return (
              <span
                key={agent}
                className={`chip ${
                  isActive
                    ? '!border-[#FFD166] !bg-[#FFD166] !text-[#1A1200]'
                    : '!bg-[#0A1420] !text-[#9FB0C3]'
                }`}
              >
                {isActive ? '●' : '○'} {agent.replace('Agent', '')}
              </span>
            );
          })}
        </div>
      </section>

      {/* Live Decision Feed Tile */}
      <section className="tile" aria-labelledby="feed-h">
        <h2 id="feed-h" className="h2-label">
          Live decision feed
        </h2>
        <div
          role="log"
          aria-live="polite"
          aria-atomic="false"
          className="eoc-scroll flex max-h-[420px] flex-col gap-2 overflow-y-auto"
        >
          {feedEntries.length === 0 ? (
            <div className="font-mono text-xs text-[#9FB0C3]">
              Agents are idle. Launch a demo scenario.
            </div>
          ) : (
            feedEntries.map((entry) => {
              const isCritical = entry.outcome === 'ESCALATED' || entry.outcome === 'WARNING';
              const accentColor = AGENT_BORDER_COLOR[entry.agent];
              return (
                <div
                  key={entry.key}
                  className="rounded-[12px] border px-3 py-2.5"
                  style={{
                    borderColor: isCritical ? '#FF5C7A' : `${accentColor}66`,
                    backgroundColor: isCritical ? '#3A0F1A' : '#16212F',
                  }}
                >
                  <div className="font-mono text-[11px] opacity-85">
                    {entry.time} · {entry.agent}
                  </div>
                  <div className="mt-0.5 text-[13px] leading-snug text-[#EAF1F8]">{entry.text}</div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </aside>
  );
}
