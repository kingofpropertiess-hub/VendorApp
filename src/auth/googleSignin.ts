/**
 * Lazy, crash-safe loader for the Google Sign-In native module in VendorApp.
 *
 * Keeps the app booting safely even if a debug build lacks the native module,
 * and resolves the Web Client ID dynamically from android/app/google-services.json
 * for `com.kingofproperties.vendor`.
 */

export interface GoogleSigninUser {
  id: string;
  email: string;
  name?: string | null;
  photo?: string | null;
  givenName?: string | null;
  familyName?: string | null;
}

export interface GoogleSigninModuleShape {
  GoogleSignin: {
    configure: (opts: { webClientId?: string; offlineAccess?: boolean; scopes?: string[] }) => void;
    hasPlayServices: (opts?: { showPlayServicesUpdateDialog?: boolean }) => Promise<boolean>;
    signIn: () => Promise<
      | {
          type: "success";
          data: {
            idToken?: string | null;
            serverAuthCode?: string | null;
            user: GoogleSigninUser;
          };
        }
      | { type: "cancelled"; data?: null }
    >;
    getTokens?: () => Promise<{ idToken: string; accessToken: string }>;
    hasPreviousSignIn?: () => boolean;
    signOut: () => Promise<null | boolean>;
    revokeAccess?: () => Promise<null | boolean>;
    getCurrentUser: () => unknown;
  };
  statusCodes: {
    SIGN_IN_CANCELLED: string | number;
    IN_PROGRESS: string | number;
    PLAY_SERVICES_NOT_AVAILABLE: string | number;
    SIGN_IN_REQUIRED?: string | number;
  };
  isErrorWithCode: (error: unknown) => boolean;
}

/** Thrown when the vendor dismisses the Google account picker. */
export class GoogleSignInCancelledError extends Error {
  readonly isCancelled = true;
  constructor(message = "Google sign in was cancelled.") {
    super(message);
    this.name = "GoogleSignInCancelledError";
  }
}

export function isGoogleSignInCancelled(err: unknown): boolean {
  return (
    err instanceof GoogleSignInCancelledError ||
    (typeof err === "object" && err !== null && (err as { isCancelled?: boolean }).isCancelled === true)
  );
}

const FALLBACK_GOOGLE_WEB_CLIENT_ID =
  "232102736488-v14jrflckugk59m8uvfo2gb447hk0qlj.apps.googleusercontent.com";

interface GoogleServicesConfig {
  client?: Array<{
    client_info?: { android_client_info?: { package_name?: string } };
    oauth_client?: Array<{ client_id?: string; client_type?: number }>;
    services?: {
      appinvite_service?: {
        other_platform_oauth_client?: Array<{ client_id?: string; client_type?: number }>;
      };
    };
  }>;
}

/**
 * Resolves the Web OAuth Client ID (client_type === 3) for `com.kingofproperties.vendor`
 * from android/app/google-services.json, falling back to the project's Web Client ID.
 */
export function getGoogleWebClientId(): string {
  try {
    const gs = require("../../android/app/google-services.json") as GoogleServicesConfig;
    const clients = gs?.client || [];
    const vendorClient =
      clients.find(
        (c) => c.client_info?.android_client_info?.package_name === "com.kingofproperties.vendor",
      ) || clients[0];

    const webFromOAuth = vendorClient?.oauth_client?.find(
      (o) => o.client_type === 3 && o.client_id,
    )?.client_id;
    if (webFromOAuth) return webFromOAuth;

    const webFromInvite =
      vendorClient?.services?.appinvite_service?.other_platform_oauth_client?.find(
        (o) => o.client_type === 3 && o.client_id,
      )?.client_id;
    if (webFromInvite) return webFromInvite;
  } catch {
    // Fallback cleanly if google-services.json is missing.
  }
  return FALLBACK_GOOGLE_WEB_CLIENT_ID;
}

let loaded: GoogleSigninModuleShape | null = null;
try {
  const mod = require("@react-native-google-signin/google-signin");
  loaded = mod?.GoogleSignin ? (mod as GoogleSigninModuleShape) : null;
} catch {
  loaded = null;
}

export const googleSignin = loaded;
