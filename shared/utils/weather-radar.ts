import type {
  RoadEdge,
  WeatherRadarCell,
  WeatherRadarFeed,
  WeatherRadarFrame,
} from '../types/domain.ts';

function classifyRainIntensity(rainMmHr: number): WeatherRadarCell['intensity'] {
  if (rainMmHr >= 95) return 'EXTREME';
  if (rainMmHr >= 60) return 'HEAVY';
  if (rainMmHr >= 30) return 'MODERATE';
  return 'LIGHT';
}

/**
 * Shared deterministic Doppler precipitation radar synthesizer used by both the
 * Express telemetry endpoint and the static-host browser runtime.
 */
export function buildWeatherRadarFeed(
  edges: ReadonlyArray<RoadEdge>,
  nowMs: number = Date.now()
): WeatherRadarFeed {
  const offsetsMin = [-60, -40, -20, 0, 20, 40, 60];
  const e14 = edges.find((e) => e.id === 'E-14');
  const e41 = edges.find((e) => e.id === 'E-41');
  const e42 = edges.find((e) => e.id === 'E-42');

  const culvertActive = Boolean(e14 && (e14.impassable || e14.hazardScore >= 70));
  const slopeActive = Boolean(
    (e41 && (e41.impassable || e41.hazardScore >= 75)) ||
      (e42 && (e42.impassable || e42.hazardScore >= 75))
  );

  const frames: WeatherRadarFrame[] = offsetsMin.map((offsetMin, frameIndex) => {
    const step = frameIndex - 3;
    const cells: WeatherRadarCell[] = [
      {
        id: `CELL-KABINI-${frameIndex}`,
        sector: 'CENTRAL_VALLEY',
        cx: Math.round(470 + step * 36),
        cy: Math.round(230 - step * 14),
        rx: culvertActive ? 155 : 120,
        ry: culvertActive ? 98 : 76,
        rotationDeg: -16,
        rainfallMmHr: Math.max(
          14,
          Math.round((culvertActive ? 118 : 54) - Math.abs(step) * 8 + (step > 0 ? 6 : 0))
        ),
        windGustKmHr: Math.round((culvertActive ? 68 : 42) - Math.abs(step) * 3),
        intensity: 'MODERATE',
        label: 'Kabini Basin Squall Core',
      },
      {
        id: `CELL-DELTA-${frameIndex}`,
        sector: 'RIVER_DELTA',
        cx: Math.round(275 + step * 32),
        cy: Math.round(355 - step * 18),
        rx: 145,
        ry: 88,
        rotationDeg: -22,
        rainfallMmHr: Math.max(12, Math.round(48 + step * 5 - Math.abs(step - 1) * 4)),
        windGustKmHr: Math.round(38 + Math.max(0, step) * 3),
        intensity: 'MODERATE',
        label: 'Banasura Lowland Feeder Band',
      },
      {
        id: `CELL-GHAT-${frameIndex}`,
        sector: 'EAST_HIGHLANDS',
        cx: Math.round(730 + step * 20),
        cy: Math.round(335 - step * 10),
        rx: slopeActive ? 148 : 112,
        ry: slopeActive ? 102 : 74,
        rotationDeg: 18,
        rainfallMmHr: Math.max(
          18,
          Math.round((slopeActive ? 138 : 66) + step * 4 - Math.abs(step) * 6)
        ),
        windGustKmHr: Math.round((slopeActive ? 74 : 46) - Math.abs(step) * 2),
        intensity: 'HEAVY',
        label: 'Vellarimala Orographic Cell',
      },
      {
        id: `CELL-RIDGE-${frameIndex}`,
        sector: 'NORTH_RIDGE',
        cx: Math.round(410 + step * 28),
        cy: Math.round(105 - step * 6),
        rx: 128,
        ry: 68,
        rotationDeg: -8,
        rainfallMmHr: Math.max(8, Math.round(26 + (step + 3) * 4)),
        windGustKmHr: Math.round(30 + (step + 3) * 2),
        intensity: 'LIGHT',
        label: 'North Ridge Monsoon Fringe',
      },
    ];

    for (const c of cells) {
      c.intensity = classifyRainIntensity(c.rainfallMmHr);
    }

    return {
      frameIndex,
      offsetMin,
      label:
        offsetMin === 0 ? 'LIVE (T+0m)' : offsetMin < 0 ? `T${offsetMin}m` : `T+${offsetMin}m Forecast`,
      observedAt: new Date(nowMs + offsetMin * 60_000).toISOString(),
      isForecast: offsetMin > 0,
      peakRainfallMmHr: Math.max(...cells.map((c) => c.rainfallMmHr)),
      maxWindGustKmHr: Math.max(...cells.map((c) => c.windGustKmHr)),
      stormVectorLabel: 'ENE 24 km/h',
      cells,
    };
  });

  return {
    generatedAt: new Date(nowMs).toISOString(),
    stationCluster: 'IMD Doppler Wayanad-Kochi Composite',
    frames,
  };
}
