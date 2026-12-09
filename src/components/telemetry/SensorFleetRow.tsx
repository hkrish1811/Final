import type { Vehicle } from '../../../shared/types/domain.ts';

interface SensorFleetRowProps {
  fleet: Vehicle[];
  staleCount: number;
  canSimulateTelemetry: boolean;
  togglingStale: boolean;
  onToggleStale: (nextStale: boolean) => Promise<void>;
  onDenyAction: (action: string) => void;
}

const VEHICLE_CLASS_SHORT: Record<Vehicle['vehicleClass'], string> = {
  HIGH_CLEARANCE_4X4: '4x4',
  STANDARD_VAN: 'Van',
  REFRIGERATED_VAN: 'Reefer',
};

function getVehicleChipStyle(status: Vehicle['status']): string {
  switch (status) {
    case 'EN_ROUTE':
      return '!border-[#C6FF4A] !bg-[#C6FF4A] !text-[#10200A]';
    case 'REROUTING':
      return '!border-[#FFB703] !bg-[#FFB703] !text-[#1A1200]';
    case 'MAINTENANCE':
      return '!border-[#FF5C7A] !bg-[#2A0A12] !text-[#FFB3C0]';
    default:
      return '!bg-[#16212F] !text-[#C9D6E3]';
  }
}

export function SensorFleetRow({
  fleet,
  staleCount,
  canSimulateTelemetry,
  togglingStale,
  onToggleStale,
  onDenyAction,
}: SensorFleetRowProps) {
  const isStale = staleCount > 0;

  const stations = [
    {
      id: 'WS-1 · North ridge',
      reading: 'rain 18.4 mm/hr · wind 31 km/h',
      state: 'FRESH',
      shape: 'h-3 w-3 rounded-full bg-[#4CC9F0]',
      chipClass: '!bg-[#0A1420] !text-[#C9D6E3]',
    },
    {
      id: 'WS-2 · Lowlands',
      reading: isStale
        ? 'no frame for 17 min · fallback active'
        : 'rain 42.1 mm/hr · waterlog 38 cm',
      state: isStale ? 'STALE 17m' : 'FRESH',
      shape: isStale
        ? 'h-3 w-3 rounded-[3px] bg-[#FFB703]'
        : 'h-3 w-3 rounded-full bg-[#4CC9F0]',
      chipClass: isStale
        ? '!border-[#FFB703] !bg-[#FFB703] !text-[#1A1200]'
        : '!bg-[#0A1420] !text-[#C9D6E3]',
    },
    {
      id: 'WS-3 · Hill camp',
      reading: 'rain 24.0 mm/hr · landslide watch',
      state: 'FRESH',
      shape: 'h-3 w-3 rounded-full bg-[#4CC9F0]',
      chipClass: '!bg-[#0A1420] !text-[#C9D6E3]',
    },
    {
      id: 'WS-4 · Coast',
      reading: 'rejected frame: −50 mm/hr',
      state: 'REJECTED',
      shape: 'h-3 w-3 rotate-45 bg-[#FF5C7A]',
      chipClass: '!border-[#FF5C7A] !bg-[#2A0A12] !text-[#FFB3C0]',
    },
  ];

  return (
    <div className="flex flex-wrap gap-5">
      {/* Left Tile: Sensor Stations */}
      <section className="tile flex-[1_1_300px]" aria-labelledby="sens-h">
        <h2 id="sens-h" className="h2-label">
          Sensor stations
        </h2>

        <div>
          {stations.map((st) => (
            <div
              key={st.id}
              className="flex items-center gap-2.5 border-b border-[#1B2A3C] py-2"
            >
              <span className={`inline-block shrink-0 ${st.shape}`} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="font-mono text-[13px] font-semibold text-[#EAF1F8]">{st.id}</div>
                <div className="font-mono text-[11px] text-[#9FB0C3]">{st.reading}</div>
              </div>
              <span className={`chip shrink-0 ${st.chipClass}`}>{st.state}</span>
            </div>
          ))}
        </div>

        <button
          type="button"
          disabled={togglingStale}
          onClick={() => {
            if (!canSimulateTelemetry) {
              onDenyAction('simulate:telemetry');
              return;
            }
            void onToggleStale(!isStale);
          }}
          className="btn mt-3"
        >
          {togglingStale
            ? 'Updating sensor…'
            : isStale
              ? 'Restore WS-2 telemetry'
              : 'Simulate WS-2 dropout'}
        </button>

        {isStale && (
          <div className="mt-2.5 font-mono text-xs text-[#FFD166]">
            DEGRADED_TELEMETRY · +20 penalty active on {staleCount} lowland edge(s). Briefings are
            tagged until WS-2 reports.
          </div>
        )}
      </section>

      {/* Right Tile: Fleet Telemetry Table */}
      <section className="tile flex-[2_1_420px]" aria-labelledby="fleet-h">
        <h2 id="fleet-h" className="h2-label">
          Fleet telemetry
        </h2>

        <div className="overflow-x-auto">
          <table className="tbl">
            <thead>
              <tr>
                <th scope="col">Unit</th>
                <th scope="col">Class</th>
                <th scope="col">Status</th>
                <th scope="col">Fuel</th>
                <th scope="col">Position</th>
                <th scope="col">Driver</th>
              </tr>
            </thead>
            <tbody>
              {fleet.map((v) => {
                const fuelPct = Math.min(100, Math.round((v.fuelRangeKm / 350) * 100));
                const statusLabel =
                  v.status === 'EN_ROUTE'
                    ? 'EN ROUTE'
                    : v.status === 'REROUTING'
                      ? 'HOLD'
                      : v.status;
                const posLabel =
                  v.status === 'IDLE'
                    ? `at ${v.currentNodeId}`
                    : `${v.progressPct}% via ${v.currentNodeId}`;

                return (
                  <tr key={v.id}>
                    <th scope="row" className="text-[#EAF1F8]">
                      {v.callsign}
                    </th>
                    <td>{VEHICLE_CLASS_SHORT[v.vehicleClass]}</td>
                    <td>
                      <span className={`chip ${getVehicleChipStyle(v.status)}`}>{statusLabel}</span>
                    </td>
                    <td className="tabular-nums">{fuelPct}%</td>
                    <td>{posLabel}</td>
                    <td className="text-[#9FB0C3]">{v.driverName}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
