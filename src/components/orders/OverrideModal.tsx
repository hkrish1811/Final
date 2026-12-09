import { useEffect, useRef, useState } from 'react';
import { OrderState, type ReliefOrder } from '../../../shared/types/domain.ts';

export type CommanderOverrideOption =
  | 'HOLD_FLEET'
  | 'RESUME_FLEET'
  | 'ACCEPT_REROUTE'
  | 'APPROVE_ESCALATION_AIRDROP';

interface OverrideModalProps {
  order: ReliefOrder | null;
  open: boolean;
  submitting: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (payload: {
    action: CommanderOverrideOption;
    orderId?: string;
    overrideReason: string;
  }) => Promise<void>;
}

const OPTION_DEFINITIONS: ReadonlyArray<{ id: CommanderOverrideOption; label: string }> = [
  { id: 'HOLD_FLEET', label: 'Hold all moving vehicles' },
  { id: 'RESUME_FLEET', label: 'Resume fleet' },
  { id: 'ACCEPT_REROUTE', label: 'Accept pending AI detour now' },
  { id: 'APPROVE_ESCALATION_AIRDROP', label: 'Approve NDRF air-drop for escalated order' },
];

export function OverrideModal({
  order,
  open,
  submitting,
  error,
  onClose,
  onSubmit,
}: OverrideModalProps) {
  const [selectedOption, setSelectedOption] = useState<CommanderOverrideOption>('HOLD_FLEET');
  const [reason, setReason] = useState('');
  const [reasonErr, setReasonErr] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    if (order?.state === OrderState.REROUTING) {
      setSelectedOption('ACCEPT_REROUTE');
    } else if (order?.state === OrderState.ESCALATED) {
      setSelectedOption('APPROVE_ESCALATION_AIRDROP');
    } else {
      setSelectedOption('HOLD_FLEET');
    }
    setReason('');
    setReasonErr('');
  }, [open, order]);

  // Focus trap, Escape dismissal, and opener focus restoration
  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    closeButtonRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), select:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!first || !last) return;

        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  const handleConfirm = async () => {
    const trimmed = reason.trim();
    if (trimmed.length < 5) {
      setReasonErr('Enter a reason of at least 5 characters.');
      return;
    }
    setReasonErr('');
    await onSubmit({
      action: selectedOption,
      ...(order ? { orderId: order.id } : {}),
      overrideReason: trimmed,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ovr-title"
        className="max-h-[92vh] w-[min(560px,100%)] overflow-y-auto rounded-[20px] border-2 border-[#FFD166] bg-[#101925] p-[22px]"
      >
        <div className="flex items-center justify-between gap-2.5">
          <h2 id="ovr-title" className="m-0 font-display text-[22px] font-bold text-[#EAF1F8]">
            Commander override
          </h2>
          <button
            id="ovr-close"
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close dialog (Escape)"
            className="btn"
          >
            ✕
          </button>
        </div>

        <p className="mt-2 font-mono text-xs text-[#9FB0C3]">
          Override is COMMANDER-only. Every override is written to the immutable SHA-256 audit trail.
        </p>

        <fieldset className="mt-3 mb-3 border-0 p-0">
          <legend className="lbl">Action</legend>
          <div className="flex flex-col gap-2">
            {OPTION_DEFINITIONS.map((opt) => {
              const isSelected = selectedOption === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSelectedOption(opt.id)}
                  aria-pressed={isSelected}
                  className={`btn !justify-start ${
                    isSelected
                      ? '!border-[#FFD166] !bg-[#FFD166] !text-[#1A1200] hover:!bg-[#FFE08A]'
                      : ''
                  }`}
                >
                  {isSelected ? '●' : '○'} {opt.label}
                </button>
              );
            })}
          </div>
        </fieldset>

        <label className="lbl" htmlFor="ovr-reason">
          Reason (min 5 characters)
        </label>
        <textarea
          id="ovr-reason"
          className="fld !min-h-[80px] !py-2.5"
          rows={3}
          maxLength={300}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            if (reasonErr) setReasonErr('');
          }}
        />
        <div className="mt-1 min-h-[18px] font-mono text-xs text-[#FFB3C0]">
          {reasonErr || error || ''}
        </div>

        <div className="mt-3 flex justify-end gap-2.5">
          <button type="button" onClick={onClose} className="btn">
            Cancel
          </button>
          <button
            id="ovr-confirm"
            type="button"
            disabled={submitting}
            onClick={() => void handleConfirm()}
            className="btn !border-[#FFD166] !bg-[#FFD166] !text-[#1A1200] hover:!bg-[#FFE08A]"
          >
            {submitting ? 'Applying…' : 'Confirm override'}
          </button>
        </div>
      </div>
    </div>
  );
}
