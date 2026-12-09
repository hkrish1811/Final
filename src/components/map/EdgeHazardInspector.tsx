import { memo } from 'react';
import type { RoadEdge } from '../../../shared/types/domain.ts';
import { getEdgeVisual } from './map-utils.ts';

interface EdgeHazardInspectorProps {
  selectedEdge: RoadEdge;
  effectiveSliderVal: number;
  canSimulateHazard: boolean;
  onChangeDraft: (next: number) => void;
  onCommitHazard: () => void;
  onDenySimulate: () => void;
}

export const EdgeHazardInspector = memo(function EdgeHazardInspector({
  selectedEdge,
  effectiveSliderVal,
  canSimulateHazard,
  onChangeDraft,
  onCommitHazard,
  onDenySimulate,
}: EdgeHazardInspectorProps) {
  const severityLabel =
    effectiveSliderVal >= 85
      ? 'impassable'
      : effectiveSliderVal >= 40
        ? 'caution'
        : 'safe';

  return (
    <div className="mt-3.5 flex flex-wrap items-end gap-4 rounded-[14px] border border-[#26364A] bg-[#0A1420] p-3.5">
      <div className="min-w-0 flex-[1_1_240px]">
        <div className="lbl">Selected edge</div>
        <div className="font-mono text-lg font-semibold text-[#EAF1F8]">
          {selectedEdge.id}{' '}
          <span className="text-[13px] text-[#9FB0C3]">
            {selectedEdge.from} ↔ {selectedEdge.to}
          </span>
        </div>
        <div className="mt-1 font-mono text-[13px] text-[#C9D6E3]">
          {getEdgeVisual(selectedEdge).statusText}
          {selectedEdge.sensorStale ? ' · +20 stale penalty' : ''}
        </div>
        <div className="mt-1 font-mono text-xs text-[#9FB0C3]">
          Van H_max 50 · 4x4 H_max 80 ·{' '}
          {selectedEdge.isLowLying
            ? 'low-lying'
            : selectedEdge.slopeGradientPct >= 10
              ? 'steep slope'
              : 'upland'}{' '}
          ({selectedEdge.distanceKm} km)
        </div>
      </div>

      <div className="flex-[1_1_260px]">
        <label className="lbl" htmlFor="hz-slide">
          Simulate hazard on {selectedEdge.id} · H = {effectiveSliderVal}
        </label>
        <input
          id="hz-slide"
          type="range"
          min={0}
          max={100}
          step={1}
          value={effectiveSliderVal}
          aria-valuetext={`Hazard score ${effectiveSliderVal} out of 100 on ${selectedEdge.id}, ${severityLabel}`}
          aria-disabled={!canSimulateHazard}
          onChange={(e) => {
            if (!canSimulateHazard) {
              onDenySimulate();
              return;
            }
            onChangeDraft(Number.parseInt(e.target.value, 10));
          }}
          onMouseUp={onCommitHazard}
          onTouchEnd={onCommitHazard}
          onKeyUp={onCommitHazard}
          className="min-h-[44px] w-full cursor-pointer accent-[#FFB703]"
        />
      </div>
    </div>
  );
});
