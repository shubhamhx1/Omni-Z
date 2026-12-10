import React, { createContext, useContext, useState, useEffect } from 'react';
import { 
  auth, 
  signInWithGoogle, 
  signOutUser, 
  onAuthStateChanged, 
  connectGoogleDrive,
  getCachedAccessToken,
  setCachedAccessToken
} from '../firebase';
import { checkDriveStatus, disconnectDriveSession } from '../services/googleDrive';

export interface AppUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  isGuest?: boolean;
}

export type DriveConnectionState = 'disconnected' | 'authorizing' | 'connected' | 'expired' | 'revoked' | 'error';

interface AuthContextType {
  user: AppUser | null;
  accessToken: string | null;
  isDriveConnected: boolean;
  driveStatus: DriveConnectionState;
  driveEmail: string | null;
  loginWithGoogle: () => Promise<void>;
  connectDrive: () => Promise<boolean>;
  disconnectDrive: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  accessToken: null,
  isDriveConnected: false,
  driveStatus: 'disconnected',
  driveEmail: null,
  loginWithGoogle: async () => {},
  connectDrive: async () => false,
  disconnectDrive: async () => {},
  logout: async () => {},
});

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AppUser | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(() => getCachedAccessToken());
  const [isDriveConnected, setIsDriveConnected] = useState<boolean>(false);
  const [driveStatus, setDriveStatus] = useState<DriveConnectionState>('disconnected');
  const [driveEmail, setDriveEmail] = useState<string | null>(null);

  const refreshDriveStatus = async (targetUser: AppUser | null) => {
    if (!targetUser || targetUser.isGuest) {
      setIsDriveConnected(false);
      setDriveStatus('disconnected');
      setDriveEmail(null);
      return;
    }
    try {
      const st = await checkDriveStatus(targetUser.uid, targetUser.email || undefined);
      if (st.connected) {
        setIsDriveConnected(true);
        setDriveStatus('connected');
        setDriveEmail(st.email || targetUser.email);
      } else {
        setIsDriveConnected(false);
        setDriveStatus('disconnected');
        setDriveEmail(null);
      }
    } catch {
      setIsDriveConnected(false);
      setDriveStatus('disconnected');
    }
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      if (currentUser) {
        const appUser: AppUser = {
          uid: currentUser.uid,
          email: currentUser.email,
          displayName: currentUser.displayName,
          photoURL: currentUser.photoURL,
          isGuest: false,
        };
        setUser(appUser);
        setAccessToken(getCachedAccessToken());
        await refreshDriveStatus(appUser);
      } else {
        setUser(null);
        setAccessToken(null);
        setIsDriveConnected(false);
        setDriveStatus('disconnected');
        setDriveEmail(null);
      }
    });

    return () => unsubscribe();
  }, []);

  const loginWithGoogle = async () => {
    try {
      const res = await signInWithGoogle();
      if (res) {
        setAccessToken(getCachedAccessToken());
        await refreshDriveStatus(res);
      }
    } catch (error: any) {
      const code = error?.code || '';
      if (
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/user-cancelled'
      ) {
        return;
      }
      console.warn('Sign-in error:', error?.message || error);
    }
  };

  const connectDrive = async (): Promise<boolean> => {
    setDriveStatus('authorizing');

    try {
      const fbRes = await connectGoogleDrive();
      if (!fbRes || !fbRes.accessToken) {
        setDriveStatus('disconnected');
        return false;
      }

      const token = fbRes.accessToken;
      setAccessToken(token);
      setCachedAccessToken(token);
      setIsDriveConnected(true);
      setDriveStatus('connected');

      const authorizedEmail = fbRes.email || fbRes.user?.email || user?.email || null;
      setDriveEmail(authorizedEmail);

      if (fbRes.user) {
        setUser({
          uid: fbRes.user.uid,
          email: fbRes.user.email,
          displayName: fbRes.user.displayName,
          photoURL: fbRes.user.photoURL,
          isGuest: false,
        });
      }
      return true;
    } catch (err: any) {
      console.error('[Drive Auth Error]', err);
      const code = err?.code || '';
      if (
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/user-cancelled'
      ) {
        setDriveStatus('disconnected');
        return false;
      }
      setDriveStatus('error');
      return false;
    }
  };

  const disconnectDrive = async () => {
    if (user && !user.isGuest) {
      await disconnectDriveSession(user.uid);
    }
    setCachedAccessToken(null);
    setAccessToken(null);
    setIsDriveConnected(false);
    setDriveStatus('disconnected');
    setDriveEmail(null);
  };

  const logout = async () => {
    try {
      setUser(null);
      setAccessToken(null);
      setIsDriveConnected(false);
      setDriveStatus('disconnected');
      setDriveEmail(null);
      await signOutUser();
    } catch (error: any) {
      console.warn('Logout notice:', error?.message || error);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        accessToken,
        isDriveConnected,
        driveStatus,
        driveEmail,
        loginWithGoogle,
        connectDrive,
        disconnectDrive,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
