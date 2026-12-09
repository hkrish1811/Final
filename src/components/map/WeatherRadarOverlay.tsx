import { memo } from 'react';
import { CloudRain, Pause, Play, RefreshCw } from 'lucide-react';
import type {
  WeatherRadarCell,
  WeatherRadarFeed,
  WeatherRadarFrame,
} from '../../../shared/types/domain.ts';

const INTENSITY_PALETTE: Record<
  WeatherRadarCell['intensity'],
  { core: string; mid: string; outer: string; stroke: string; text: string }
> = {
  LIGHT: {
    core: '#38BDF8',
    mid: '#4CC9F0',
    outer: '#0C4A6E',
    stroke: '#4CC9F0',
    text: '#BAE6FD',
  },
  MODERATE: {
    core: '#3B82F6',
    mid: '#60A5FA',
    outer: '#1E3A8A',
    stroke: '#60A5FA',
    text: '#DBEAFE',
  },
  HEAVY: {
    core: '#FFB703',
    mid: '#F59E0B',
    outer: '#78350F',
    stroke: '#FFB703',
    text: '#FEF08A',
  },
  EXTREME: {
    core: '#FF5C7A',
    mid: '#F97316',
    outer: '#7F1D1D',
    stroke: '#FF5C7A',
    text: '#FFD6DD',
  },
};

interface WeatherRadarSvgLayerProps {
  frame: WeatherRadarFrame;
  opacityPct: number;
}

/**
 * Renders animated Doppler precipitation heatmap cells inside the dark district SVG coordinate space.
 * Positioned beneath road edges & nodes so corridors and moving convoys stay high-contrast.
 */
export const WeatherRadarSvgLayer = memo(function WeatherRadarSvgLayer({
  frame,
  opacityPct,
}: WeatherRadarSvgLayerProps) {
  const clampedOpacity = Math.max(0.08, Math.min(0.95, opacityPct / 100));

  return (
    <g
      aria-label={`Weather radar heatmap for ${frame.label}, peak ${frame.peakRainfallMmHr} mm/hr`}
      opacity={clampedOpacity}
      className="transition-opacity duration-200 ease-out"
    >
      <defs>
        {frame.cells.map((cell) => {
          const colors = INTENSITY_PALETTE[cell.intensity];
          return (
            <radialGradient
              key={`grad-${cell.id}`}
              id={`radar-grad-${cell.id}`}
              cx="50%"
              cy="50%"
              r="50%"
            >
              <stop offset="0%" stopColor={colors.core} stopOpacity="0.72" />
              <stop offset="48%" stopColor={colors.mid} stopOpacity="0.42" />
              <stop offset="82%" stopColor={colors.outer} stopOpacity="0.18" />
              <stop offset="100%" stopColor={colors.outer} stopOpacity="0" />
            </radialGradient>
          );
        })}
      </defs>

      {/* Subtle Doppler concentric range rings */}
      <g opacity="0.22" pointerEvents="none">
        <circle cx="450" cy="250" r="130" fill="none" stroke="#4CC9F0" strokeWidth="1" strokeDasharray="4 6" />
        <circle cx="450" cy="250" r="245" fill="none" stroke="#4CC9F0" strokeWidth="1" strokeDasharray="4 6" />
        <circle cx="450" cy="250" r="365" fill="none" stroke="#4CC9F0" strokeWidth="1" strokeDasharray="4 6" />
      </g>

      {/* Precipitation heatmap cells */}
      {frame.cells.map((cell) => {
        const colors = INTENSITY_PALETTE[cell.intensity];
        return (
          <g
            key={cell.id}
            transform={`translate(${cell.cx}, ${cell.cy}) rotate(${cell.rotationDeg})`}
            className="transition-transform duration-300 ease-out"
          >
            <ellipse
              cx={0}
              cy={0}
              rx={cell.rx}
              ry={cell.ry}
              fill={`url(#radar-grad-${cell.id})`}
            />
            <ellipse
              cx={0}
              cy={0}
              rx={Math.round(cell.rx * 0.46)}
              ry={Math.round(cell.ry * 0.46)}
              fill="none"
              stroke={colors.stroke}
              strokeWidth={cell.intensity === 'EXTREME' ? 1.8 : 1.1}
              strokeDasharray={cell.intensity === 'EXTREME' ? '5 3' : '3 4'}
              opacity="0.72"
            />
            <g transform={`rotate(${-cell.rotationDeg})`}>
              <rect
                x="-36"
                y="-11"
                width="72"
                height="20"
                rx="4"
                fill="#0A1420"
                fillOpacity="0.86"
                stroke={colors.stroke}
                strokeWidth="1"
              />
              <text
                x="0"
                y="3"
                textAnchor="middle"
                fontSize="9.5"
                fontWeight="600"
                fill={colors.text}
                className="font-mono"
              >
                {cell.rainfallMmHr} mm/hr
              </text>
            </g>
          </g>
        );
      })}
    </g>
  );
});

interface WeatherRadarControlBarProps {
  feed: WeatherRadarFeed | null;
  loading: boolean;
  error: string | null;
  frameIndex: number;
  opacityPct: number;
  isPlaying: boolean;
  onChangeFrameIndex: (idx: number) => void;
  onChangeOpacityPct: (val: number) => void;
  onTogglePlay: () => void;
  onRefresh: () => void;
}

/**
 * Dark-mode meteorological radar control strip matching the uploaded AegisGrid Command Center palette.
 */
export function WeatherRadarControlBar({
  feed,
  loading,
  error,
  frameIndex,
  opacityPct,
  isPlaying,
  onChangeFrameIndex,
  onChangeOpacityPct,
  onTogglePlay,
  onRefresh,
}: WeatherRadarControlBarProps) {
  if (error) {
    return (
      <div
        role="alert"
        className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[#FF5C7A] bg-[#2A0A12] px-4 py-2.5 font-mono text-xs text-[#FFB3C0]"
      >
        <span>Radar telemetry unavailable: {error}</span>
        <button
          type="button"
          onClick={onRefresh}
          className="btn !min-h-[38px] !border-[#FF5C7A] !bg-[#16212F] !px-3 !text-xs"
        >
          Retry radar feed
        </button>
      </div>
    );
  }

  const frames = feed?.frames ?? [];
  const activeFrame = frames[frameIndex] ?? frames[0] ?? null;

  return (
    <div
      aria-label="Weather radar controls"
      className="mb-3 space-y-2.5 rounded-[14px] border border-[#26364A] bg-[#0A1420] px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-xs text-[#C9D6E3]">
          <span className="inline-flex items-center gap-1.5 font-display font-bold text-[#4CC9F0]">
            <CloudRain className="h-4 w-4" aria-hidden="true" />
            Doppler Precipitation Radar
          </span>
          <span aria-hidden="true" className="text-[#3A4E66]">·</span>
          {loading && !activeFrame ? (
            <span className="text-[#9FB0C3]">Loading meteorological feed…</span>
          ) : activeFrame ? (
            <>
              <span className="font-semibold text-[#EAF1F8]">{activeFrame.label}</span>
              <span aria-hidden="true" className="text-[#3A4E66]">·</span>
              <span className="tabular-nums">
                Peak <strong className="text-[#FFB703]">{activeFrame.peakRainfallMmHr} mm/hr</strong>
              </span>
              <span aria-hidden="true" className="text-[#3A4E66]">·</span>
              <span className="tabular-nums text-[#9FB0C3]">
                Gusts {activeFrame.maxWindGustKmHr} km/h ({activeFrame.stormVectorLabel})
              </span>
            </>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!activeFrame}
            onClick={onTogglePlay}
            aria-label={isPlaying ? 'Pause radar timeline animation' : 'Play radar timeline animation'}
            className={`btn !min-h-[38px] !px-3 !text-xs ${
              isPlaying ? '!border-[#4CC9F0] !bg-[#4CC9F0] !text-[#04141C]' : ''
            }`}
          >
            {isPlaying ? (
              <>
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                Pause
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                Animate
              </>
            )}
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            aria-label="Refresh radar telemetry feed"
            className="btn !min-h-[38px] !min-w-[38px] !px-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
        </div>
      </div>

      {frames.length > 0 && activeFrame && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12 md:items-center">
          <div className="md:col-span-7">
            <div className="flex items-center justify-between font-mono text-[11px] text-[#9FB0C3]">
              <label htmlFor="radar-time-slider">
                RADAR TIMELINE ({activeFrame.isForecast ? 'FORECAST' : 'OBSERVED'})
              </label>
              <span className="tabular-nums text-[#EAF1F8]">
                {activeFrame.observedAt.replace('T', ' ').slice(11, 16)} UTC
              </span>
            </div>
            <input
              id="radar-time-slider"
              type="range"
              min={0}
              max={frames.length - 1}
              step={1}
              value={frameIndex}
              aria-valuetext={`${activeFrame.label}, peak rainfall ${activeFrame.peakRainfallMmHr} millimeters per hour`}
              onChange={(e) => onChangeFrameIndex(Number.parseInt(e.target.value, 10))}
              className="mt-1 h-2 w-full cursor-pointer accent-[#4CC9F0]"
            />
            <div className="mt-0.5 flex justify-between font-mono text-[10px] tabular-nums text-[#9FB0C3]">
              <span>T-60m</span>
              <span>T-20m</span>
              <span className="font-bold text-[#4CC9F0]">LIVE</span>
              <span>T+20m</span>
              <span>T+60m</span>
            </div>
          </div>

          <div className="md:col-span-3">
            <div className="flex items-center justify-between font-mono text-[11px] text-[#9FB0C3]">
              <label htmlFor="radar-opacity-slider">OPACITY</label>
              <span className="tabular-nums text-[#EAF1F8]">{opacityPct}%</span>
            </div>
            <input
              id="radar-opacity-slider"
              type="range"
              min={15}
              max={95}
              step={5}
              value={opacityPct}
              aria-valuetext={`${opacityPct} percent opacity`}
              onChange={(e) => onChangeOpacityPct(Number.parseInt(e.target.value, 10))}
              className="mt-1 h-2 w-full cursor-pointer accent-[#FFB703]"
            />
          </div>

          <div className="md:col-span-2">
            <p className="font-mono text-[10px] text-[#9FB0C3]">INTENSITY (MM/HR)</p>
            <div className="mt-1 grid grid-cols-4 gap-1 text-center font-mono text-[10px] font-semibold tabular-nums">
              <span className="rounded bg-[#0C4A6E] py-0.5 text-[#BAE6FD]">15</span>
              <span className="rounded bg-[#2563EB] py-0.5 text-white">30</span>
              <span className="rounded bg-[#FFB703] py-0.5 text-[#1A1200]">60</span>
              <span className="rounded bg-[#FF5C7A] py-0.5 text-[#1B0007]">95+</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
