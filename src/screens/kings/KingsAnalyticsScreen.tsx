/**
 * KINGS analytics — GET /kings/partner/analytics (optionally narrowed with
 * ?videoId=). Real backend numbers only; zero-metric videos show honest zeros.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import Ionicons from "react-native-vector-icons/Ionicons";
import { useTheme } from "../../theme/ThemeProvider";
import { KingsApi } from "../../lib/api";
import { StatCard } from "../../components/StatCard";
import { formatMoney } from "../../components/Pill";
import { ScreenHeader } from "../../components/ui/ScreenHeader";
import { Skeleton } from "../../components/ui/Skeleton";
import { SmartImage } from "../../components/ui/SmartImage";
import { StateView } from "../../components/ui/StateView";
import { resolveImageUrl } from "../../lib/config";
import type { KingsAnalytics } from "../../lib/types";
import type { StackScreenProps } from "../../navigation/types";

function percent(value?: number): string {
  const n = Number(value || 0);
  return `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
}

function compact(value?: number): string {
  const n = Number(value || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

export function KingsAnalyticsScreen({ navigation, route }: StackScreenProps<"KingsAnalytics">) {
  const { colors } = useTheme();
  const initialVideoId = route.params?.videoId;

  const [analytics, setAnalytics] = useState<KingsAnalytics | null>(null);
  const [videoId, setVideoId] = useState<string | undefined>(initialVideoId);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);

  const load = useCallback(
    async (asRefresh = false) => {
      asRefresh ? setRefreshing(true) : setLoading(true);
      setFailed(false);
      try {
        const res = await KingsApi.analytics(videoId);
        if (mounted.current) setAnalytics(res);
      } catch {
        if (mounted.current) setFailed(true);
      } finally {
        if (mounted.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [videoId],
  );

  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  useEffect(() => {
    const sub = navigation.addListener("focus", () => load(true));
    return sub;
  }, [navigation, load]);

  const totals = analytics?.totals;
  const rows = analytics?.perVideo ?? [];

  const body = () => {
    if (loading && !analytics) {
      return (
        <View style={styles.loadingBlock}>
          <Skeleton height={76} radius={16} />
          <Skeleton height={76} radius={16} />
          <Skeleton height={76} radius={16} />
          <Skeleton height={220} radius={16} />
        </View>
      );
    }
    if (failed || !analytics || !totals) {
      return (
        <StateView
          visible
          full={false}
          kind="error"
          title="Couldn't load KINGS analytics"
          message="Please check your connection and retry."
          onRetry={() => load()}
          style={styles.stateBlock}
        />
      );
    }
    if (totals.videos === 0) {
      return (
        <StateView
          visible
          full={false}
          title="No KINGS yet"
          message={
            videoId
              ? "This video has no analytics yet."
              : "Create your first KINGS to start seeing views, clicks and conversions here."
          }
          actionLabel={videoId ? undefined : "Create KINGS"}
          onAction={videoId ? undefined : () => navigation.navigate("KingsForm", {})}
          style={styles.stateBlock}
        />
      );
    }

    return (
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={colors.primary} />
        }
      >
        {/* Moderation strip */}
        <View style={[styles.statusStrip, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <StatusBadge icon="videocam-outline" label="KINGS" value={totals.videos} colors={colors} />
          <StatusBadge icon="checkmark-circle-outline" label="Live" value={totals.published} colors={colors} tint="#0E9F6E" />
          <StatusBadge icon="time-outline" label="In review" value={totals.pendingReview} colors={colors} tint="#D97706" />
          <StatusBadge icon="close-circle-outline" label="Rejected" value={totals.rejected} colors={colors} tint="#DC2626" />
        </View>

        {/* KPI cards */}
        <View style={styles.grid}>
          <StatCard icon="eye-outline" label="Views" value={compact(totals.views)} accent="primary" />
          <StatCard icon="person-outline" label="Unique views" value={compact(totals.uniqueViews)} accent="info" />
        </View>
        <View style={styles.grid}>
          <StatCard icon="pointer-outline" label="CTA clicks" value={compact(totals.ctaClicks)} accent="warning" />
          <StatCard icon="calendar-outline" label="Book Now clicks" value={compact(totals.bookNowClicks)} accent="success" />
        </View>
        <View style={styles.grid}>
          <StatCard icon="chatbubbles-outline" label="Enquiries" value={compact(totals.enquiries)} accent="info" />
          <StatCard icon="bag-check-outline" label="Bookings" value={compact(totals.bookings)} accent="success" />
        </View>
        <View style={styles.grid}>
          <StatCard icon="trending-up-outline" label="Conversion rate" value={percent(totals.conversionRate)} accent="primary" />
          <StatCard icon="cash-outline" label="Revenue attributed" value={formatMoney(totals.revenueAttributed)} accent="warning" />
        </View>
        <View style={styles.grid}>
          <StatCard icon="person-add-outline" label="Followers gained" value={compact(analytics.followersGained)} accent="primary" />
          <StatCard icon="play-circle-outline" label="Avg watch time" value={`${Number(totals.avgWatchDuration || 0).toFixed(1)}s`} accent="info" />
        </View>
        <View style={styles.grid}>
          <StatCard icon="checkmark-done-outline" label="Completion rate" value={percent(totals.completionRate)} accent="success" />
          <StatCard icon="open-outline" label="Listing page visits" value={compact(totals.propertyPageVisits)} accent="warning" />
        </View>

        {/* Per-video breakdown */}
        <Text style={[styles.section, { color: colors.text }]}>Per video</Text>
        {rows.length === 0 ? (
          <Text style={[styles.mutedNote, { color: colors.textMuted }]}>
            No video-level rows for this selection.
          </Text>
        ) : (
          <View style={styles.rowList}>
            {rows.map((row) => (
              <View
                key={row.id}
                style={[styles.videoRow, { backgroundColor: colors.surface, borderColor: colors.border }]}
              >
                <SmartImage uri={resolveImageUrl(row.thumbnailUrl)} style={styles.videoThumb} />
                <View style={styles.videoInfo}>
                  <Text style={[styles.videoTitle, { color: colors.text }]} numberOfLines={1}>
                    {row.title || "KINGS"}
                  </Text>
                  <View style={styles.rowStats}>
                    <RowStat icon="eye-outline" value={row.views} colors={colors} />
                    <RowStat icon="heart-outline" value={row.likes} colors={colors} />
                    <RowStat icon="chatbubble-outline" value={row.comments} colors={colors} />
                    <RowStat icon="pointer-outline" value={row.ctaClicks} colors={colors} />
                    <RowStat icon="mail-outline" value={row.enquiries} colors={colors} />
                    <RowStat icon="bag-check-outline" value={row.bookings} colors={colors} />
                  </View>
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    );
  };

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <View style={styles.headerWrap}>
        <ScreenHeader
          title="KINGS Analytics"
          subtitle="Views · clicks · conversions"
          onBack={() => navigation.goBack()}
        />
      </View>

      {/* Video filter — chips built from the real per-video rows */}
      {analytics && rows.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          <Pressable
            onPress={() => setVideoId(undefined)}
            style={[
              styles.filterChip,
              {
                backgroundColor: !videoId ? colors.primary : colors.surface,
                borderColor: !videoId ? colors.primary : colors.border,
              },
            ]}
          >
            <Text style={[styles.chipText, { color: !videoId ? colors.onPrimary : colors.text }]}>
              All videos
            </Text>
          </Pressable>
          {rows.map((row) => {
            const active = videoId === row.id;
            return (
              <Pressable
                key={row.id}
                onPress={() => setVideoId(active ? undefined : row.id)}
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: active ? colors.primary : colors.surface,
                    borderColor: active ? colors.primary : colors.border,
                  },
                ]}
              >
                <Text
                  style={[styles.chipText, styles.chipTextLong, { color: active ? colors.onPrimary : colors.text }]}
                  numberOfLines={1}
                >
                  {row.title || "KINGS"}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}

      {body()}
    </View>
  );
}

function StatusBadge({
  icon,
  label,
  value,
  colors,
  tint,
}: {
  icon: string;
  label: string;
  value: number;
  colors: any;
  tint?: string;
}) {
  const color = tint ?? colors.primary;
  return (
    <View style={styles.badge}>
      <View style={[styles.badgeIcon, { backgroundColor: `${color}16` }]}>
        <Ionicons name={icon as never} size={15} color={color} />
      </View>
      <Text style={[styles.badgeValue, { color: colors.text }]}>{value}</Text>
      <Text style={[styles.badgeLabel, { color: colors.textMuted }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

function RowStat({ icon, value, colors }: { icon: string; value: number; colors: any }) {
  return (
    <View style={styles.rowStat}>
      <Ionicons name={icon as never} size={12} color={colors.textMuted} />
      <Text style={[styles.rowStatText, { color: colors.textMuted }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingBottom: 40 },
  screen: { flex: 1 },
  headerWrap: { paddingHorizontal: 16, paddingTop: 46 },
  loadingBlock: { padding: 16, gap: 10 },
  stateBlock: { marginTop: 40 },
  mutedNote: { fontSize: 13, lineHeight: 20 },
  rowList: { gap: 10 },
  videoInfo: { flex: 1, gap: 6 },
  videoTitle: { fontSize: 13.5, fontWeight: "800" },
  chipText: { fontSize: 12.5, fontWeight: "700" },
  chipTextLong: { maxWidth: 150 },
  badgeValue: { fontSize: 15, fontWeight: "900" },
  badgeLabel: { fontSize: 10.5, fontWeight: "700" },
  rowStatText: { fontSize: 11.5, fontWeight: "700" },
  filterRow: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 12, gap: 8 },
  filterChip: {
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  statusStrip: {
    flexDirection: "row",
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 6,
  },
  badge: { flex: 1, alignItems: "center", gap: 3 },
  badgeIcon: {
    width: 30,
    height: 30,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 2,
  },
  grid: { flexDirection: "row", gap: 10, marginTop: 10 },
  section: { fontSize: 15.5, fontWeight: "800", marginTop: 22, marginBottom: 10 },
  videoRow: {
    flexDirection: "row",
    gap: 12,
    alignItems: "center",
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 10,
  },
  videoThumb: { width: 56, height: 74, borderRadius: 10 },
  rowStats: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  rowStat: { flexDirection: "row", alignItems: "center", gap: 3 },
});
