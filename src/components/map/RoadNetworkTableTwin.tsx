import { memo } from 'react';
import type { RoadEdge } from '../../../shared/types/domain.ts';
import { getEdgeVisual } from './map-utils.ts';

interface RoadNetworkTableTwinProps {
  edges: RoadEdge[];
  edgeToVehicle: Map<string, string>;
  onInspectEdge: (edgeId: string) => void;
}

export const RoadNetworkTableTwin = memo(function RoadNetworkTableTwin({
  edges,
  edgeToVehicle,
  onInspectEdge,
}: RoadNetworkTableTwinProps) {
  return (
    <div className="eoc-scroll max-h-[470px] overflow-auto rounded-[14px] border border-[#26364A]">
      <table className="tbl">
        <caption className="px-2 py-2.5 text-left font-display text-xs font-semibold text-[#9FB0C3]">
          Road edges: identical data to the map. Vehicles are listed in the Fleet telemetry tile.
        </caption>
        <thead>
          <tr>
            <th scope="col">Edge</th>
            <th scope="col">Segment</th>
            <th scope="col">H(e)</th>
            <th scope="col">Status</th>
            <th scope="col">On route</th>
            <th scope="col">Inspect</th>
          </tr>
        </thead>
        <tbody>
          {edges.map((edge) => {
            const vis = getEdgeVisual(edge);
            return (
              <tr key={edge.id}>
                <th scope="row" className="text-[#EAF1F8]">
                  {edge.id}
                </th>
                <td>
                  {edge.from} ↔ {edge.to}
                </td>
                <td className="tabular-nums">{edge.hazardScore}</td>
                <td>{vis.statusText}</td>
                <td>{edgeToVehicle.get(edge.id) ?? '—'}</td>
                <td>
                  <button
                    type="button"
                    onClick={() => onInspectEdge(edge.id)}
                    className="btn !min-h-[36px] !px-2.5 !text-xs"
                  >
                    Inspect {edge.id}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
});
