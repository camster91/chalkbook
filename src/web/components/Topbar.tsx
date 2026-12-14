import { Icon } from './Icon';

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);

// Menu button (drawer, narrow screens only), search, notifications bell and the signed-in person.
export function Topbar({
  email,
  unseen,
  menuOpen,
  onMenu,
  onSearch,
  onBell,
  onProfile,
}: {
  email: string;
  unseen: boolean;
  menuOpen: boolean;
  onMenu: () => void;
  onSearch: () => void;
  onBell: () => void;
  onProfile: () => void;
}) {
  return (
    <header className="topbar">
      <button
        type="button"
        className="sp-button sp-ghost sp-square menu"
        aria-label="Menu"
        aria-controls="sidebar"
        aria-expanded={menuOpen}
        onClick={onMenu}
      >
        <Icon name="menu" />
      </button>
      <button type="button" className="sp-button sp-ghost" onClick={onSearch} aria-keyshortcuts={isMac() ? 'Meta+K' : 'Control+K'}>
        <Icon name="search" />
        Search
        <kbd aria-hidden="true">{isMac() ? '⌘ K' : 'Ctrl K'}</kbd>
      </button>
      <button
        type="button"
        className="sp-button sp-ghost sp-square bell sp-push"
        aria-label={unseen ? 'Notifications, new' : 'Notifications'}
        onClick={onBell}
      >
        <Icon name="bell" size={22} />
        {unseen && <i />}
      </button>
      <div className="profile">
        <button type="button" className="sp-button sp-ghost" onClick={onProfile} aria-label={`Account: ${email}`}>
          <span className="sp-avatar" aria-hidden="true">
            {email.charAt(0).toUpperCase()}
          </span>
          <b>{email}</b>
        </button>
      </div>
    </header>
  );
}
