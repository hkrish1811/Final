import { useState } from 'react';
import {
  DisasterProfile,
  SeverityTier,
  type OrderItemRequest,
  type ReliefCamp,
  type SkuCode,
} from '../../../shared/types/domain.ts';

interface OrderFormProps {
  camps: ReliefCamp[];
  canCreateOrder: boolean;
  submitting: boolean;
  error: string | null;
  onSubmitOrder: (payload: {
    campId: string;
    disasterProfile: DisasterProfile;
    severityTier: SeverityTier;
    items: OrderItemRequest[];
    incidentNotes: string;
  }) => Promise<void>;
  onDenyAction: (action: string) => void;
}

const SKU_OPTIONS: ReadonlyArray<{ value: SkuCode; label: string }> = [
  { value: 'WATER_PURIFICATION_KITS', label: 'Water kits' },
  { value: 'DRY_RATION_PACKS', label: 'Dry rations' },
  { value: 'INSULIN_VIALS', label: 'Insulin vials (cold chain)' },
  { value: 'TARPAULIN_SHEETS', label: 'Tarpaulins' },
  { value: 'MEDICAL_TRAUMA_KITS', label: 'Medical trauma kits' },
  { value: 'ORS_PACKETS', label: 'ORS hydration packets' },
];

function previewSanitize(raw: string): string {
  const stripped = raw
    .normalize('NFKC')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]*>/g, '');
  let out = '';
  for (let i = 0; i < stripped.length; i += 1) {
    const code = stripped.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      out += stripped[i];
    }
  }
  return out.trim();
}

export function OrderForm({
  camps,
  canCreateOrder,
  submitting,
  error,
  onSubmitOrder,
  onDenyAction,
}: OrderFormProps) {
  const [campId, setCampId] = useState<string>(camps[0]?.id ?? 'CAMP-1');
  const [sku, setSku] = useState<SkuCode>('WATER_PURIFICATION_KITS');
  const [qtyStr, setQtyStr] = useState<string>('100');
  const [notes, setNotes] = useState<string>('');
  const [formMsg, setFormMsg] = useState<string>('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreateOrder) {
      onDenyAction('order:create');
      return;
    }

    const qty = Number.parseInt(qtyStr, 10);
    if (!Number.isFinite(qty) || qty < 1 || qty > 5000) {
      setFormMsg('Quantity must be 1 to 5,000. Request rejected (400).');
      return;
    }

    const cleanedNote = previewSanitize(notes);
    if (cleanedNote !== notes.trim()) {
      setFormMsg(`Notes sanitised: markup and control characters removed → "${cleanedNote}"`);
    } else {
      setFormMsg('');
    }

    const selectedCamp = camps.find((c) => c.id === campId);
    const disasterProfile =
      campId === 'CAMP-5' ? DisasterProfile.LANDSLIDE : DisasterProfile.MONSOON_FLOOD;

    await onSubmitOrder({
      campId,
      disasterProfile,
      severityTier: selectedCamp?.severityTier ?? SeverityTier.HIGH,
      items: [{ sku, quantity: qty }],
      incidentNotes: notes,
    });
    setNotes('');
  };

  return (
    <section className="tile" aria-labelledby="form-h">
      <h2 id="form-h" className="h2-label">
        Create relief order · auto-dispatch
      </h2>

      <form onSubmit={handleSubmit} className="flex flex-wrap items-end gap-3.5">
        <div className="flex-[1_1_200px]">
          <label className="lbl" htmlFor="f-camp">
            Camp
          </label>
          <select
            id="f-camp"
            className="fld"
            value={campId}
            onChange={(e) => setCampId(e.target.value)}
          >
            {camps.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex-[1_1_200px]">
          <label className="lbl" htmlFor="f-sku">
            Supply
          </label>
          <select
            id="f-sku"
            className="fld"
            value={sku}
            onChange={(e) => setSku(e.target.value as SkuCode)}
          >
            {SKU_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex-[1_1_120px]">
          <label className="lbl" htmlFor="f-qty">
            Quantity
          </label>
          <input
            id="f-qty"
            className="fld"
            type="number"
            min={1}
            max={5000}
            value={qtyStr}
            onChange={(e) => setQtyStr(e.target.value)}
          />
        </div>

        <div className="flex-[2_1_260px]">
          <label className="lbl" htmlFor="f-note">
            Incident notes
          </label>
          <input
            id="f-note"
            className="fld"
            type="text"
            maxLength={120}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Tags and scripts are stripped"
          />
        </div>

        <button
          type="submit"
          aria-disabled={submitting}
          className="btn !border-[#C6FF4A] !bg-[#C6FF4A] !text-[#10200A] hover:!bg-[#D6FF7A]"
        >
          {submitting ? 'Dispatching…' : 'Run auto-dispatch'}
        </button>
      </form>

      {(formMsg || error) && (
        <div
          role={error ? 'alert' : 'status'}
          className="mt-2.5 font-mono text-xs text-[#FFD166]"
        >
          {error || formMsg}
        </div>
      )}
    </section>
  );
}
