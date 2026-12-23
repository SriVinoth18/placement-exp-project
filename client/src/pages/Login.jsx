import { useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import LoadingSpinner from '../components/LoadingSpinner';
import PlaceVaultLogo from '../components/PlaceVaultLogo';

export default function Login() {
  const {
    firebaseUser,
    user,
    isAuthenticated,
    loading,
    syncing,
    error,
    canRetrySync,
    signInWithGoogle,
    retrySync,
    signOut,
  } = useAuth();
  const [signingIn, setSigningIn] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const location = useLocation();
  const from = location.state?.from?.pathname || '/';
  const isSubmitting = signingIn || syncing || signingOut;
  const hasPendingFirebaseSession = Boolean(firebaseUser && !user && canRetrySync);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-vault-bg">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  if (isAuthenticated) {
    return <Navigate to={from} replace />;
  }

  const handleSignIn = async () => {
    setSigningIn(true);
    try {
      await signInWithGoogle();
    } catch {
      // error handled in context
    } finally {
      setSigningIn(false);
    }
  };

  const handleRetrySync = async () => {
    await retrySync();
  };

  const handleSwitchAccount = async () => {
    setSigningOut(true);
    try {
      await signOut();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-white lg:flex-row">
      {/* Left Decorative Brand & Illustration Panel */}
      <div className="relative flex flex-col justify-between overflow-hidden bg-gradient-to-br from-[#0F1035] via-[#1C1459] to-[#4C1D95] px-6 py-6 text-white lg:min-h-screen lg:w-1/2 lg:p-10">
        {/* Soft radial glow */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_52%,rgba(139,92,246,0.34),transparent_60%)]"
        />

        {/* Subtle curved lines & sparkle stars */}
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
          viewBox="0 0 600 720"
          preserveAspectRatio="xMidYMid slice"
          fill="none"
        >
          <path
            d="M360 -40C420 90 520 140 650 130"
            stroke="#A78BFA"
            strokeOpacity="0.24"
            strokeWidth="1.5"
          />
          <path
            d="M395 -40C455 80 545 122 650 112"
            stroke="#A78BFA"
            strokeOpacity="0.16"
            strokeWidth="1.25"
          />
          <path
            d="M430 -40C485 68 565 104 650 94"
            stroke="#C4B5FD"
            strokeOpacity="0.12"
            strokeWidth="1"
          />
          <path
            d="M-50 610C90 570 180 620 260 760"
            stroke="#A78BFA"
            strokeOpacity="0.22"
            strokeWidth="1.5"
          />
          <path
            d="M-50 645C80 605 160 650 230 760"
            stroke="#C4B5FD"
            strokeOpacity="0.14"
            strokeWidth="1.25"
          />
          {/* Small 4-point stars */}
          <path
            d="M150 238L153.5 247.5L163 251L153.5 254.5L150 264L146.5 254.5L137 251L146.5 247.5Z"
            fill="#C4B5FD"
            fillOpacity="0.75"
          />
          <path
            d="M188 214L190.2 220.8L197 223L190.2 225.2L188 232L185.8 225.2L179 223L185.8 220.8Z"
            fill="#DDD6FE"
            fillOpacity="0.6"
          />
          <path
            d="M468 470L471.2 478.8L480 482L471.2 485.2L468 494L464.8 485.2L456 482L464.8 478.8Z"
            fill="#C4B5FD"
            fillOpacity="0.7"
          />
        </svg>

        {/* Top-left brand */}
        <div className="relative z-10 flex items-center gap-3">
          <PlaceVaultLogo className="h-9 w-9 shrink-0 shadow-md" />
          <span className="text-xl font-bold tracking-tight text-white">PlaceVault</span>
        </div>

        {/* Center hero illustration */}
        <div className="relative z-10 my-4 flex flex-col items-center justify-center lg:my-0">
          <img
            src="/placement-hero.png"
            alt="PlaceVault 3D placement folder and graduation cap"
            className="h-36 w-auto max-w-full object-contain drop-shadow-[0_24px_32px_rgba(8,6,34,0.55)] sm:h-44 lg:h-[330px] xl:h-[380px]"
          />
          <div
            aria-hidden="true"
            className="-mt-2 h-3.5 w-40 rounded-full bg-black/40 blur-md lg:h-4 lg:w-64"
          />
        </div>

        <div className="hidden lg:block" aria-hidden="true" />
      </div>

      {/* Right Sign-In Panel */}
      <div className="flex flex-1 items-center justify-center bg-white px-6 py-10 sm:px-10 lg:min-h-screen lg:w-1/2">
        <div className="w-full max-w-md text-center">
          <PlaceVaultLogo className="mx-auto mb-6 h-14 w-14 shadow-lg shadow-violet-600/25" />

          <h1 className="text-2xl font-bold tracking-tight text-vault-heading sm:text-3xl">
            Welcome to PlaceVault
          </h1>
          <p className="mx-auto mt-3 max-w-sm text-sm leading-relaxed text-vault-muted sm:text-base">
            Browse company recruitment rounds and placement experiences shared by seniors.
          </p>

          {hasPendingFirebaseSession ? (
            <div className="mt-6 space-y-4">
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-left text-sm text-amber-900">
                <p className="font-semibold">
                  You&apos;re signed in, but we couldn&apos;t load your profile.
                </p>
                {error && <p className="mt-1 text-xs text-amber-800">{error}</p>}
              </div>

              <button
                type="button"
                onClick={handleRetrySync}
                disabled={isSubmitting}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-vault-primary px-5 py-3.5 text-sm font-semibold text-white shadow-sm transition hover:bg-vault-primaryHover disabled:cursor-not-allowed disabled:opacity-60"
              >
                {syncing && <LoadingSpinner size="sm" />}
                {syncing ? 'Retrying profile sync...' : 'Retry'}
              </button>

              <button
                type="button"
                onClick={handleSwitchAccount}
                disabled={isSubmitting}
                className="flex w-full items-center justify-center rounded-xl border border-vault-border bg-white px-5 py-3 text-sm font-semibold text-vault-heading shadow-sm transition hover:border-vault-accent hover:bg-vault-surface disabled:cursor-not-allowed disabled:opacity-60"
              >
                {signingOut ? 'Signing out...' : 'Sign out and choose another account'}
              </button>
            </div>
          ) : (
            <>
              {error && (
                <div className="mt-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-left text-sm text-red-700">
                  {error}
                </div>
              )}

              <button
                onClick={handleSignIn}
                disabled={isSubmitting}
                className="mt-8 flex w-full items-center justify-center gap-3 rounded-xl border border-vault-border bg-white px-5 py-3.5 text-sm font-semibold text-vault-heading shadow-sm transition hover:border-vault-accent hover:bg-vault-surface hover:shadow disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isSubmitting ? (
                  <LoadingSpinner size="sm" />
                ) : (
                  <svg className="h-5 w-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                    />
                  </svg>
                )}
                {syncing && !signingIn
                  ? 'Syncing profile...'
                  : isSubmitting
                    ? 'Signing in...'
                    : 'Sign in with Google'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
