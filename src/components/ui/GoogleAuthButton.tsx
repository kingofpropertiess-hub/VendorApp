import React, { useState } from "react";
import { Alert, Image, StyleSheet, ViewStyle } from "react-native";
import { useVendorAuth } from "../../auth/VendorAuthProvider";
import { isGoogleSignInCancelled } from "../../auth/googleSignin";
import type { VendorUser } from "../../lib/types";
import { useTheme } from "../../theme/ThemeProvider";
import { Button } from "./Button";

interface Props {
  label?: string;
  isSignUp?: boolean;
  disabled?: boolean;
  onSuccess?: (user: VendorUser) => void;
  onLoadingChange?: (loading: boolean) => void;
  style?: ViewStyle;
}

/** Shared "Continue with Google" button across VendorApp auth screens. */
export function GoogleAuthButton({
  label = "Continue with Google",
  isSignUp = true,
  disabled = false,
  onSuccess,
  onLoadingChange,
  style,
}: Props) {
  const { colors } = useTheme();
  const { signInWithGoogle } = useVendorAuth();
  const [loading, setLoading] = useState(false);

  const runGoogle = async (createIfMissing: boolean) => {
    setLoading(true);
    onLoadingChange?.(true);
    try {
      const user = await signInWithGoogle({ isSignUp: createIfMissing });
      if (user) {
        onSuccess?.(user);
      }
    } catch (err: any) {
      if (isGoogleSignInCancelled(err)) {
        return;
      }
      const msg: string = err?.message || "Google sign in failed. Please try again.";
      if (!createIfMissing && /no registered vendor account found/i.test(msg)) {
        Alert.alert(
          "No Partner Account Found",
          "This Google email isn't registered as a Vendor Partner yet. Create a partner account now?",
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Create Partner Account",
              onPress: () => {
                void runGoogle(true);
              },
            },
          ],
        );
        return;
      }
      Alert.alert("Google Sign-In failed", msg);
    } finally {
      setLoading(false);
      onLoadingChange?.(false);
    }
  };

  return (
    <Button
      label={label}
      variant="ghost"
      icon={
        <Image
          source={require("../../assets/google_g.png")}
          style={styles.googleIcon}
        />
      }
      loading={loading}
      disabled={disabled || loading}
      onPress={() => void runGoogle(isSignUp)}
      style={{
        backgroundColor: colors.surface,
        borderRadius: 14,
        height: 52,
        borderWidth: 1.5,
        borderColor: colors.border,
        ...style,
      }}
      labelStyle={{ color: colors.text }}
    />
  );
}

const styles = StyleSheet.create({
  googleIcon: { width: 20, height: 20 },
});
