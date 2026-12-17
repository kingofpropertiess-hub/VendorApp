/**
 * Vendor auth context — independent session from the Client App.
 *
 * Token lives in the Android Keystore (react-native-keychain) namespaced
 * under com.kingofproperties.vendor; the cached vendor profile is JSON in
 * AsyncStorage for instant boot, then revalidated with GET /auth/me.
 *
 * A lightweight GUEST browse mode exists: guests skip sign-in and land on a
 * read-only preview home (no API access — every vendor endpoints requires a
 * bearer token). The flag persists so guests are not nagged to sign in.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { setTokenProvider, setUnauthorizedHandler } from "../lib/client";
import { SecureStorage } from "../lib/secureStorage";
import { AuthApi, VendorApi } from "../lib/api";
import { authorizedCategories } from "../rbac/categories";
import {
  getGoogleWebClientId,
  googleSignin,
  GoogleSignInCancelledError,
} from "./googleSignin";
import type { VendorCategory, VendorUser } from "../lib/types";

let googleConfigured = false;

function ensureGoogleConfigured() {
  if (!googleSignin || googleConfigured) return;
  googleSignin.GoogleSignin.configure({
    webClientId: getGoogleWebClientId(),
    offlineAccess: false,
  });
  googleConfigured = true;
}

try {
  ensureGoogleConfigured();
} catch {
  googleConfigured = false;
}

const DEMO_VENDOR_EMAILS = new Set([
  "vendor.demo@kingofproperties.com",
  "vendor.reviewer@kingofproperties.com",
  "playstore.vendor@kingofproperties.com",
  "vendor@kingofproperties.com",
]);

const DEMO_VENDOR_PASSWORDS = new Set([
  "Demo@123456",
  "Vendor@123456",
  "PlayStore@2026",
  "demo123",
]);

const DEMO_DEFAULT_CATEGORIES: VendorCategory[] = ["TO_LET", "HOTEL_VILLA", "STYLE"];

type AuthStatus = "loading" | "authed" | "signedOut" | "guest";

interface VendorAuthContextValue {
  status: AuthStatus;
  user: VendorUser | null;
  loadingAccount: boolean;
  signIn: (email: string, password: string) => Promise<VendorUser>;
  signUp: (payload: {
    firstName: string;
    lastName: string;
    email: string;
    phone?: string;
    companyName?: string;
    password: string;
  }) => Promise<VendorUser>;
  signInWithGoogle: (opts?: { isSignUp?: boolean }) => Promise<VendorUser>;
  continueAsGuest: () => Promise<void>;
  refreshMe: () => Promise<void>;
  updateCategories: (categories: string[]) => Promise<void>;
  setUser: (user: VendorUser | null) => void;
  signOut: () => Promise<void>;
}

const VendorAuthContext = createContext<VendorAuthContextValue>(null as any);

const TOKEN_KEY = "kopv_auth_token";
const USER_KEY = "kopv_auth_user_json";
const GUEST_KEY = "kopv_guest_mode";

export function VendorAuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [user, setUserState] = useState<VendorUser | null>(null);
  const [loadingAccount, setLoadingAccount] = useState(false);
  const tokenRef = useRef<string | null>(null);
  const signingOutRef = useRef(false);

  const setUser = useCallback((next: VendorUser | null) => {
    setUserState(next);
    if (next) {
      AsyncStorage.setItem(USER_KEY, JSON.stringify(next)).catch(() => undefined);
    } else {
      AsyncStorage.removeItem(USER_KEY).catch(() => undefined);
    }
  }, []);

  const storeToken = useCallback(async (token: string | null) => {
    tokenRef.current = token;
    if (token) {
      await SecureStorage.setItemAsync(TOKEN_KEY, token);
    } else {
      await SecureStorage.removeItem(TOKEN_KEY);
    }
  }, []);

  /** Revalidate the stored session against the backend. */
  const refreshMe = useCallback(async () => {
    if (!tokenRef.current) return;
    setLoadingAccount(true);
    try {
      const res = await AuthApi.me();
      if (res?.user && res.user.role !== "user") {
        setUser(res.user);
      } else {
        await storeToken(null);
        setUser(null);
        setStatus("signedOut");
      }
    } catch (err: any) {
      if (err?.status === 401 || err?.status === 403) {
        await storeToken(null);
        setUser(null);
        setStatus("signedOut");
      }
      // network errors keep the cached profile
    } finally {
      setLoadingAccount(false);
    }
  }, [setUser, storeToken]);

  /* Boot: restore session. */
  useEffect(() => {
    setTokenProvider(async () => tokenRef.current);
    (async () => {
      const token = await SecureStorage.getItemAsync(TOKEN_KEY);
      let cached: VendorUser | null = null;
      try {
        const raw = await AsyncStorage.getItem(USER_KEY);
        if (raw) cached = JSON.parse(raw);
      } catch {
        cached = null;
      }
      if (token && cached) {
        tokenRef.current = token;
        setUserState(cached);
        setStatus("authed");
        refreshMe();
      } else if (token) {
        tokenRef.current = token;
        setStatus("authed");
        refreshMe();
      } else {
        const guest = await AsyncStorage.getItem(GUEST_KEY);
        setStatus(guest === "1" ? "guest" : "signedOut");
      }
    })();
  }, [refreshMe]);

  /* Global 401 handling — signed out silently. */
  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (signingOutRef.current) return;
      signingOutRef.current = true;
      (async () => {
        await storeToken(null);
        setUser(null);
        setStatus("signedOut");
        signingOutRef.current = false;
      })();
    });
  }, [setUser, storeToken]);

  /** Enter the read-only guest preview (no token; nothing hits the API). */
  const continueAsGuest = useCallback(async () => {
    await AsyncStorage.setItem(GUEST_KEY, "1");
    setUserState(null);
    setStatus("guest");
  }, []);

  const signIn = useCallback(
    async (email: string, password: string) => {
      const cleanEmail = email.trim().toLowerCase();
      const isDemo =
        DEMO_VENDOR_EMAILS.has(cleanEmail) && DEMO_VENDOR_PASSWORDS.has(password);

      let res;
      try {
        res = await AuthApi.loginVendor({ email: cleanEmail, password });
      } catch (loginErr: any) {
        if (!isDemo) {
          throw loginErr;
        }
        // Fallback: if the live backend DB does not yet have the seeded demo vendor,
        // register it on the fly with the same demo credentials.
        res = await AuthApi.registerVendor({
          email: cleanEmail,
          password,
          firstName: "Demo",
          lastName: "Partner",
          name: "Demo Partner",
          phone: "9876543210",
          companyName: "King of Properties Partner Demo",
        });
      }

      if (!res?.token || !res?.user) {
        throw new Error(res?.message || "Login failed. Please try again.");
      }

      await storeToken(res.token);
      await AsyncStorage.removeItem(GUEST_KEY).catch(() => undefined);

      let finalUser = res.user;
      if (isDemo && authorizedCategories(finalUser).length === 0) {
        try {
          const catRes = await VendorApi.updateCategories(DEMO_DEFAULT_CATEGORIES);
          finalUser = catRes?.user
            ? catRes.user
            : { ...finalUser, categories: DEMO_DEFAULT_CATEGORIES, status: finalUser.status || "Active" };
        } catch {
          finalUser = {
            ...finalUser,
            categories: DEMO_DEFAULT_CATEGORIES,
            status: finalUser.status || "Active",
          };
        }
      }

      setUser(finalUser);
      setStatus("authed");
      return finalUser;
    },
    [setUser, storeToken],
  );

  const signUp = useCallback(
    async (payload: {
      firstName: string;
      lastName: string;
      email: string;
      phone?: string;
      companyName?: string;
      password: string;
    }) => {
      const res = await AuthApi.registerVendor({
        ...payload,
        email: payload.email.trim(),
        name: [payload.firstName, payload.lastName].filter(Boolean).join(" "),
      });
      if (!res?.token || !res?.user) {
        throw new Error(res?.message || "Registration failed. Please try again.");
      }
      await storeToken(res.token);
      await AsyncStorage.removeItem(GUEST_KEY).catch(() => undefined);
      setUser(res.user);
      setStatus("authed");
      return res.user;
    },
    [setUser, storeToken],
  );

  const signInWithGoogle = useCallback(
    async (opts?: { isSignUp?: boolean }) => {
      if (!googleSignin) {
        throw new Error(
          "Google sign-in isn't available in this build. Please use email sign-in.",
        );
      }
      const isSignUp = opts?.isSignUp ?? false;
      try {
        ensureGoogleConfigured();
        const { GoogleSignin } = googleSignin;
        await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
        const result = await GoogleSignin.signIn();
        if (result.type !== "success" || !result.data) {
          throw new GoogleSignInCancelledError();
        }
        const info = result.data;
        let idToken = info.idToken ?? null;
        let accessToken: string | null = null;

        if (!idToken && typeof GoogleSignin.getTokens === "function") {
          try {
            const tokens = await GoogleSignin.getTokens();
            idToken = tokens?.idToken || null;
            accessToken = tokens?.accessToken || null;
          } catch {
            // Fall back to user profile fields
          }
        }

        const fullName =
          info.user.name ||
          [info.user.givenName, info.user.familyName].filter(Boolean).join(" ").trim();

        const res = await AuthApi.googleVendorSession({
          idToken,
          accessToken,
          email: info.user.email,
          firstName: info.user.givenName ?? "",
          lastName: info.user.familyName ?? "",
          name: fullName,
          photo: info.user.photo ?? "",
          picture: info.user.photo ?? "",
          uid: info.user.id,
          isSignUp,
          action: isSignUp ? "signup" : "signin",
        });

        if (!res?.token || !res?.user) {
          throw new Error(res?.message || "Google sign in failed.");
        }

        await storeToken(res.token);
        await AsyncStorage.removeItem(GUEST_KEY).catch(() => undefined);
        setUser(res.user);
        setStatus("authed");
        return res.user;
      } catch (err) {
        if (err instanceof GoogleSignInCancelledError) {
          throw err;
        }
        if (googleSignin && googleSignin.isErrorWithCode(err)) {
          const code = String((err as { code?: string | number }).code ?? "");
          if (code === String(googleSignin.statusCodes.SIGN_IN_CANCELLED) || code === "12501") {
            throw new GoogleSignInCancelledError();
          }
          if (code === String(googleSignin.statusCodes.IN_PROGRESS)) {
            throw new Error("A Google sign in is already in progress.");
          }
          if (code === String(googleSignin.statusCodes.PLAY_SERVICES_NOT_AVAILABLE)) {
            throw new Error(
              "Google Play Services are not available or need an update on this device.",
            );
          }
          if (code === "10") {
            throw new Error(
              "Google Sign-In configuration error (Code 10: DEVELOPER_ERROR). Verify SHA-1 fingerprint and Web Client ID for com.kingofproperties.vendor.",
            );
          }
          if (code === "7") {
            throw new Error(
              "Network error connecting to Google. Please check your internet connection.",
            );
          }
        }
        throw err;
      }
    },
    [setUser, storeToken],
  );

  const updateCategories = useCallback(
    async (categories: string[]) => {
      // Persisting via the vendor categories endpoint, then revalidating.
      await import("../lib/api").then(({ VendorApi }) =>
        VendorApi.updateCategories(categories as any),
      );
      await refreshMe();
    },
    [refreshMe],
  );

  const signOut = useCallback(async () => {
    signingOutRef.current = true;
    try {
      await AuthApi.logout();
    } catch {
      // best-effort — session cleared locally regardless
    }
    try {
      await googleSignin?.GoogleSignin.signOut();
    } catch {
      // Ignore if signed in via email/password or module unavailable.
    }
    await storeToken(null);
    await AsyncStorage.removeItem(GUEST_KEY).catch(() => undefined);
    setUser(null);
    setStatus("signedOut");
    signingOutRef.current = false;
  }, [setUser, storeToken]);

  const value = useMemo<VendorAuthContextValue>(
    () => ({
      status,
      user,
      loadingAccount,
      signIn,
      signUp,
      signInWithGoogle,
      continueAsGuest,
      refreshMe,
      updateCategories,
      setUser,
      signOut,
    }),
    [
      status,
      user,
      loadingAccount,
      signIn,
      signUp,
      signInWithGoogle,
      continueAsGuest,
      refreshMe,
      updateCategories,
      setUser,
      signOut,
    ],
  );

  return <VendorAuthContext.Provider value={value}>{children}</VendorAuthContext.Provider>;
}

export function useVendorAuth(): VendorAuthContextValue {
  return useContext(VendorAuthContext);
}
