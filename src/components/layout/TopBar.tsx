import { Role, type SessionUser } from '../../../shared/types/auth.ts';

export type NavTab = 'command' | 'inventory' | 'audit';

interface TopBarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  user: SessionUser | null;
  personas: SessionUser[];
  switchingRole: boolean;
  onSwitchRole: (role: Role) => void;
}

const ROLE_BUTTONS: ReadonlyArray<{ role: Role; label: string; full: string }> = [
  { role: Role.COMMANDER, label: 'Commander', full: 'Incident Logistics Commander' },
  { role: Role.DISPATCHER, label: 'Dispatcher', full: 'Fleet & Route Dispatcher' },
  { role: Role.WAREHOUSE_OPERATOR, label: 'Warehouse', full: 'Regional Warehouse Coordinator' },
  { role: Role.AUDITOR, label: 'Auditor', full: 'Relief Compliance Auditor' },
];

const NAV_TABS: ReadonlyArray<{ id: NavTab; label: string }> = [
  { id: 'command', label: 'Command' },
  { id: 'inventory', label: 'Inventory hub' },
  { id: 'audit', label: 'Audit logs' },
];

export function TopBar({
  activeTab,
  onSelectTab,
  user,
  switchingRole,
  onSwitchRole,
}: TopBarProps) {
  const activeRole = user?.role ?? Role.COMMANDER;

  return (
    <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[#26364A] bg-[#0B121C] px-4 py-3.5 sm:px-7">
      {/* Brand Mark matching uploaded UI */}
      <div className="flex items-center gap-3.5">
        <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true" className="shrink-0">
          <path
            d="M22 3 38 9v12c0 10-7 17-16 20C13 38 6 31 6 21V9z"
            fill="#FFB703"
          />
          <path
            d="M14 17h16M14 23h16M14 29h16M19 13v22M25 13v22"
            stroke="#1A1200"
            strokeWidth="1.8"
            fill="none"
          />
        </svg>
        <div>
          <div className="font-display text-[22px] font-bold tracking-[0.14em] text-[#EAF1F8]">
            AEGISGRID
          </div>
          <div className="font-mono text-xs text-[#9FB0C3]">
            DEOC · Wayanad Ghat Division · 09 Dec 2026
          </div>
        </div>
      </div>

      {/* Primary Navigation */}
      <nav aria-label="Primary" className="flex flex-wrap gap-2">
        {NAV_TABS.map((item) => {
          const isCurrent = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              aria-current={isCurrent ? 'page' : undefined}
              className={`btn whitespace-nowrap ${
                isCurrent
                  ? '!border-[#FFD166] !bg-[#FFD166] !text-[#1A1200] hover:!bg-[#FFE08A]'
                  : ''
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      {/* Alert Chip + Segmented RBAC Role Switcher */}
      <div className="flex flex-wrap items-center gap-3">
        <span className="chip !border-[#FF5C7A] !bg-[#2A0A12] !text-[#FFB3C0]">
          <span
            className="blink-dot inline-block h-2 w-2 rounded-full bg-[#FF5C7A]"
            aria-hidden="true"
          />
          RED ALERT · MONSOON
        </span>

        <div
          role="group"
          aria-label="Demo role switcher"
          className="flex flex-wrap gap-1.5 rounded-[14px] border border-[#26364A] bg-[#0A1420] p-1"
        >
          {ROLE_BUTTONS.map((r) => {
            const pressed = activeRole === r.role;
            return (
              <button
                key={r.role}
                type="button"
                disabled={switchingRole}
                onClick={() => onSwitchRole(r.role)}
                aria-pressed={pressed}
                title={r.full}
                className={`btn whitespace-nowrap ${
                  pressed
                    ? '!border-[#4CC9F0] !bg-[#4CC9F0] !text-[#04141C] hover:!bg-[#72D6F5]'
                    : '!border-transparent !bg-transparent hover:!bg-[#16212F]'
                }`}
              >
                {r.label}
              </button>
            );
          })}
        </div>
      </div>
    </header>
  );
}
