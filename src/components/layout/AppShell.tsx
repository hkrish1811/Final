import type { ReactNode } from 'react';
import type { Role, SessionUser } from '../../../shared/types/auth.ts';
import { SkipToContentLink } from './SkipToContentLink.tsx';
import { TopBar, type NavTab } from './TopBar.tsx';

interface AppShellProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  user: SessionUser | null;
  personas: SessionUser[];
  switchingRole: boolean;
  onSwitchRole: (role: Role) => void;
  alertBanner?: ReactNode;
  sidebar?: ReactNode;
  toast?: string | null;
  children: ReactNode;
}

export function AppShell({
  activeTab,
  onSelectTab,
  user,
  personas,
  switchingRole,
  onSwitchRole,
  alertBanner,
  sidebar,
  toast,
  children,
}: AppShellProps) {
  return (
    <div className="aegis-shell text-[#EAF1F8]">
      <SkipToContentLink />
      <TopBar
        activeTab={activeTab}
        onSelectTab={onSelectTab}
        user={user}
        personas={personas}
        switchingRole={switchingRole}
        onSwitchRole={onSwitchRole}
      />

      {alertBanner}

      <main
        id="main-content"
        tabIndex={-1}
        className="flex flex-wrap items-start gap-5 px-4 pt-5 pb-10 sm:px-7"
      >
        <div className="flex min-w-0 flex-[999_1_700px] flex-col gap-5">{children}</div>
        {sidebar}
      </main>

      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed bottom-5 left-1/2 z-40 -translate-x-1/2"
      >
        {toast && (
          <div className="rounded-[12px] bg-[#EAF1F8] px-[18px] py-3 font-mono text-[13px] font-semibold text-[#0A1420] shadow-[0_8px_30px_rgba(0,0,0,0.65)]">
            {toast}
          </div>
        )}
      </div>
    </div>
  );
}
