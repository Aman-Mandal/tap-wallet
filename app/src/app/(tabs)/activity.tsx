import React, { useMemo, useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import Animated, { FadeInDown, LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Backdrop } from '@/components/Screen';
import { T } from '@/components/Text';
import { Chip, Skeleton } from '@/components/Bits';
import { TxRow } from '@/components/LightRow';
import { useNow } from '@/components/Effects';
import { useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { usd } from '@/lib/format';
import { rise } from '@/lib/motion';

const FILTERS = ['All', 'Sent', 'Received'] as const;

function dayLabel(ts: number) {
  const d = new Date(ts);
  const t = new Date();
  const y = new Date(Date.now() - 86400_000);
  if (d.toDateString() === t.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
}

export default function Activity() {
  const w = useWallet();
  const ins = useSafeAreaInsets();
  const now = useNow();
  const [f, setF] = useState<(typeof FILTERS)[number]>('All');
  const list = w.txs.filter((t) => (f === 'All' ? true : f === 'Sent' ? t.kind === 'send' && !t.swap && t.status === 'done' : f === 'Received' ? t.kind === 'receive' && !t.swap : t.status === 'scheduled'));
  const groups = useMemo(() => {
    const m = new Map<string, typeof list>();
    for (const t of list) {
      const k = dayLabel(t.ts);
      m.set(k, [...(m.get(k) ?? []), t]);
    }
    return [...m.entries()];
  }, [list]);
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
  const sentMonth = w.txs.filter((t) => t.kind === 'send' && !t.swap && t.status === 'done' && t.ts >= monthStart).reduce((a, t) => a + t.amount * w.priceOf(t.tokenId), 0);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bgBase }}>
      <Backdrop gradient="dark" glows={[{ x: 0, y: 60, size: 420, color: '#C4161C', opacity: 0.4 }]} />
      <ScrollView showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={w.refreshing} onRefresh={() => w.refresh()} tintColor="#fff" />} contentContainerStyle={{ paddingTop: ins.top + 16, paddingBottom: 150 }}>
        <Animated.View entering={rise()} style={{ paddingHorizontal: 20 }}>
          <T v="h1">
            Activity
          </T>
          <T v="caption" color={colors.w55}>
            {w.loaded.history ? `≈ ${usd(sentMonth)} sent this month · at today’s prices` : 'Loading…'}
          </T>
        </Animated.View>
        <ScrollView showsVerticalScrollIndicator={false} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 20, marginTop: 18 }}>
          {FILTERS.map((x) => (
            <Chip key={x} label={x} active={f === x} onPress={() => setF(x)} />
          ))}
        </ScrollView>
        <View style={{ paddingHorizontal: 20, marginTop: 20, gap: 20 }}>
          {groups.map(([day, txs], gi) => (
            <Animated.View key={day + f} entering={rise(gi * 80)} layout={LinearTransition.duration(320)} style={{ gap: 8 }}>
              <T v="label" color={colors.w55}>
                {day}
              </T>
              {txs.map((t) => (
                <TxRow key={t.id} tx={t} c={w.contact(t.contactId)} now={now} dark onPress={() => router.push({ pathname: '/tx/[id]', params: { id: t.id } })} />
              ))}
            </Animated.View>
          ))}
          {!w.loaded.history && [0, 1, 2, 3].map((i) => <Skeleton key={i} w="100%" h={68} r={18} />)}
          {w.loaded.history && !groups.length && (
            <T v="body" color={colors.w55} center style={{ marginTop: 40 }}>
              {f === 'All' ? 'No payments yet. Receive money from the Home screen.' : 'Nothing here yet.'}
            </T>
          )}
        </View>
      </ScrollView>
    </View>
  );
}
