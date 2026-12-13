import type { ActiveScreen } from '../types';

interface TopNavProps {
  activeScreen: ActiveScreen;
  onNavigate: (screen: ActiveScreen) => void;
  onPrimaryAction: () => void;
  pendingInboxCount: number;
}

export function TopNav({
  activeScreen,
  onNavigate,
  onPrimaryAction,
  pendingInboxCount,
}: TopNavProps) {
  const navItems: Array<{ id: ActiveScreen; label: string }> = [
    { id: 'desk', label: 'Customer Voice Desk' },
    {
      id: 'inbox',
      label: pendingInboxCount > 0 ? `Owner Inbox (${pendingInboxCount})` : 'Owner Inbox',
    },
    { id: 'setup', label: 'Business Setup' },
    { id: 'voice_setup', label: 'Voice Setup Demo' },
  ];

  const primaryActionLabel =
    activeScreen === 'desk' ? 'New Conversation' : 'Open Voice Desk';

  return (
    <header className="sticky top-0 z-30 bg-[#FAF8F4]/95 backdrop-blur-sm border-b border-[#E6E1D6]">
      <div className="max-w-[1360px] mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Single-line Brand Wordmark */}
        <button
          type="button"
          onClick={() => onNavigate('desk')}
          className="text-xl font-bold tracking-tight text-[#161B1A] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0F766E] cursor-pointer"
        >
          BoloDesk
        </button>

        {/* Zone 2: Clean single-line navigation links */}
        <nav
          aria-label="Primary sections"
          className="flex items-center gap-6 sm:gap-8 overflow-x-auto no-scrollbar"
        >
          {navItems.map((item) => {
            const isActive = activeScreen === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`relative py-5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E] ${
                  isActive
                    ? 'text-[#0F766E]'
                    : 'text-[#4B5553] hover:text-[#161B1A]'
                }`}
              >
                {item.label}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-[2px] bg-[#0F766E]"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single Primary Action */}
        <div className="hidden sm:flex items-center shrink-0">
          <button
            type="button"
            onClick={onPrimaryAction}
            className="px-4 py-2 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#115E59] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
          >
            {primaryActionLabel}
          </button>
        </div>
      </div>
    </header>
  );
}
