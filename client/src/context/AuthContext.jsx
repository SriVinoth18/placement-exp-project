import { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
} from 'firebase/auth';
import { auth, googleProvider } from '../config/firebase';
import api, { setTokenGetter } from '../services/api';
import {
  createAuthSyncCoordinator,
  isAbortOrCancelError,
  logAuthDiagnostic,
} from './authLifecycle';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [firebaseUser, setFirebaseUser] = useState(null);
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState(null);
  const [errorCategory, setErrorCategory] = useState(null);

  const coordinatorRef = useRef(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = createAuthSyncCoordinator({
      suppressDiagnostics: Boolean(import.meta.env?.PROD),
      postSync: (token, config) =>
        api.post(
          '/api/auth/sync',
          {},
          {
            ...config,
            headers: { Authorization: `Bearer ${token}` },
          }
        ),
      onStateChange: (patch) => {
        if ('user' in patch) setUser(patch.user);
        if ('syncing' in patch) setSyncing(patch.syncing);
        if ('error' in patch) setError(patch.error);
        if ('errorCategory' in patch) setErrorCategory(patch.errorCategory);
      },
    });
  }

  const getToken = useCallback(async () => {
    if (!auth.currentUser) return null;
    return auth.currentUser.getIdToken();
  }, []);

  useEffect(() => {
    setTokenGetter(getToken);
  }, [getToken]);

  const syncUser = useCallback(async (fbUser) => {
    const targetUser = fbUser || auth.currentUser;
    if (!targetUser) {
      coordinatorRef.current.resetSession();
      return null;
    }
    return coordinatorRef.current.syncUser(targetUser);
  }, []);

  useEffect(() => {
    let effectMounted = true;
    let unsubscribe = null;
    const isAdminPath = window.location.pathname.startsWith('/admin');
    const adminToken = isAdminPath ? localStorage.getItem('adminToken') : null;

    logAuthDiagnostic('auth_init', { isAdminPath, hasAdminToken: Boolean(adminToken) }, Boolean(import.meta.env?.PROD));

    function initStudent() {
      if (!effectMounted) return;
      unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
        if (!effectMounted) return;

        logAuthDiagnostic(
          'auth_state_changed',
          { signedIn: Boolean(fbUser) },
          Boolean(import.meta.env?.PROD)
        );

        setFirebaseUser(fbUser);

        if (fbUser) {
          if (coordinatorRef.current.isSyncedFor(fbUser.uid)) {
            setError(null);
            setErrorCategory(null);
            if (effectMounted) setLoading(false);
            return;
          }
          try {
            await coordinatorRef.current.syncUser(fbUser);
          } catch {
            // Error and recovery state already handled inside coordinator
          }
        } else {
          coordinatorRef.current.resetSession();
        }

        if (effectMounted) {
          setLoading(false);
        }
      });
    }

    async function initAdmin() {
      try {
        const { data } = await api.get('/api/admin/auth/me');
        if (!effectMounted) return;
        setUser(data);
        setFirebaseUser(null);
        setLoading(false);
      } catch (err) {
        console.error('Failed to restore admin session:', err?.response?.status || err?.message);
        localStorage.removeItem('adminToken');
        initStudent();
      }
    }

    if (adminToken) {
      initAdmin();
    } else {
      initStudent();
    }

    return () => {
      effectMounted = false;
      if (unsubscribe) unsubscribe();
    };
  }, []);

  // Sync admin logout across tabs
  useEffect(() => {
    const handleStorageChange = (e) => {
      if (e.key === 'adminToken') {
        const isAdminPath = window.location.pathname.startsWith('/admin');
        if (isAdminPath && !e.newValue) {
          setUser(null);
        }
      }
    };
    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, []);

  const signInWithGoogle = async () => {
    setError(null);
    setErrorCategory(null);
    logAuthDiagnostic('popup_start', {}, Boolean(import.meta.env?.PROD));

    try {
      const result = await signInWithPopup(auth, googleProvider);
      logAuthDiagnostic(
        'popup_success',
        { hasUser: Boolean(result?.user) },
        Boolean(import.meta.env?.PROD)
      );

      if (result?.user) {
        setFirebaseUser(result.user);
        await coordinatorRef.current.syncUser(result.user);
      }
      return result?.user || null;
    } catch (err) {
      if (isAbortOrCancelError(err)) {
        return null;
      }

      const code = err?.code || err?.response?.status || 'SIGN_IN_FAILED';
      logAuthDiagnostic('popup_or_sync_error', { code }, Boolean(import.meta.env?.PROD));

      if (err?.code === 'auth/popup-closed-by-user') {
        setError('Sign-in popup was closed before completing.');
        setErrorCategory('POPUP_ERROR');
      } else if (err?.code === 'auth/popup-blocked') {
        setError('Sign-in popup was blocked by your browser. Please allow pop-ups and try again.');
        setErrorCategory('POPUP_ERROR');
      } else if (!err?.response && err?.code?.startsWith('auth/')) {
        setError(err.message || 'Google sign-in failed. Please try again.');
        setErrorCategory('POPUP_ERROR');
      }
      throw err;
    }
  };

  const retrySync = useCallback(async () => {
    const activeFirebaseUser = auth.currentUser || firebaseUser;
    if (!activeFirebaseUser) {
      setError('No active Google session found. Please sign in with Google.');
      setErrorCategory('AUTH_REJECTED');
      return null;
    }
    setError(null);
    setErrorCategory(null);
    try {
      return await coordinatorRef.current.syncUser(activeFirebaseUser);
    } catch {
      return null;
    }
  }, [firebaseUser]);

  const adminLogin = async (email, password) => {
    setError(null);
    setErrorCategory(null);
    try {
      const { data } = await api.post('/api/admin/auth/login', { email, password });
      localStorage.setItem('adminToken', data.token);
      setUser(data.user);
      setFirebaseUser(null);
      return data.user;
    } catch (err) {
      console.error('Admin login failed:', err?.response?.status || err?.message);
      const errMsg = err.response?.data?.message || 'Admin login failed';
      setError(errMsg);
      throw new Error(errMsg);
    }
  };

  // Student logout: only signs out of Firebase, does not touch adminToken
  const studentSignOut = async () => {
    coordinatorRef.current.resetSession();
    await firebaseSignOut(auth);
    setFirebaseUser(null);
    setError(null);
    setErrorCategory(null);
    setUser((prev) => (prev && prev.role !== 'admin' ? null : prev));
  };

  // Admin logout: only removes adminToken, does not touch Firebase
  const adminSignOut = async () => {
    localStorage.removeItem('adminToken');
    setUser((prev) => (prev && prev.role === 'admin' ? null : prev));
  };

  const canRetrySync = Boolean(
    firebaseUser && !user && errorCategory && errorCategory !== 'AUTH_REJECTED'
  );

  const value = {
    firebaseUser,
    user,
    loading,
    syncing,
    error,
    errorCategory,
    canRetrySync,
    isAuthenticated: (!!firebaseUser && !!user) || (!!user && user.role === 'admin'),
    isAdmin: user?.role === 'admin',
    signInWithGoogle,
    retrySync,
    adminLogin,
    signOut: studentSignOut,
    adminSignOut,
    syncUser,
    getToken,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
}
