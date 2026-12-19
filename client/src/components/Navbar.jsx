import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import PlaceVaultLogo from './PlaceVaultLogo';

export default function Navbar() {
  const { user, isAdmin, signOut } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [avatarError, setAvatarError] = useState(false);

  useEffect(() => {
    setAvatarError(false);
  }, [user?.avatar]);

  const handleSignOut = async () => {
    await signOut();
    navigate('/login');
  };

  const isCompaniesActive =
    location.pathname === '/' || location.pathname.startsWith('/companies');
  const isAdminActive = location.pathname.startsWith('/admin');

  const userInitial = (user?.name?.trim()?.charAt(0) || 'U').toUpperCase();

  return (
    <header className="sticky top-0 z-50 bg-vault-nav shadow-md shadow-indigo-950/20">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <Link to="/" className="flex shrink-0 items-center gap-2.5">
          <PlaceVaultLogo className="h-9 w-9 shrink-0 shadow-sm" />
          <span className="text-lg font-bold tracking-tight text-white">PlaceVault</span>
        </Link>

        <nav className="flex items-center gap-4 sm:gap-6">
          <Link
            to="/"
            className={`border-b-2 py-1 text-sm font-medium transition-colors ${
              isCompaniesActive
                ? 'border-vault-accent text-white'
                : 'border-transparent text-slate-300 hover:text-white'
            }`}
          >
            Companies
          </Link>
          {isAdmin && (
            <Link
              to="/admin"
              className={`border-b-2 py-1 text-sm font-medium transition-colors ${
                isAdminActive
                  ? 'border-vault-accent text-white'
                  : 'border-transparent text-slate-300 hover:text-white'
              }`}
            >
              Admin
            </Link>
          )}
          {user && (
            <div className="flex items-center gap-2.5 sm:gap-3">
              {user.avatar && !avatarError ? (
                <img
                  src={user.avatar}
                  alt={user.name || 'User profile'}
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarError(true)}
                  className="h-8 w-8 shrink-0 rounded-full border border-white/25 object-cover"
                />
              ) : (
                <div
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-vault-bg text-xs font-bold text-vault-heading ring-1 ring-white/20"
                  aria-label={user.name || 'User avatar'}
                >
                  {userInitial}
                </div>
              )}
              <span className="hidden max-w-[160px] truncate text-sm font-medium text-slate-100 sm:inline">
                {user.name}
              </span>
              <button
                onClick={handleSignOut}
                className="rounded-lg border border-white/30 bg-transparent px-3 py-1.5 text-xs font-medium text-white transition hover:border-white/60 hover:bg-white/10 sm:px-3.5 sm:text-sm"
              >
                Sign out
              </button>
            </div>
          )}
        </nav>
      </div>
    </header>
  );
}
