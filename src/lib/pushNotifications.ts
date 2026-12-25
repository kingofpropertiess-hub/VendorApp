import {
  NativeEventEmitter,
  NativeModules,
  PermissionsAndroid,
  Platform,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { VendorApi } from "./api";

export interface PushOpenPayload {
  bookingId?: string;
  leadId?: string;
  type?: string;
  screen?: string;
}

interface KopPushNativeShape {
  isConfigured: () => Promise<boolean>;
  getToken: () => Promise<string | null>;
  getInitialNotification: () => Promise<PushOpenPayload | null>;
  addListener: (eventName: string) => void;
  removeListeners: (count: number) => void;
}

const TOKEN_STORAGE_KEY = "kopv_fcm_token";
const nativePush = NativeModules.KopPush as KopPushNativeShape | undefined;

async function ensureAndroidPermission(): Promise<boolean> {
  if (Platform.OS !== "android") return false;
  if (Number(Platform.Version) < 33) return true;
  try {
    const perm = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (!perm) return true;
    const already = await PermissionsAndroid.check(perm);
    if (already) return true;
    const res = await PermissionsAndroid.request(perm, {
      title: "Enable Booking Alerts",
      message:
        "Allow notifications so you receive instant alerts when a customer books your property or stay.",
      buttonPositive: "Allow",
      buttonNegative: "Not now",
    });
    return res === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

export async function syncPushToken(explicitToken?: string): Promise<string | null> {
  if (Platform.OS !== "android" || !nativePush) return null;
  try {
    const granted = await ensureAndroidPermission();
    if (!granted) return null;

    const token = explicitToken || (await nativePush.getToken());
    if (!token) return null;

    await AsyncStorage.setItem(TOKEN_STORAGE_KEY, token).catch(() => undefined);
    await VendorApi.registerPushToken({ token, platform: "android" }).catch(() => undefined);
    return token;
  } catch {
    return null;
  }
}

export async function removePushToken(): Promise<void> {
  try {
    const cached = await AsyncStorage.getItem(TOKEN_STORAGE_KEY);
    if (cached) {
      await VendorApi.unregisterPushToken(cached).catch(() => undefined);
      await AsyncStorage.removeItem(TOKEN_STORAGE_KEY).catch(() => undefined);
    }
  } catch {
    // Best-effort cleanup on logout
  }
}

export function subscribePushEvents(handlers: {
  onOpen: (payload: PushOpenPayload) => void;
  onTokenRefresh?: (token: string) => void;
}): () => void {
  if (Platform.OS !== "android" || !nativePush) return () => {};

  const emitter = new NativeEventEmitter(nativePush as any);

  const openSub = emitter.addListener("kop_push_opened", (rawPayload: unknown) => {
    const payload = (rawPayload || {}) as PushOpenPayload;
    if (payload && (payload.bookingId || payload.leadId || payload.type)) {
      handlers.onOpen(payload);
    }
  });

  const tokenSub = emitter.addListener("kop_push_token", (rawToken: unknown) => {
    const token = typeof rawToken === "string" ? rawToken : "";
    if (token) {
      void syncPushToken(token);
      handlers.onTokenRefresh?.(token);
    }
  });

  nativePush
    .getInitialNotification()
    .then((initial) => {
      if (initial && (initial.bookingId || initial.leadId || initial.type)) {
        handlers.onOpen(initial);
      }
    })
    .catch(() => undefined);

  return () => {
    openSub.remove();
    tokenSub.remove();
  };
}
