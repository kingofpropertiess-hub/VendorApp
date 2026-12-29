/**
 * My KINGS — partner dashboard for short business videos linked to listings.
 * GET /kings/partner/videos?status= — statusCounts ride the same envelope,
 * every number below comes straight from the backend (no fabricated data).
 */

import React, { useCallback, useRef, useState } from "react";
import {
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Ionicons from "react-native-vector-icons/Ionicons";
import { useTheme } from "../../theme/ThemeProvider";
import { KingsApi } from "../../lib/api";
import { StatusPill } from "../../components/Pill";
import type { PillMeta } from "../../components/Pill";
import { SmartImage } from "../../components/ui/SmartImage";
import { StateView } from "../../components/ui/StateView";
import { Skeleton } from "../../components/ui/Skeleton";
import { ModalSheet } from "../../components/ui/ModalSheet";
import { resolveImageUrl } from "../../lib/config";
import type { KingsVideo } from "../../lib/types";
import type { StackScreenProps } from "../../navigation/types";

type FilterKey = "" | "live" | "pending" | "rejected" | "draft";

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "", label: "All" },
  { key: "live", label: "Live" },
  { key: "pending", label: "Pending review" },
  { key: "rejected", label: "Rejected" },
  { key: "draft", label: "Draft" },
];

/** Query value → moderationStatus keys counted by the backend aggregate. */
const COUNT_KEYS: Record<Exclude<FilterKey, "">, string[]> = {
  live: ["published", "live"],
  pending: ["under_review", "pending"],
  rejected: ["rejected"],
  draft: ["draft"],
};

function filterCount(counts: Record<string, number> | undefined, key: FilterKey): number {
  if (!counts) return 0;
  if (key === "") return Object.values(counts).reduce((sum, n) => sum + (Number(n) || 0), 0);
  return COUNT_KEYS[key].reduce((sum, k) => sum + (Number(counts[k]) || 0), 0);
}

function kingsStatusMeta(status?: string): PillMeta {
  switch (status) {
    case "published":
      return { label: "Live", color: "#0E9F6E", bg: "rgba(14,159,110,0.12)" };
    case "draft":
      return { label: "Draft", color: "#6C757D", bg: "rgba(108,117,125,0.14)" };
    case "under_review":
      return { label: "Pending review", color: "#D97706", bg: "rgba(217,119,6,0.12)" };
    case "processing":
      return { label: "Processing", color: "#2563EB", bg: "rgba(37,99,235,0.10)" };
    case "rejected":
      return { label: "Rejected", color: "#DC2626", bg: "rgba(220,38,38,0.12)" };
    case "removed":
      return { label: "Removed", color: "#DC2626", bg: "rgba(220,38,38,0.10)" };
    default:
      return { label: status ?? "Unknown", color: "#6C757D", bg: "rgba(108,117,125,0.12)" };
  }
}

function durationLabel(seconds?: number): string {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function KingsScreen({ navigation }: StackScreenProps<"Kings">) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  const [filter, setFilter] = useState<FilterKey>("");
  const [videos, setVideos] = useState<KingsVideo[]>([]);
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<KingsVideo | null>(null);
  const [deleting, setDeleting] = useState(false);
  const mounted = useRef(true);

  const load = useCallback(
    async (asRefresh = false, cursor?: string) => {
      if (cursor) setLoadingMore(true);
      else if (asRefresh) setRefreshing(true);
      else setLoading(true);
      setFailed(false);
      try {
        const res = await KingsApi.videos({ status: filter || undefined, cursor });
        if (mounted.current) {
          setVideos((prev) => (cursor ? [...prev, ...res.videos] : res.videos));
          setStatusCounts(res.statusCounts ?? {});
          setNextCursor(res.nextCursor);
          setHasMore(res.hasMore);
        }
      } catch {
        if (mounted.current) setFailed(true);
      } finally {
        if (mounted.current) {
          if (cursor) setLoadingMore(false);
          else {
            setLoading(false);
            setRefreshing(false);
          }
        }
      }
    },
    [filter],
  );

  React.useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  React.useEffect(() => {
    const sub = navigation.addListener("focus", () => load(true));
    return sub;
  }, [navigation, load]);

  const confirmDelete = (video: KingsVideo) => {
    Alert.alert(
      "Delete this KINGS?",
      "It will be removed from your profile and the customer feed. This cannot be undone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            setDeleting(true);
            try {
              await KingsApi.removeVideo(video.id);
              setSelected(null);
              await load(true);
            } catch (err: any) {
              Alert.alert("Error", err?.message ?? "Could not delete this KINGS.");
            } finally {
              setDeleting(false);
            }
          },
        },
      ],
    );
  };

  const shareVideo = async (video: KingsVideo) => {
    try {
      const message = video.videoUrl ? `${video.caption || "KINGS"}\n${video.videoUrl}` : video.caption;
      await Share.share({ message });
    } catch {
      // share sheet dismissed
    }
  };

  const openActions = (video: KingsVideo) => setSelected(video);

  const renderItem = ({ item }: { item: KingsVideo }) => (
    <Pressable
      style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
      onPress={() => openActions(item)}
    >
      <View style={styles.thumbWrap}>
        <SmartImage uri={resolveImageUrl(item.thumbnailUrl)} style={styles.thumb} />
        <View style={styles.thumbTop}>
          <StatusPill meta={kingsStatusMeta(item.moderationStatus)} small />
        </View>
        <View style={styles.playOverlay} pointerEvents="none">
          <Ionicons name="play-circle" size={36} color="rgba(255,255,255,0.92)" />
        </View>
        <View style={styles.durationChip}>
          <Text style={styles.durationText}>{durationLabel(item.duration)}</Text>
        </View>
      </View>
      <View style={styles.cardBody}>
        <Text style={[styles.caption, { color: colors.text }]} numberOfLines={2}>
          {item.caption || "Untitled KINGS"}
        </Text>
        <View style={styles.countsRow}>
          <Ionicons name="eye-outline" size={13} color={colors.textMuted} />
          <Text style={[styles.count, { color: colors.textMuted }]}>{item.counts?.views ?? 0}</Text>
          <Ionicons name="heart-outline" size={13} color={colors.textMuted} />
          <Text style={[styles.count, { color: colors.textMuted }]}>{item.counts?.likes ?? 0}</Text>
          <Ionicons name="chatbubble-outline" size={13} color={colors.textMuted} />
          <Text style={[styles.count, { color: colors.textMuted }]}>{item.counts?.comments ?? 0}</Text>
        </View>
      </View>
    </Pressable>
  );

  const header = (
    <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
      <View>
        <Text style={[styles.eyebrow, { color: colors.textMuted }]}>KINGS</Text>
        <Text style={[styles.title, { color: colors.text }]}>My KINGS</Text>
      </View>
      <Pressable
        onPress={() => navigation.navigate("KingsForm", {})}
        style={[styles.addBtn, { backgroundColor: colors.primary }]}
        accessibilityLabel="Create KINGS"
      >
        <Ionicons name="add" size={22} color={colors.onPrimary} />
      </Pressable>
    </View>
  );

  const filterRow = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
      {FILTERS.map((f) => {
        const active = filter === f.key;
        const count = filterCount(statusCounts, f.key);
        return (
          <Pressable
            key={f.key || "all"}
            onPress={() => setFilter(f.key)}
            style={[
              styles.filterChip,
              {
                backgroundColor: active ? colors.primary : colors.surface,
                borderColor: active ? colors.primary : colors.border,
              },
            ]}
          >
            <Text style={[styles.filterText, { color: active ? colors.onPrimary : colors.text }]}>
              {f.label}
            </Text>
            <View
              style={[
                styles.filterBadge,
                { backgroundColor: active ? "rgba(255,255,255,0.22)" : colors.chipBg },
              ]}
            >
              <Text style={[styles.filterBadgeText, { color: active ? colors.onPrimary : colors.textMuted }]}>
                {count}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </ScrollView>
  );

  let body: React.ReactNode;
  if (loading && videos.length === 0) {
      body = (
      <View style={styles.grid}>
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} height={230} radius={16} style={styles.skeletonCard} />
        ))}
      </View>
    );
  } else if (videos.length === 0 && failed) {
    body = (
      <StateView
        visible
        full={false}
        kind="error"
        title="Couldn't load your KINGS"
        message="A network issue interrupted the request. Please retry."
        onRetry={() => load()}
        style={styles.stateBlock}
      />
    );
  } else if (videos.length === 0) {
    body = (
      <StateView
        visible
        full={false}
        title="No KINGS yet"
        message="Create short videos linked to your listings to reach customers in the KINGS feed."
        actionLabel="Create KINGS"
        onAction={() => navigation.navigate("KingsForm", {})}
        style={styles.stateBlock}
      />
    );
  } else {
    body = (
      <FlatList
        data={videos}
        keyExtractor={(item, i) => String(item.id ?? i)}
        numColumns={2}
        columnWrapperStyle={styles.column}
        renderItem={renderItem}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={colors.primary} />
        }
        onEndReachedThreshold={0.4}
        onEndReached={() => {
          if (hasMore && !loadingMore && nextCursor) load(false, nextCursor);
        }}
        ListFooterComponent={
          loadingMore ? (
            <View style={styles.footerLoading}>
              <Skeleton height={230} radius={16} />
            </View>
          ) : undefined
        }
      />
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      {header}
      {filterRow}
      {body}

      <ModalSheet visible={!!selected} onClose={() => setSelected(null)} height="72%">
        {selected ? (
          <View>
            <View style={styles.sheetHead}>
              <SmartImage
                uri={resolveImageUrl(selected.thumbnailUrl)}
                style={styles.sheetThumb}
              />
              <View style={styles.sheetInfo}>
                <Text style={[styles.caption, { color: colors.text }]} numberOfLines={2}>
                  {selected.caption || "Untitled KINGS"}
                </Text>
                <Text style={[styles.linked, { color: colors.textMuted }]} numberOfLines={1}>
                  {selected.listing?.title ? `Linked: ${selected.listing.title}` : "No linked listing"}
                </Text>
                <View style={styles.pillRow}>
                  <StatusPill meta={kingsStatusMeta(selected.moderationStatus)} small />
                  <StatusPill
                    meta={{
                      label: `${selected.counts?.views ?? 0} views`,
                      color: colors.textMuted,
                      bg: colors.chipBg,
                    }}
                    small
                  />
                </View>
              </View>
            </View>

            <View style={styles.sheetActions}>
              <SheetAction
                icon="create-outline"
                label="Edit details"
                colors={colors}
                onPress={() => {
                  const id = selected.id;
                  setSelected(null);
                  navigation.navigate("KingsForm", { videoId: id });
                }}
              />
              <SheetAction
                icon="stats-chart-outline"
                label="View analytics"
                colors={colors}
                onPress={() => {
                  const id = selected.id;
                  setSelected(null);
                  navigation.navigate("KingsAnalytics", { videoId: id });
                }}
              />
              <SheetAction
                icon="share-outline"
                label="Share video link"
                colors={colors}
                onPress={() => shareVideo(selected)}
              />
              <SheetAction
                icon="trash-outline"
                label={deleting ? "Deleting…" : "Delete KINGS"}
                danger
                loading={deleting}
                colors={colors}
                onPress={() => confirmDelete(selected)}
              />
            </View>
          </View>
        ) : null}
      </ModalSheet>
    </View>
  );
}

function SheetAction({
  icon,
  label,
  onPress,
  danger,
  loading,
  colors,
}: {
  icon: string;
  label: string;
  onPress: () => void;
  danger?: boolean;
  loading?: boolean;
  colors: any;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={loading}
      style={({ pressed }) => [
        styles.sheetAction,
        { backgroundColor: colors.surfaceAlt, borderColor: colors.border, opacity: loading ? 0.6 : pressed ? 0.85 : 1 },
      ]}
    >
      <Ionicons name={icon as never} size={19} color={danger ? colors.danger : colors.text} />
      <Text style={{ color: danger ? colors.danger : colors.text, fontSize: 14, fontWeight: "700", flex: 1 }}>
        {label}
      </Text>
      {!loading ? <Ionicons name="chevron-forward" size={16} color={colors.textMuted} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  eyebrow: { fontSize: 10.5, fontWeight: "900", letterSpacing: 1.2 },
  title: { fontSize: 22, fontWeight: "900", marginTop: 2 },
  addBtn: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center" },
  filterRow: { paddingHorizontal: 16, paddingBottom: 12, gap: 8 },
  filterChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  filterText: { fontSize: 13, fontWeight: "700" },
  filterBadge: { minWidth: 20, paddingHorizontal: 5, paddingVertical: 1, borderRadius: 999, alignItems: "center" },
  filterBadgeText: { fontSize: 10.5, fontWeight: "800" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 12, paddingHorizontal: 16 },
  skeletonCard: { width: "47%" },
  stateBlock: { marginTop: 40 },
  footerLoading: { paddingTop: 4 },
  listContent: { paddingHorizontal: 16, paddingBottom: 32 },
  column: { gap: 12, marginBottom: 12 },
  card: {
    flex: 1,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  thumbWrap: { width: "100%", aspectRatio: 3 / 4, backgroundColor: "#000" },
  thumb: { ...StyleSheet.absoluteFill },
  thumbTop: { position: "absolute", top: 8, left: 8 },
  playOverlay: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  durationChip: {
    position: "absolute",
    bottom: 8,
    right: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: "rgba(0,0,0,0.65)",
  },
  durationText: { color: "#fff", fontSize: 10.5, fontWeight: "800" },
  cardBody: { padding: 10, gap: 6 },
  caption: { fontSize: 13, fontWeight: "700", lineHeight: 17 },
  countsRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  count: { fontSize: 11.5, fontWeight: "600", marginRight: 6 },
  sheetHead: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
  sheetInfo: { flex: 1 },
  linked: { fontSize: 12, marginTop: 4 },
  pillRow: { marginTop: 6, flexDirection: "row", gap: 6 },
  sheetActions: { gap: 8, marginTop: 18 },
  sheetThumb: { width: 74, height: 96, borderRadius: 12 },
  sheetAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
  },
});
