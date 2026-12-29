/**
 * Create / edit a business KINGS — five-step wizard:
 *   1  Select listing  (GET /kings/partner/listings, grouped + searchable)
 *   2  Video           (pick/record → preview → XHR upload to /kings/upload)
 *   3  Details         (caption, hashtags, category, location from listing)
 *   4  CTA             (allowed action buttons derived from category + booking)
 *   5  Preview         (feed-like card) → Publish / Save draft
 *
 * Edit mode prefills from GET /kings/:id and PATCHes /kings/partner/videos/:id.
 * Video binaries only ever travel to /kings/upload — the DB stores URLs.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Keyboard,
  PermissionsAndroid,
  Platform,
  Pressable,
  SectionList,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { launchCamera, launchImageLibrary } from "react-native-image-picker";
import Video from "react-native-video";
import Ionicons from "react-native-vector-icons/Ionicons";
import { useTheme } from "../../theme/ThemeProvider";
import { useVendorAuth } from "../../auth/VendorAuthProvider";
import { KingsApi } from "../../lib/api";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { Input } from "../../components/ui/Input";
import { ScreenHeader } from "../../components/ui/ScreenHeader";
import { Skeleton } from "../../components/ui/Skeleton";
import { SmartImage } from "../../components/ui/SmartImage";
import { StateView } from "../../components/ui/StateView";
import { StatusPill, formatMoney } from "../../components/Pill";
import { listingStatusMeta, vendorName } from "../../rbac/categories";
import { resolveImageUrl } from "../../lib/config";
import type {
  KingsCategory,
  KingsCtaType,
  KingsListing,
  KingsPartnerListings,
  KingsUploadResult,
  KingsVideo,
} from "../../lib/types";
import type { StackScreenProps } from "../../navigation/types";

const STEPS = ["Listing", "Video", "Details", "CTA", "Preview"] as const;
const MIN_DURATION = 5;
const MAX_DURATION = 90;

const CATEGORY_LABELS: Record<KingsCategory, string> = {
  sale: "Property Sale",
  hotels_villas: "Hotels & Villas",
  rental: "Rental",
  pg_rooms: "PG & Rooms",
  style: "Style Services",
};

const CTA_LABELS: Record<KingsCtaType, string> = {
  book_now: "Book Now",
  check_availability: "Check Availability",
  view_details: "View Details",
  view_property: "View Property",
  contact_seller: "Contact Seller",
  contact_owner: "Contact Owner",
  contact_provider: "Contact Provider",
  contact_designer: "Contact Designer",
  send_enquiry: "Send Enquiry",
  view_portfolio: "View Portfolio",
  request_consultation: "Request Consultation",
};

/** Mirrors the server's KINGS_CATEGORY_CTAS (server stays the authority). */
const CTA_BY_CATEGORY: Record<KingsCategory, KingsCtaType[]> = {
  sale: ["view_property", "contact_seller", "send_enquiry"],
  hotels_villas: ["book_now", "check_availability", "view_details"],
  rental: ["view_details", "contact_owner", "send_enquiry"],
  pg_rooms: ["view_details", "contact_provider", "send_enquiry"],
  style: ["view_portfolio", "contact_designer", "request_consultation"],
};

function allowedCtasFor(category: KingsCategory, bookingEnabled: boolean): KingsCtaType[] {
  const isBookingCta = (cta: KingsCtaType) => cta === "book_now" || cta === "check_availability";
  return (CTA_BY_CATEGORY[category] ?? []).filter((cta) => !isBookingCta(cta) || bookingEnabled);
}

/** Category auto-suggested from the linked listing (always changeable). */
function suggestCategory(listing: KingsListing): KingsCategory {
  if (listing.type === "Stay") return "hotels_villas";
  if (listing.type === "StyleExpert") return "style";
  const listingType = String(listing.listingType || "").toUpperCase();
  const purpose = String(listing.purpose || "").toUpperCase();
  const propertyType = String(listing.propertyType || "").toUpperCase();
  if (purpose.includes("PG") || propertyType.includes("PG") || listingType.includes("PG")) return "pg_rooms";
  if (listingType === "TO_LET") return "rental";
  return "sale";
}

/** react-native-image-picker returns seconds on iOS, milliseconds on some Android builds. */
function normalizeDuration(raw?: number): number {
  const n = Number(raw || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n > 500 ? n / 1000 : n;
}

function durationLabel(seconds?: number): string {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function KingsFormScreen({ navigation, route }: StackScreenProps<"KingsForm">) {
  const videoId = route.params?.videoId;
  const isEdit = Boolean(videoId);
  const { colors } = useTheme();
  const { user } = useVendorAuth();

  const [step, setStep] = useState(isEdit ? 3 : 1);
  const [maxStep, setMaxStep] = useState(isEdit ? 3 : 1);

  /* Step 1 — listings */
  const [listings, setListings] = useState<KingsPartnerListings | null>(null);
  const [listingsLoading, setListingsLoading] = useState(!isEdit);
  const [listingsFailed, setListingsFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<KingsListing | null>(null);

  /* Edit prefill */
  const [existing, setExisting] = useState<KingsVideo | null>(null);
  const [loadingVideo, setLoadingVideo] = useState(isEdit);

  /* Step 2 — video + upload */
  const [asset, setAsset] = useState<{ uri: string; duration: number; fileName?: string; mimeType?: string } | null>(null);
  const [uploaded, setUploaded] = useState<KingsUploadResult | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const abortRef = useRef<(() => void) | null>(null);

  /* Step 3 — details */
  const [caption, setCaption] = useState("");
  const [hashtags, setHashtags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [category, setCategory] = useState<KingsCategory>("rental");
  const [subcategory, setSubcategory] = useState("");
  const [visibility, setVisibility] = useState("public");
  const [customThumb, setCustomThumb] = useState<{ uri: string } | null>(null);

  /* Step 4 — CTA */
  const [ctaType, setCtaType] = useState<KingsCtaType | null>(null);

  /* Publish */
  const [publishing, setPublishing] = useState<false | "publish" | "draft">(false);

  const mounted = useRef(true);

  /* ───────────────────────── data loading ───────────────────────── */

  const loadListings = useCallback(async () => {
    setListingsLoading(true);
    setListingsFailed(false);
    try {
      const res = await KingsApi.listings();
      if (mounted.current) setListings(res);
    } catch {
      if (mounted.current) setListingsFailed(true);
    } finally {
      if (mounted.current) setListingsLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    if (!isEdit) loadListings();
    return () => {
      mounted.current = false;
      abortRef.current?.();
    };
  }, [isEdit, loadListings]);

  useEffect(() => {
    if (!videoId) return;
    let alive = true;
    (async () => {
      try {
        const v = await KingsApi.video(videoId);
        if (!alive) return;
        if (!v) throw new Error("KINGS not found.");
        setExisting(v);
        setCaption(v.caption ?? "");
        setHashtags(Array.isArray(v.hashtags) ? v.hashtags : []);
        setCategory((v.category as KingsCategory) ?? "rental");
        setSubcategory(v.subcategory ?? "");
        setVisibility(v.visibility ?? "public");
        setCtaType((v.ctaType as KingsCtaType) ?? null);
        setUploaded({
          videoUrl: v.videoUrl,
          thumbnailUrl: v.thumbnailUrl ?? "",
          duration: Number(v.duration || 0),
          bytes: 0,
        });
        if (v.listing) {
          setSelected({
            listingId: v.listing.id,
            dbId: String(v.listing.id),
            type: v.listing.type,
            title: v.listing.title || "",
            price: Number(v.listing.price || 0),
            priceLabel: v.listing.priceLabel || "",
            image: v.listing.image || "",
            city: v.listing.city || "",
            status: v.listing.status || "Active",
            bookingEnabled: Boolean(v.listing.bookingEnabled),
            kungsCount: 1,
          });
        }
        setStep(3);
        setMaxStep(3);
      } catch (err: any) {
        if (!alive) return;
        Alert.alert("Error", err?.message ?? "Could not load this KINGS.");
        navigation.goBack();
      } finally {
        if (alive) setLoadingVideo(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [videoId, navigation]);

  /* ───────────────────────── derived ───────────────────────── */

  const bookingEnabled = Boolean(selected?.bookingEnabled ?? existing?.listing?.bookingEnabled);
  const allowedCtas = useMemo(
    () => allowedCtasFor(category, bookingEnabled),
    [category, bookingEnabled],
  );

  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (l: KingsListing) =>
      !q ||
      [l.title, l.city, l.locality].some((v) => String(v ?? "").toLowerCase().includes(q));
    const out: { title: string; data: KingsListing[] }[] = [];
    const stays = (listings?.stays ?? []).filter(match);
    const props = (listings?.properties ?? []).filter(match);
    const experts = (listings?.styleExperts ?? []).filter(match);
    if (stays.length) out.push({ title: "Hotels & Villas", data: stays });
    if (props.length) out.push({ title: "Properties", data: props });
    if (experts.length) out.push({ title: "Style Services", data: experts });
    return out;
  }, [listings, query]);

  const previewSource = uploaded?.videoUrl || asset?.uri || existing?.videoUrl || "";
  const previewThumb = customThumb?.uri || uploaded?.thumbnailUrl || existing?.thumbnailUrl || "";
  const linkedCity = selected?.city || existing?.city || existing?.listing?.city || "";
  const linkedLocality = selected?.locality || existing?.locality || "";
  const linkedTitle = selected?.title || existing?.listing?.title || "";
  const linkedPrice = selected ? formatMoney(selected.price) : existing?.listing?.price ? formatMoney(existing.listing.price) : "";

  const editDirty = isEdit && existing
    ? caption !== (existing.caption ?? "") ||
      category !== existing.category ||
      ctaType !== (existing.ctaType ?? null) ||
      visibility !== (existing.visibility ?? "public") ||
      subcategory !== (existing.subcategory ?? "") ||
      hashtags.join(",") !== (Array.isArray(existing.hashtags) ? existing.hashtags : []).join(",")
    : false;

  const createDirty = !isEdit && Boolean(selected || asset || caption.trim());

  /* ───────────────────────── step logic ───────────────────────── */

  const validateStep = (s: number): string | null => {
    if (s === 1 && !isEdit && !selected) {
      return "Select one of your listings to link this KINGS to.";
    }
    if (s === 2 && !isEdit && !uploaded?.videoUrl) {
      return uploadError ?? "Record or pick a video first.";
    }
    if (s === 3) {
      if (!caption.trim()) return "Add a caption so customers know what this video shows.";
      if (caption.trim().length > 2000) return "Caption must be 2000 characters or fewer.";
    }
    return null;
  };

  const goTo = (num: number) => {
    setStep(num);
    setMaxStep((m) => Math.max(m, num));
    Keyboard.dismiss();
  };

  const goNext = () => {
    const problem = validateStep(step);
    if (problem) {
      Alert.alert("Almost there", problem);
      return;
    }
    goTo(Math.min(5, step + 1));
  };

  const goPrev = () => {
    setStep((s) => Math.max(1, s - 1));
    Keyboard.dismiss();
  };

  const handleBack = () => {
    if (editDirty || createDirty) {
      Alert.alert("Discard changes?", "Your progress will be lost.", [
        { text: "Keep editing", style: "cancel" },
        { text: "Discard", style: "destructive", onPress: () => navigation.goBack() },
      ]);
      return;
    }
    navigation.goBack();
  };

  /* ───────────────────────── listing picker ───────────────────────── */

  const chooseListing = (listing: KingsListing) => {
    setSelected(listing);
    setCategory(suggestCategory(listing));
    setCtaType(null);
  };

  /* ───────────────────────── video + upload ───────────────────────── */

  const startUpload = useCallback(
    (file: { uri: string; duration: number; fileName?: string; mimeType?: string }, thumbnailUri?: string | null) => {
      setUploadError(null);
      setUploadPct(0);
      const { promise, abort } = KingsApi.uploadVideo(
        {
          uri: file.uri,
          fileName: file.fileName,
          mimeType: file.mimeType,
          duration: file.duration,
          thumbnailUri: thumbnailUri ?? undefined,
        },
        (pct) => setUploadPct(pct),
      );
      abortRef.current = abort;
      promise
        .then((res) => {
          if (!res.videoUrl) throw new Error("Upload failed — no video URL returned.");
          if (res.duration > 0 && (res.duration < MIN_DURATION || res.duration > MAX_DURATION)) {
            setUploaded(null);
            setUploadPct(null);
            Alert.alert(
              "Invalid duration",
              `KINGS videos must be ${MIN_DURATION}–${MAX_DURATION} seconds (this one is ${Math.round(res.duration)}s).`,
            );
            return;
          }
          setUploaded(res);
          setUploadPct(null);
          setPlaying(false);
        })
        .catch((err: any) => {
          setUploadPct(null);
          if (err?.message === "Upload cancelled.") {
            setUploadError("Upload cancelled. Tap retry to try again.");
            return;
          }
          setUploadError(err?.message ?? "Video upload failed. Please try again.");
        })
        .finally(() => {
          abortRef.current = null;
        });
    },
    [],
  );

  const onPickedVideo = (uri: string | undefined, rawDuration: number | undefined, fileName?: string, mimeType?: string) => {
    if (!uri) return;
    const seconds = normalizeDuration(rawDuration);
    if (seconds > 0 && (seconds < MIN_DURATION || seconds > MAX_DURATION)) {
      Alert.alert(
        "Invalid duration",
        `KINGS videos must be ${MIN_DURATION}–${MAX_DURATION} seconds (this one is ${Math.round(seconds)}s).`,
      );
      return;
    }
    setAsset({ uri, duration: seconds, fileName, mimeType });
    setUploaded(null);
    setPlaying(false);
    startUpload({ uri, duration: seconds, fileName, mimeType });
  };

  const pickFromLibrary = () => {
    launchImageLibrary({ mediaType: "video", videoQuality: "high" }, (res) => {
      if (res.didCancel) return;
      if (res.errorMessage) {
        Alert.alert("Error", res.errorMessage);
        return;
      }
      const a = res.assets?.[0];
      onPickedVideo(a?.uri, a?.duration, a?.fileName, a?.type);
    });
  };

  const recordVideo = async () => {
    if (Platform.OS === "android") {
      try {
        const grants = await PermissionsAndroid.requestMultiple([
          PermissionsAndroid.PERMISSIONS.CAMERA,
          PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        ]);
        const ok =
          grants[PermissionsAndroid.PERMISSIONS.CAMERA] === PermissionsAndroid.RESULTS.GRANTED &&
          grants[PermissionsAndroid.PERMISSIONS.RECORD_AUDIO] === PermissionsAndroid.RESULTS.GRANTED;
        if (!ok) {
          Alert.alert(
            "Permissions needed",
            "Camera and microphone access are required to record KINGS videos. Please enable them in Android settings.",
          );
          return;
        }
      } catch (e) {
        Alert.alert("Permissions needed", e instanceof Error ? e.message : "Could not request camera access.");
        return;
      }
    }
    launchCamera(
      { mediaType: "video", videoQuality: "high", durationLimit: 60, saveToPhotos: false },
      (res) => {
        if (res.didCancel) return;
        if (res.errorMessage) {
          Alert.alert("Error", res.errorMessage);
          return;
        }
        const a = res.assets?.[0];
        onPickedVideo(a?.uri, a?.duration, a?.fileName, a?.type);
      },
    );
  };

  const cancelUpload = () => {
    abortRef.current?.();
    abortRef.current = null;
    setUploadPct(null);
    setUploadError("Upload cancelled. Tap retry to try again.");
  };

  const retryUpload = () => {
    if (asset) startUpload(asset, customThumb?.uri);
  };

  const changeVideo = () => {
    Alert.alert("Replace video", "Choose a new video source", [
      { text: "Photo Library", onPress: pickFromLibrary },
      { text: "Record Video", onPress: recordVideo },
      { text: "Cancel", style: "cancel" },
    ]);
  };

  const pickCover = () => {
    launchImageLibrary({ mediaType: "photo", quality: 0.8, maxWidth: 1080, maxHeight: 1080 }, (res) => {
      if (res.didCancel) return;
      if (res.errorMessage) {
        Alert.alert("Error", res.errorMessage);
        return;
      }
      const uri = res.assets?.[0]?.uri;
      if (!uri) return;
      setCustomThumb({ uri });
      // The cover must exist as a URL — resend video + cover in one request.
      if (!isEdit && asset) startUpload(asset, uri);
    });
  };

  /* ───────────────────────── hashtags ───────────────────────── */

  const addTag = () => {
    const parts = tagInput
      .split(/[\s,]+/)
      .map((p) => p.trim().replace(/^#+/, "").toLowerCase().replace(/[^a-z0-9_]/g, ""))
      .filter(Boolean);
    setTagInput("");
    if (!parts.length) return;
    setHashtags((prev) => {
      const next = [...prev];
      for (const p of parts) {
        if (!next.includes(p) && next.length < 15) next.push(p);
      }
      return next;
    });
  };

  const changeCategory = (next: KingsCategory) => {
    setCategory(next);
    const allowed = allowedCtasFor(next, bookingEnabled);
    if (ctaType && !allowed.includes(ctaType)) setCtaType(allowed[0] ?? null);
  };

  /* ───────────────────────── publish ───────────────────────── */

  const submit = async (asDraft: boolean) => {
    if (publishing) return;
    setPublishing(asDraft ? "draft" : "publish");
    try {
      if (isEdit && videoId) {
        await KingsApi.updateVideo(videoId, {
          caption: caption.trim(),
          hashtags,
          category,
          visibility,
          subcategory,
          ctaType,
          city: existing?.city ?? "",
          locality: existing?.locality ?? "",
          thumbnailUrl: uploaded?.thumbnailUrl ?? "",
        });
        Alert.alert("Saved", "Your KINGS has been updated.");
      } else {
        const problem = validateStep(1) ?? validateStep(2) ?? validateStep(3);
        if (problem) {
          setPublishing(false);
          Alert.alert("Almost there", problem);
          return;
        }
        await KingsApi.createVideo({
          videoUrl: uploaded?.videoUrl ?? "",
          thumbnailUrl: uploaded?.thumbnailUrl ?? "",
          duration: Math.round(uploaded?.duration || asset?.duration || 0),
          caption: caption.trim(),
          hashtags,
          category,
          subcategory,
          city: linkedCity,
          locality: linkedLocality,
          visibility,
          ctaType,
          linkedListingId: selected?.listingId ?? "",
          linkedListingType: selected?.type ?? "Property",
          ...(asDraft ? { status: "draft" as const } : {}),
        });
        Alert.alert(
          asDraft ? "Saved as draft" : "Published",
          asDraft
            ? "Your KINGS is saved as a draft — publish it any time from My KINGS."
            : "Your KINGS is live in the customer feed (or queued for review).",
        );
      }
      navigation.goBack();
    } catch (err: any) {
      Alert.alert("Error", err?.message ?? "Could not save this KINGS.");
    } finally {
      setPublishing(false);
    }
  };

  /* ───────────────────────── render helpers ───────────────────────── */

  const renderListingRow = ({ item }: { item: KingsListing }) => {
    const active = selected?.listingId === item.listingId && selected?.type === item.type;
    return (
      <Pressable
        onPress={() => chooseListing(item)}
        style={[
          styles.listingRow,
          {
            backgroundColor: active ? `${colors.primary}0A` : colors.surface,
            borderColor: active ? colors.primary : colors.border,
          },
        ]}
      >
        <SmartImage uri={resolveImageUrl(item.image)} style={styles.listingThumb} />
        <View style={{ flex: 1, gap: 3 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text style={[styles.listingTitle, { color: colors.text }]} numberOfLines={1}>
              {item.title}
            </Text>
            <StatusPill meta={listingStatusMeta(item.status)} small />
          </View>
          <Text style={{ color: colors.primary, fontSize: 13, fontWeight: "800" }}>
            {item.type === "StyleExpert" ? item.priceLabel || "Consultation" : formatMoney(item.price)}
            {item.city ? <Text style={{ color: colors.textMuted, fontWeight: "600" }}>{` · ${item.city}`}</Text> : null}
          </Text>
          <View style={styles.listingMetaRow}>
            <View style={[styles.miniTag, { backgroundColor: colors.chipBg }]}>
              <Ionicons name="videocam-outline" size={11} color={colors.textMuted} />
              <Text style={[styles.miniTagText, { color: colors.textMuted }]}>
                {item.kungsCount ?? 0} KINGS
              </Text>
            </View>
            {item.bookingEnabled ? (
              <View style={[styles.miniTag, { backgroundColor: "rgba(14,159,110,0.12)" }]}>
                <Ionicons name="calendar-outline" size={11} color="#0E9F6E" />
                <Text style={[styles.miniTagText, { color: "#0E9F6E" }]}>Bookable</Text>
              </View>
            ) : null}
          </View>
        </View>
        <Ionicons
          name={active ? "checkmark-circle" : "ellipse-outline"}
          size={22}
          color={active ? colors.primary : colors.border}
        />
      </Pressable>
    );
  };

  const stepOne = () => {
    if (isEdit) {
      return (
        <View style={styles.content}>
          <View style={[styles.lockedCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <SmartImage uri={resolveImageUrl(existing?.listing?.image ?? previewThumb)} style={styles.lockedThumb} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.listingTitle, { color: colors.text }]} numberOfLines={2}>
                {linkedTitle || "Linked listing"}
              </Text>
              {linkedPrice ? (
                <Text style={{ color: colors.primary, fontSize: 13, fontWeight: "800", marginTop: 3 }}>
                  {linkedPrice}
                </Text>
              ) : null}
              <View style={{ marginTop: 6 }}>
                <StatusPill meta={listingStatusMeta(existing?.listing?.status)} small />
              </View>
            </View>
          </View>
          <View style={[styles.noteBox, { backgroundColor: colors.chipBg }]}>
            <Ionicons name="lock-closed-outline" size={15} color={colors.textMuted} />
            <Text style={{ color: colors.textMuted, fontSize: 12.5, flex: 1, lineHeight: 18 }}>
              The linked listing can't be changed after publishing. Create a new KINGS to link another listing.
            </Text>
          </View>
        </View>
      );
    }

    if (listingsLoading && !listings) {
      return (
        <View style={styles.content}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} height={92} radius={14} />
          ))}
        </View>
      );
    }

    if (listingsFailed && !listings) {
      return (
        <StateView
          visible
          full={false}
          kind="error"
          title="Couldn't load your listings"
          message="Please check your connection and retry."
          onRetry={loadListings}
          style={{ marginTop: 30 }}
        />
      );
    }

    if ((listings?.total ?? 0) === 0) {
      return (
        <StateView
          visible
          full={false}
          title="No listings yet"
          message="A KINGS must be linked to one of your own listings. Add a listing first, then come back."
          actionLabel="Go to listings"
          onAction={() => (navigation as unknown as any).navigate("Main", { screen: "Manage" })}
          style={{ marginTop: 30 }}
        />
      );
    }

    if (sections.length === 0) {
      return (
        <StateView
          visible
          full={false}
          title="No matches"
          message={`Nothing matches "${query}". Try another title or city.`}
          onAction={() => setQuery("")}
          actionLabel="Clear search"
          style={{ marginTop: 30 }}
        />
      );
    }

    return (
      <View style={{ flex: 1 }}>
        <View style={[styles.searchWrap, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Ionicons name="search" size={17} color={colors.textMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search your listings by title or city"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            returnKeyType="search"
            style={{ flex: 1, color: colors.text, fontSize: 14.5, paddingVertical: 0 }}
          />
          {query ? (
            <Pressable onPress={() => setQuery("")} hitSlop={8}>
              <Ionicons name="close-circle" size={17} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
        <SectionList
          sections={sections}
          style={{ flex: 1 }}
          keyExtractor={(item, i) => `${item.type}_${String(item.listingId)}_${i}`}
          renderItem={renderListingRow}
          renderSectionHeader={({ section }) => (
            <Text style={[styles.sectionTitle, { color: colors.textMuted }]}>{section.title}</Text>
          )}
          stickySectionHeadersEnabled={false}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          windowSize={10}
          initialNumToRender={12}
        />
      </View>
    );
  };

  const stepTwo = () => {
    if (isEdit) {
      return (
        <View style={styles.content}>
          <View style={[styles.lockedCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <SmartImage uri={resolveImageUrl(previewThumb)} style={styles.lockedThumb} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.listingTitle, { color: colors.text }]} numberOfLines={2}>
                Uploaded video
              </Text>
              <Text style={{ color: colors.textMuted, fontSize: 12.5, marginTop: 4 }}>
                {durationLabel(existing?.duration)} · {existing?.category ? CATEGORY_LABELS[existing.category] : ""}
              </Text>
            </View>
          </View>
          <View style={[styles.noteBox, { backgroundColor: colors.chipBg }]}>
            <Ionicons name="lock-closed-outline" size={15} color={colors.textMuted} />
            <Text style={{ color: colors.textMuted, fontSize: 12.5, flex: 1, lineHeight: 18 }}>
              The uploaded video can't be replaced. Create a new KINGS to use a different video.
            </Text>
          </View>
        </View>
      );
    }

    if (!asset) {
      return (
        <View style={styles.content}>
          <View style={[styles.dropZone, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            <View style={[styles.dropIcon, { backgroundColor: `${colors.primary}14` }]}>
              <Ionicons name="videocam-outline" size={28} color={colors.primary} />
            </View>
            <Text style={[styles.dropTitle, { color: colors.text }]}>Add your video</Text>
            <Text style={{ color: colors.textMuted, fontSize: 12.5, textAlign: "center", lineHeight: 18 }}>
              {MIN_DURATION}–{MAX_DURATION} seconds · up to 50 MB · MP4, MOV or WebM
            </Text>
          </View>
          <Button
            label="Choose from library"
            variant="outline"
            onPress={pickFromLibrary}
            icon={<Ionicons name="images-outline" size={18} color={colors.primary} />}
            style={{ marginTop: 16 }}
          />
          <Button
            label="Record video"
            onPress={recordVideo}
            icon={<Ionicons name="camera-outline" size={18} color={colors.onPrimary} />}
            style={{ marginTop: 10 }}
          />
        </View>
      );
    }

    return (
      <View style={styles.content}>
        <View style={[styles.playerWrap, { backgroundColor: "#000" }]}>
          <Video
            source={{ uri: previewSource }}
            style={styles.player}
            paused={!playing}
            controls
            repeat
            resizeMode="cover"
            onEnd={() => setPlaying(false)}
          />
          {!playing ? (
            <Pressable onPress={() => setPlaying(true)} style={styles.playBtn} hitSlop={8}>
              <Ionicons name="play-circle" size={56} color="rgba(255,255,255,0.92)" />
            </Pressable>
          ) : null}
        </View>

        <View style={styles.videoMetaRow}>
          <Text style={{ color: colors.textMuted, fontSize: 12.5, fontWeight: "700" }}>
            {durationLabel(uploaded?.duration || asset.duration)} · {asset.fileName ?? "video"}
          </Text>
          <Pressable onPress={changeVideo} hitSlop={8}>
            <Text style={{ color: colors.primary, fontSize: 12.5, fontWeight: "800" }}>Change video</Text>
          </Pressable>
        </View>

        {uploadPct !== null ? (
          <View style={styles.progressBlock}>
            <View style={[styles.progressTrack, { backgroundColor: colors.chipBg }]}>
              <View style={[styles.progressFill, { backgroundColor: colors.primary, width: `${uploadPct}%` }]} />
            </View>
            <View style={styles.progressRow}>
              <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: "700" }}>
                Uploading… {uploadPct}%
              </Text>
              <Pressable onPress={cancelUpload} hitSlop={8}>
                <Text style={{ color: colors.danger, fontSize: 12.5, fontWeight: "800" }}>Cancel</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {uploadError && !uploaded ? (
          <View style={[styles.errorBox, { backgroundColor: `${colors.danger}12` }]}>
            <Ionicons name="alert-circle-outline" size={16} color={colors.danger} />
            <Text style={{ color: colors.danger, fontSize: 12.5, flex: 1, lineHeight: 18 }}>{uploadError}</Text>
            <Pressable onPress={retryUpload} hitSlop={8}>
              <Text style={{ color: colors.primary, fontSize: 12.5, fontWeight: "800" }}>Retry</Text>
            </Pressable>
          </View>
        ) : null}

        {uploaded?.videoUrl && uploadPct === null ? (
          <View style={[styles.okBox, { backgroundColor: "rgba(14,159,110,0.10)" }]}>
            <Ionicons name="checkmark-circle" size={16} color="#0E9F6E" />
            <Text style={{ color: "#0E9F6E", fontSize: 12.5, fontWeight: "700", flex: 1 }}>
              Uploaded to KINGS
              {uploaded.bytes ? ` · ${(uploaded.bytes / (1024 * 1024)).toFixed(1)} MB` : ""}
            </Text>
          </View>
        ) : null}
      </View>
    );
  };

  const stepThree = () => (
    <View style={styles.content}>
      <Input
        label="Caption"
        value={caption}
        onChangeText={setCaption}
        placeholder="Tell customers what this video shows…"
        multiline
        maxLength={2000}
      />

      <Text style={[styles.fieldLabel, { color: colors.text }]}>Hashtags</Text>
      <View style={styles.hashWrap}>
        {hashtags.map((tag) => (
          <Pressable
            key={tag}
            onPress={() => setHashtags((prev) => prev.filter((t) => t !== tag))}
            style={[styles.hashChip, { backgroundColor: colors.chipBg, borderColor: colors.border }]}
          >
            <Text style={{ color: colors.text, fontSize: 12.5, fontWeight: "700" }}>#{tag}</Text>
            <Ionicons name="close" size={12} color={colors.textMuted} />
          </Pressable>
        ))}
        <View style={[styles.hashInput, { borderColor: colors.border, backgroundColor: colors.surface }]}>
          <TextInput
            value={tagInput}
            onChangeText={setTagInput}
            onSubmitEditing={addTag}
            placeholder={hashtags.length >= 15 ? "Max 15 hashtags" : "Add hashtag"}
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            returnKeyType="done"
            editable={hashtags.length < 15}
            style={{ flex: 1, color: colors.text, fontSize: 13.5, paddingVertical: 8 }}
          />
          <Pressable onPress={addTag} hitSlop={6} disabled={hashtags.length >= 15}>
            <Ionicons name="add-circle" size={20} color={colors.primary} />
          </Pressable>
        </View>
      </View>

      <Text style={[styles.fieldLabel, { color: colors.text }]}>Category</Text>
      <View style={styles.chipWrap}>
        {(Object.keys(CATEGORY_LABELS) as KingsCategory[]).map((c) => (
          <Chip
            key={c}
            label={CATEGORY_LABELS[c]}
            selected={category === c}
            onPress={() => changeCategory(c)}
          />
        ))}
      </View>

      <Input
        label="Subcategory (optional)"
        value={subcategory}
        onChangeText={setSubcategory}
        placeholder="e.g. 2 BHK, Pool Villa, Modular Kitchen"
        maxLength={60}
        style={{ marginTop: 16 }}
      />

      <Text style={[styles.fieldLabel, { color: colors.text }]}>Location (from your listing)</Text>
      <View style={[styles.lockedField, { backgroundColor: colors.chipBg, borderColor: colors.border }]}>
        <Ionicons name="location-outline" size={16} color={colors.textMuted} />
        <Text style={{ color: colors.text, fontSize: 13.5, fontWeight: "600", flex: 1 }} numberOfLines={2}>
          {[linkedLocality, linkedCity].filter(Boolean).join(", ") || "Not set on this listing"}
        </Text>
        <Ionicons name="lock-closed" size={13} color={colors.textMuted} />
      </View>

      <Text style={[styles.fieldLabel, { color: colors.text }]}>Visibility</Text>
      <View style={styles.chipWrap}>
        {[
          { key: "public", label: "Public" },
          { key: "followers", label: "Followers" },
          { key: "private", label: "Private" },
        ].map((v) => (
          <Chip
            key={v.key}
            label={v.label}
            selected={visibility === v.key}
            onPress={() => setVisibility(v.key)}
          />
        ))}
      </View>

      <Text style={[styles.fieldLabel, { color: colors.text }]}>Cover frame</Text>
      <View style={[styles.coverRow, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <SmartImage uri={resolveImageUrl(previewThumb)} style={styles.coverThumb} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: colors.text, fontSize: 13, fontWeight: "700" }}>
            {customThumb ? "Custom cover" : "Auto-generated frame"}
          </Text>
          <Text style={{ color: colors.textMuted, fontSize: 12, marginTop: 2, lineHeight: 17 }}>
            {isEdit
              ? "The cover is set when the KINGS is created."
              : customThumb
              ? "Your cover is uploaded together with the video."
              : "KINGS derives a cover from the video. You can pick your own."}
          </Text>
        </View>
        {!isEdit ? (
          <Pressable onPress={pickCover} hitSlop={8} style={{ paddingHorizontal: 4 }}>
            <Text style={{ color: colors.primary, fontSize: 12.5, fontWeight: "800" }}>
              {customThumb ? "Change" : "Pick"}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );

  const stepFour = () => (
    <View style={styles.content}>
      <Text style={{ color: colors.textMuted, fontSize: 13, lineHeight: 20 }}>
        Customers see this button on your KINGS. Only actions that work for{" "}
        {CATEGORY_LABELS[category].toLowerCase()} are available.
      </Text>

      <View style={[styles.chipWrap, { marginTop: 16 }]}>
        {allowedCtas.map((cta) => (
          <Chip
            key={cta}
            label={CTA_LABELS[cta]}
            selected={ctaType === cta}
            onPress={() => setCtaType(cta)}
          />
        ))}
        <Chip label="No button" selected={ctaType === null} onPress={() => setCtaType(null)} />
      </View>

      {category === "hotels_villas" && !bookingEnabled ? (
        <View style={[styles.noteBox, { backgroundColor: colors.chipBg, marginTop: 18 }]}>
          <Ionicons name="information-circle-outline" size={15} color={colors.textMuted} />
          <Text style={{ color: colors.textMuted, fontSize: 12.5, flex: 1, lineHeight: 18 }}>
            Booking options (Book Now / Check Availability) appear once booking is enabled on this listing.
          </Text>
        </View>
      ) : null}

      {ctaType ? (
        <View style={[styles.ctaPreview, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Text style={{ color: colors.textMuted, fontSize: 11.5, fontWeight: "800", letterSpacing: 1 }}>
            CUSTOMERS WILL SEE
          </Text>
          <View style={[styles.fakeCta, { backgroundColor: colors.primary }]}>
            <Text style={{ color: colors.onPrimary, fontSize: 14, fontWeight: "800" }}>
              {CTA_LABELS[ctaType]}
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );

  const stepFive = () => (
    <View style={styles.content}>
      <View style={[styles.feedCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <View style={styles.feedVideoWrap}>
          <Video
            source={{ uri: previewSource }}
            style={styles.player}
            paused={!playing}
            controls
            repeat
            resizeMode="cover"
            poster={resolveImageUrl(previewThumb)}
            onEnd={() => setPlaying(false)}
          />
          {!playing ? (
            <Pressable onPress={() => setPlaying(true)} style={styles.playBtn} hitSlop={8}>
              <Ionicons name="play-circle" size={56} color="rgba(255,255,255,0.92)" />
            </Pressable>
          ) : null}
        </View>

        <View style={styles.feedBody}>
          <View style={styles.creatorRow}>
            {user?.profileImage ? (
              <SmartImage uri={resolveImageUrl(user.profileImage)} style={styles.creatorAvatar} />
            ) : (
              <View style={[styles.creatorAvatar, styles.creatorFallback, { backgroundColor: `${colors.primary}16` }]}>
                <Text style={{ color: colors.primary, fontSize: 13, fontWeight: "900" }}>
                  {vendorName(user).slice(0, 1).toUpperCase()}
                </Text>
              </View>
            )}
            <Text style={{ color: colors.text, fontSize: 13.5, fontWeight: "800" }} numberOfLines={1}>
              {vendorName(user)}
            </Text>
            <View style={{ flex: 1 }} />
            <View style={[styles.badge, { backgroundColor: colors.chipBg }]}>
              <Text style={{ color: colors.textMuted, fontSize: 10.5, fontWeight: "800" }}>
                {CATEGORY_LABELS[category]}
              </Text>
            </View>
          </View>

          <Text style={{ color: colors.text, fontSize: 13.5, lineHeight: 19 }}>{caption.trim()}</Text>
          {hashtags.length ? (
            <Text style={{ color: colors.primary, fontSize: 13, fontWeight: "700", lineHeight: 19 }}>
              {hashtags.map((h) => `#${h}`).join(" ")}
            </Text>
          ) : null}

          <View style={styles.badgeRow}>
            {linkedTitle ? (
              <View style={[styles.badge, { backgroundColor: colors.chipBg }]}>
                <Ionicons name="business-outline" size={11} color={colors.textMuted} />
                <Text style={{ color: colors.textMuted, fontSize: 11, fontWeight: "700" }} numberOfLines={1}>
                  {linkedTitle}
                </Text>
              </View>
            ) : null}
            {linkedCity ? (
              <View style={[styles.badge, { backgroundColor: colors.chipBg }]}>
                <Ionicons name="location-outline" size={11} color={colors.textMuted} />
                <Text style={{ color: colors.textMuted, fontSize: 11, fontWeight: "700" }}>
                  {linkedCity}
                </Text>
              </View>
            ) : null}
            {linkedPrice ? (
              <View style={[styles.badge, { backgroundColor: colors.chipBg }]}>
                <Text style={{ color: colors.textMuted, fontSize: 11, fontWeight: "700" }}>{linkedPrice}</Text>
              </View>
            ) : null}
          </View>

          {ctaType ? (
            <View style={[styles.fakeCta, { backgroundColor: colors.primary, marginTop: 12 }]}>
              <Text style={{ color: colors.onPrimary, fontSize: 14.5, fontWeight: "800" }}>
                {CTA_LABELS[ctaType]}
              </Text>
            </View>
          ) : (
            <Text style={{ color: colors.textMuted, fontSize: 12, marginTop: 10 }}>
              No action button — customers can watch and share only.
            </Text>
          )}
        </View>
      </View>

      <Text style={{ color: colors.textMuted, fontSize: 12, textAlign: "center", marginTop: 12, lineHeight: 18 }}>
        {isEdit
          ? "Saving updates the caption, hashtags, category, visibility and action button."
          : "Publishing sends your KINGS live (or to review if partner review is enabled)."}
      </Text>
    </View>
  );

  const stepBody = () => {
    switch (step) {
      case 1:
        return stepOne();
      case 2:
        return stepTwo();
      case 3:
        return stepThree();
      case 4:
        return stepFour();
      default:
        return stepFive();
    }
  };

  /* ───────────────────────── screen ───────────────────────── */

  if (isEdit && loadingVideo) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        <View style={{ paddingHorizontal: 16, paddingTop: 46 }}>
          <ScreenHeader title="Edit KINGS" onBack={() => navigation.goBack()} />
        </View>
        <StateView visible kind="loading" title="Loading your KINGS…" />
      </View>
    );
  }

  const useList = step === 1 && !isEdit;

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={{ paddingHorizontal: 16, paddingTop: 46 }}>
        <ScreenHeader
          title={isEdit ? "Edit KINGS" : "Create KINGS"}
          subtitle={`Step ${step} of 5 · ${STEPS[step - 1]}`}
          onBack={handleBack}
        />
      </View>

      {/* Step indicator */}
      <View style={styles.stepRow}>
        {STEPS.map((label, i) => {
          const num = i + 1;
          const active = num === step;
          const done = num < step;
          const reachable = num <= maxStep;
          return (
            <Pressable
              key={label}
              disabled={!reachable}
              onPress={() => {
                setStep(num);
                Keyboard.dismiss();
              }}
              style={styles.stepItem}
            >
              <View
                style={[
                  styles.stepDot,
                  {
                    backgroundColor: active ? colors.primary : done ? colors.success : colors.chipBg,
                    borderColor: active ? colors.primary : colors.border,
                  },
                ]}
              >
                {done && !active ? (
                  <Ionicons name="checkmark" size={12} color="#fff" />
                ) : (
                  <Text
                    style={{
                      color: active ? colors.onPrimary : colors.textMuted,
                      fontSize: 11,
                      fontWeight: "800",
                    }}
                  >
                    {num}
                  </Text>
                )}
              </View>
              <Text
                style={[styles.stepLabel, { color: active ? colors.primary : colors.textMuted }]}
                numberOfLines={1}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {useList ? (
        stepOne()
      ) : (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {stepBody()}
        </ScrollView>
      )}

      {/* Footer actions */}
      <View style={[styles.footer, { borderTopColor: colors.border, backgroundColor: colors.background }]}>
        {step > 1 && step < 5 ? (
          <Button label="Back" variant="outline" onPress={goPrev} style={{ flex: 1 }} />
        ) : null}
        {step < 5 ? (
          <Button label="Continue" onPress={goNext} style={{ flex: 2 }} />
        ) : isEdit ? (
          <Button
            label="Save changes"
            loading={publishing === "publish"}
            onPress={() => submit(false)}
            style={{ flex: 1 }}
          />
        ) : (
          <>
            <Button
              label="Save draft"
              variant="outline"
              loading={publishing === "draft"}
              onPress={() => submit(true)}
              style={{ flex: 1 }}
            />
            <Button
              label="Publish"
              loading={publishing === "publish"}
              onPress={() => submit(false)}
              style={{ flex: 1.4 }}
            />
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  stepRow: {
    flexDirection: "row",
    paddingHorizontal: 12,
    paddingVertical: 12,
    gap: 4,
  },
  stepItem: { flex: 1, alignItems: "center", gap: 4 },
  stepDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  stepLabel: { fontSize: 10.5, fontWeight: "700" },
  content: { paddingHorizontal: 16, paddingBottom: 16 },
  scrollContent: { paddingBottom: 24 },
  listContent: { paddingHorizontal: 16, paddingBottom: 32, gap: 10 },
  sectionTitle: {
    fontSize: 11.5,
    fontWeight: "800",
    letterSpacing: 1,
    marginTop: 10,
    marginBottom: 2,
    textTransform: "uppercase",
  },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 4,
    paddingHorizontal: 12,
    height: 46,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  listingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 14,
    borderWidth: 1,
    padding: 10,
  },
  listingThumb: { width: 64, height: 64, borderRadius: 10 },
  listingTitle: { fontSize: 14, fontWeight: "800", flexShrink: 1 },
  listingMetaRow: { flexDirection: "row", gap: 6, marginTop: 2 },
  miniTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  miniTagText: { fontSize: 10.5, fontWeight: "700" },
  lockedCard: {
    flexDirection: "row",
    gap: 12,
    alignItems: "center",
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
  },
  lockedThumb: { width: 76, height: 76, borderRadius: 12 },
  noteBox: {
    flexDirection: "row",
    gap: 8,
    alignItems: "flex-start",
    borderRadius: 12,
    padding: 12,
    marginTop: 14,
  },
  dropZone: {
    borderRadius: 18,
    borderWidth: 1,
    borderStyle: "dashed",
    alignItems: "center",
    paddingVertical: 34,
    gap: 8,
  },
  dropIcon: {
    width: 58,
    height: 58,
    borderRadius: 29,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  dropTitle: { fontSize: 16, fontWeight: "800" },
  playerWrap: {
    width: "100%",
    height: 320,
    borderRadius: 16,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  player: { width: "100%", height: "100%" },
  playBtn: { position: "absolute", alignItems: "center", justifyContent: "center" },
  videoMetaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 10,
  },
  progressBlock: { marginTop: 12, gap: 8 },
  progressTrack: { height: 8, borderRadius: 4, overflow: "hidden" },
  progressFill: { height: 8, borderRadius: 4 },
  progressRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  errorBox: {
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
    borderRadius: 12,
    padding: 12,
    marginTop: 12,
  },
  okBox: {
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
    borderRadius: 12,
    padding: 12,
    marginTop: 12,
  },
  fieldLabel: { fontSize: 13.5, fontWeight: "600", marginTop: 18, marginBottom: 8 },
  hashWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  hashChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  hashInput: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    minWidth: 150,
    flex: 1,
  },
  chipWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  lockedField: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    minHeight: 48,
    paddingVertical: 10,
  },
  coverRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 10,
  },
  coverThumb: { width: 56, height: 72, borderRadius: 10 },
  ctaPreview: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    marginTop: 20,
    gap: 10,
  },
  fakeCta: {
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  feedCard: {
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  feedVideoWrap: {
    width: "100%",
    height: 380,
    backgroundColor: "#000",
    alignItems: "center",
    justifyContent: "center",
  },
  feedBody: { padding: 14, gap: 8 },
  creatorRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  creatorAvatar: { width: 30, height: 30, borderRadius: 15 },
  creatorFallback: { alignItems: "center", justifyContent: "center" },
  badgeRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 4 },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    maxWidth: 220,
  },
  footer: {
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
