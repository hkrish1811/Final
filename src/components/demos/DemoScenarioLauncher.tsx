export type DemoScenarioId =
  | 'BRIDGE_WASHOUT_REROUTE'
  | 'SPLIT_COLD_CHAIN_MEDICAL'
  | 'LANDSLIDE_ISOLATION_ESCALATION'
  | 'CONCURRENT_RESOURCE_CONTENTION'
  | 'STALE_SENSOR_FALLBACK'
  | 'RESET_DISTRICT';

interface DemoScenarioLauncherProps {
  canRunSimulations: boolean;
  runningScenario: DemoScenarioId | null;
  runNote: string;
  onRunScenario: (scenario: DemoScenarioId) => Promise<void>;
  onDenyAction: (action: string) => void;
}

export function DemoScenarioLauncher({
  canRunSimulations,
  runningScenario,
  runNote,
  onRunScenario,
  onDenyAction,
}: DemoScenarioLauncherProps) {
  const isRunning = runningScenario !== null;

  const trigger = (scenario: DemoScenarioId) => {
    if (!canRunSimulations) {
      onDenyAction('order:create');
      return;
    }
    if (isRunning) return;
    void onRunScenario(scenario);
  };

  return (
    <section className="tile flex-[1_1_320px]" aria-labelledby="demo-h">
      <h2 id="demo-h" className="h2-label">
        One-click demo scenarios
      </h2>

      <div className="flex flex-col gap-2.5">
        <button
          type="button"
          onClick={() => trigger('BRIDGE_WASHOUT_REROUTE')}
          aria-disabled={isRunning}
          className="btn !min-h-[64px] !flex-col !items-start !justify-start !gap-0.5 !border-[#4CC9F0] !bg-[#4CC9F0] !px-3.5 !py-2.5 !text-[#04141C] hover:!bg-[#72D6F5]"
        >
          <span className="text-base font-bold">
            {runningScenario === 'BRIDGE_WASHOUT_REROUTE'
              ? '1 · Running Bridge Washout…'
              : '1 · Bridge Washout Reroute'}
          </span>
          <span className="text-xs font-medium">
            500 water kits · culvert collapse on E-14 at 40%
          </span>
        </button>

        <button
          type="button"
          onClick={() => trigger('SPLIT_COLD_CHAIN_MEDICAL')}
          aria-disabled={isRunning}
          className="btn !min-h-[64px] !flex-col !items-start !justify-start !gap-0.5 !border-[#FFB703] !bg-[#FFB703] !px-3.5 !py-2.5 !text-[#1A1200] hover:!bg-[#FFC93C]"
        >
          <span className="text-base font-bold">
            {runningScenario === 'SPLIT_COLD_CHAIN_MEDICAL'
              ? '2 · Running Split Cold-Chain…'
              : '2 · Split Cold-Chain Medical Dispatch'}
          </span>
          <span className="text-xs font-medium">
            200 insulin + 1,000 rations · 3 hubs, refrigerated medical fleet
          </span>
        </button>

        <button
          type="button"
          onClick={() => trigger('LANDSLIDE_ISOLATION_ESCALATION')}
          aria-disabled={isRunning}
          className="btn !min-h-[64px] !flex-col !items-start !justify-start !gap-0.5 !border-[#B794FF] !bg-[#B794FF] !px-3.5 !py-2.5 !text-[#12062B] hover:!bg-[#CBB0FF]"
        >
          <span className="text-base font-bold">
            {runningScenario === 'LANDSLIDE_ISOLATION_ESCALATION'
              ? '3 · Running Landslide Isolation…'
              : '3 · Landslide Isolation Escalation'}
          </span>
          <span className="text-xs font-medium">
            Vellarimala Hill Camp · every ingress road H ≥ 85
          </span>
        </button>

        <button
          type="button"
          onClick={() => trigger('RESET_DISTRICT')}
          aria-disabled={isRunning}
          className="btn self-start"
        >
          {runningScenario === 'RESET_DISTRICT' ? 'Resetting…' : 'Reset simulation'}
        </button>
      </div>

      <div className="mt-2.5 font-mono text-xs text-[#9FB0C3]">
        {runNote || 'Pick a scenario. Everything below is computed live by the 5-agent backend engine.'}
      </div>
    </section>
  );
}
