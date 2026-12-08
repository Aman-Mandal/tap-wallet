import React, { useEffect, useState } from 'react';
import { RefreshControl, View, type LayoutChangeEvent } from 'react-native';
import { router } from 'expo-router';
import Animated, { interpolate, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withSpring, withRepeat, withTiming, cancelAnimation, Easing, Extrapolation, useDerivedValue, useAnimatedReaction } from 'react-native-reanimated';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Backdrop } from '@/components/Screen';
import { T } from '@/components/Text';
import { IconButton } from '@/components/Button';
import { Chip, Skeleton } from '@/components/Bits';
import { toast } from '@/components/Toast';
import { humanError } from '@/chain/rpc';
import { MARKET_SOURCE } from '@/chain/market';
import { Icon, type IconName } from '@/components/Icon';
import { Press } from '@/components/Press';
import { RollingNumber } from '@/components/RollingNumber';
import { CardStack } from '@/components/CardStack';
import { TokenLightRow, TxRow } from '@/components/LightRow';
import { useNow } from '@/components/Effects';
import { useWallet } from '@/lib/store';
import { colors, compact, screen } from '@/lib/theme';
import { usd } from '@/lib/format';
import { fade, rise } from '@/lib/motion';
import { haptic } from '@/lib/haptics';

const SW = screen.w;
const SH = screen.h;
const SHEET_SPRING = { damping: 30, stiffness: 260, mass: 0.9, overshootClamping: true } as const;
// Pull to refresh (home background): rubber-banded pull, trigger distance, and where the content rests while loading.
const PULL_MAX = 130;
const PULL_TRIGGER = 64;
const PULL_HOLD = 52;
const PULL_SPRING = { damping: 24, stiffness: 220, mass: 0.9, overshootClamping: true } as const;

function Action({ icon, label, onPress, i }: { icon: IconName; label: string; onPress: () => void; i: number }) {
  return (
    <Animated.View entering={rise(420 + i * 60)}>
      <Press onPress={onPress} scaleTo={0.9} style={{ alignItems: 'center', gap: 8, width: compact ? 58 : 64 }}>
        <View style={{ width: compact ? 50 : 56, height: compact ? 50 : 56, borderRadius: 28, backgroundColor: 'rgba(255,255,255,0.08)', alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={icon} size={22} />
        </View>
        <T v="caption" color={colors.w80}>
          {label}
        </T>
      </Press>
    </Animated.View>
  );
}

export default function Home() {
  const w = useWallet();
  const ins = useSafeAreaInsets();
  const now = useNow();
  const [tab, setTab] = useState<'recent' | 'assets'>('recent');
  const [open, setOpen] = useState(false);

  // Sheet geometry: collapsed just under the action row (but always showing ≥ 230 pt), expanded under the header.
  const expandedTop = ins.top + 64;
  const [collapsedTop, setCollapsedTop] = useState(SH - 260);
  const top = useSharedValue(SH);
  const start = useSharedValue(0);
  const listY = useSharedValue(0);
  const collapsedSV = useSharedValue(SH - 260);

  const onActionsLayout = (e: LayoutChangeEvent) => {
    const { y, height } = e.nativeEvent.layout;
    // tab bar top ≈ SH - bottomInset - 76; keep the handle + tabs (≈ 70 pt) visible above it
    const lowest = SH - Math.max(ins.bottom, 12) - 76 - 70;
    const c = Math.min(y + height + 18, lowest);
    setCollapsedTop(c);
  };
  useEffect(() => {
    collapsedSV.set(collapsedTop);
    top.set(withSpring(collapsedTop, { ...SHEET_SPRING, damping: 26, stiffness: 120 }));
  }, [collapsedTop]);

  const progress = useDerivedValue(() => interpolate(top.value, [expandedTop, collapsedSV.value], [1, 0], Extrapolation.CLAMP));
  const snapHaptic = () => haptic.select();
  useAnimatedReaction(
    () => progress.value > 0.5,
    (isOpen, prev) => {
      if (prev !== null && isOpen !== prev) {
        scheduleOnRN(setOpen, isOpen);
        scheduleOnRN(snapHaptic);
      }
    },
  );

  const snapTo = (toOpen: boolean) => {
    'worklet';
    top.set(withSpring(toOpen ? expandedTop : collapsedSV.value, SHEET_SPRING));
  };
  const onActivate = () => {
    'worklet';
    start.set(top.value);
  };
  const onUpdate = (e: { translationY: number }) => {
    'worklet';
    const t = start.value + e.translationY;
    const lo = expandedTop;
    const hi = collapsedSV.value;
    // rubber band past the ends
    top.set(t < lo ? lo - (lo - t) * 0.25 : t > hi ? hi + (t - hi) * 0.25 : t);
  };
  const onDeactivate = (e: { velocityY: number }) => {
    'worklet';
    const mid = (expandedTop + collapsedSV.value) / 2;
    snapTo(e.velocityY < -500 ? true : e.velocityY > 500 ? false : top.value < mid);
  };
  const handlePan = usePanGesture({ minDistance: 4, onActivate, onUpdate, onDeactivate });
  // When collapsed the whole list surface drags the sheet; when open the list scrolls instead.
  const bodyPan = usePanGesture({ minDistance: 4, enabled: !open, onActivate, onUpdate, onDeactivate });

  const onListScroll = useAnimatedScrollHandler({
    onScroll: (e) => {
      listY.set(e.contentOffset.y);
    },
    onEndDrag: (e) => {
      // pulled down past the top while open → collapse
      if (e.contentOffset.y < -50) snapTo(false);
    },
  });

  // ---------- pull to refresh (background content; the sheet has its own when open) ----------
  const pull = useSharedValue(0);
  const pullBusy = useSharedValue(0);
  const spin = useSharedValue(0);
  const pullTick = () => haptic.select();
  const runPullRefresh = async () => {
    haptic.tick();
    spin.set(0);
    spin.set(withRepeat(withTiming(360, { duration: 700, easing: Easing.linear }), -1, false));
    try {
      await w.refresh();
    } finally {
      cancelAnimation(spin);
      pull.set(withSpring(0, PULL_SPRING));
      pullBusy.set(0);
    }
  };
  const pullPan = usePanGesture({
    enabled: !open,
    activeOffsetY: 10,
    failOffsetY: -10,
    failOffsetX: [-14, 14],
    onUpdate: (e) => {
      'worklet';
      if (pullBusy.value) return;
      const d = Math.max(0, e.translationY);
      pull.set(PULL_MAX * (1 - Math.exp(-d / 190)));
    },
    onDeactivate: () => {
      'worklet';
      if (pullBusy.value) return;
      if (pull.value >= PULL_TRIGGER) {
        pullBusy.set(1);
        pull.set(withSpring(PULL_HOLD, PULL_SPRING));
        scheduleOnRN(runPullRefresh);
      } else {
        pull.set(withSpring(0, PULL_SPRING));
      }
    },
  });
  useAnimatedReaction(
    () => pull.value >= PULL_TRIGGER,
    (armed, prev) => {
      if (prev !== null && armed && !prev && !pullBusy.value) scheduleOnRN(pullTick);
    },
  );
  const pullContentSt = useAnimatedStyle(() => ({ transform: [{ translateY: pull.value }] }));
  const pullIndicatorSt = useAnimatedStyle(() => {
    const p = interpolate(pull.value, [0, PULL_TRIGGER], [0, 1], Extrapolation.CLAMP);
    return {
      opacity: interpolate(pull.value, [8, 36], [0, 1], Extrapolation.CLAMP),
      transform: [{ translateY: interpolate(pull.value, [0, PULL_MAX], [-18, 22], Extrapolation.CLAMP) }, { scale: 0.6 + 0.4 * p }],
    };
  });
  const pullIconSt = useAnimatedStyle(() => ({
    transform: [{ rotate: `${pullBusy.value ? spin.value : interpolate(pull.value, [0, PULL_TRIGGER], [0, 300], Extrapolation.CLAMP)}deg` }],
  }));
  const pullRingSt = useAnimatedStyle(() => ({
    backgroundColor: pull.value >= PULL_TRIGGER || pullBusy.value ? 'rgba(255,255,255,0.24)' : 'rgba(255,255,255,0.12)',
  }));

  const sheetSt = useAnimatedStyle(() => ({ transform: [{ translateY: top.value + pull.value }] }));
  const bgSt = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 1], [1, 0.25]),
    transform: [{ scale: interpolate(progress.value, [0, 1], [1, 0.93]) }, { translateY: interpolate(progress.value, [0, 1], [0, -24]) }],
  }));
  const scrimSt = useAnimatedStyle(() => ({ opacity: interpolate(progress.value, [0, 1], [0, 0.5]) }));
  const handleSt = useAnimatedStyle(() => ({ width: interpolate(progress.value, [0, 1], [36, 52]) }));

  const pinned = w.txs.filter((t) => t.status === 'scheduled');
  const rest = w.txs.filter((t) => t.status !== 'scheduled');
  const unread = w.alerts.some((a) => !a.read);
  const hour = new Date().getHours();
  const greeting = hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const [funding, setFunding] = useState(false);
  const getTestSol = async () => {
    setFunding(true);
    try {
      await w.airdropToWallet();
      toast.success('1 test SOL is on its way');
    } catch (e) {
      toast.error(humanError(e));
    } finally {
      setFunding(false);
    }
  };
  const ch = w.change24h;
  const cardW = compact ? Math.round(SW * 0.72) : SW - 56;
  const protectedBy = `this phone + ${w.activeCards.length} card${w.activeCards.length === 1 ? '' : 's'}`;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bgBase }}>
      <Backdrop gradient="home" locations={[0, 0.25, 0.5, 0.7, 1]} glows={[{ x: 60, y: 60, size: 480, color: '#E5262E', opacity: 0.6 }, { x: SW - 40, y: 420, size: 360, color: '#C4161C', opacity: 0.35 }]} />

      {/* header (stays put above the sheet) */}
      <Animated.View entering={fade(0, 500)} style={{ position: 'absolute', top: ins.top + 8, left: 0, right: 0, zIndex: 3, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, gap: 10 }}>
        <Press onPress={() => router.push('/advanced')} style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="user" size={18} />
        </Press>
        <T v="bodyMedium" style={{ flex: 1 }}>
          {open ? `${usd(w.total)}` : greeting}
        </T>
        <IconButton icon="bell" dot={unread} onPress={() => router.push('/alerts')} />
      </Animated.View>

      {/* pull-to-refresh indicator (sits under the header, revealed as the content moves down) */}
      <Animated.View pointerEvents="none" style={[{ position: 'absolute', top: ins.top + 52, left: 0, right: 0, alignItems: 'center', zIndex: 1 }, pullIndicatorSt]}>
        <Animated.View style={[{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' }, pullRingSt]}>
          <Animated.View style={pullIconSt}>
            <Icon name="refresh" size={18} />
          </Animated.View>
        </Animated.View>
      </Animated.View>

      {/* background content */}
      <GestureDetector gesture={pullPan}>
      <Animated.View style={[{ flex: 1 }, bgSt]}>
      {/* paddingTop lives here: onActionsLayout measures y relative to this view and must include it */}
      <Animated.View style={[{ paddingTop: ins.top + 56 }, pullContentSt]}>
        {(w.netError || w.lowFees) && !w.frozen && (
          <Animated.View entering={rise()} style={{ marginHorizontal: 20, marginTop: 10 }}>
            <Press onPress={() => (w.lowFees ? router.push('/advanced') : w.refresh())}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 16, backgroundColor: 'rgba(242,169,59,0.18)' }}>
                <Icon name="info" size={18} color={colors.amber} />
                <T v="caption" style={{ flex: 1 }}>
                  {w.lowFees ? 'This phone is low on test SOL for network fees. Tap to top up.' : `${w.netError} Tap to retry.`}
                </T>
                <Icon name={w.lowFees ? 'chevron' : 'refresh'} size={16} color={colors.w55} />
              </View>
            </Press>
          </Animated.View>
        )}
        {w.movingAway && (
          <Animated.View entering={rise()} style={{ marginHorizontal: 20, marginTop: 10 }}>
            <Press onPress={() => router.push({ pathname: '/confirm-tap', params: { purpose: 'cancel-move', id: w.movingAway!.action } })}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 16, backgroundColor: 'rgba(229,38,46,0.28)' }}>
                <Icon name="alert" size={18} color="#FFB3A8" />
                <T v="caption" style={{ flex: 1 }}>
                  Your wallet is being moved to another phone. Not you? Tap to stop it with any of your cards.
                </T>
                <Icon name="chevron" size={16} color={colors.w55} />
              </View>
            </Press>
          </Animated.View>
        )}
        {w.frozen && (
          <Animated.View entering={rise()} style={{ marginHorizontal: 20, marginTop: 10 }}>
            <Press onPress={() => router.push('/(tabs)/security')}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 16, backgroundColor: 'rgba(61,123,217,0.25)' }}>
                <Icon name="snow" size={18} color="#9BD8FF" />
                <T v="caption" style={{ flex: 1 }}>
                  Wallet frozen. Sends and pending changes are blocked.
                </T>
                <Icon name="chevron" size={16} color={colors.w55} />
              </View>
            </Press>
          </Animated.View>
        )}
        <View style={{ alignItems: 'center', marginTop: compact ? 8 : 16, gap: 6 }}>
          <T v="label" color={colors.w55}>
            Total balance
          </T>
          {w.loaded.balances ? (
            <Press onPress={() => w.refresh()} hapticKind="select" scaleTo={0.98}>
              <RollingNumber value={usd(w.total)} v="balance" />
            </Press>
          ) : (
            <Skeleton w={210} h={54} r={16} style={{ marginVertical: 4 }} />
          )}
          {w.loaded.balances ? (
            <Animated.View entering={fade(200)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <T v="caption" color={colors.w64}>
                {w.tokens.map((t) => t.symbol).join(' · ')} · devnet{w.tokens.some((t) => t.priceSource === MARKET_SOURCE) ? ` · prices by ${MARKET_SOURCE}` : ''}
              </T>
              {Math.abs(ch) >= 0.005 && (
                <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 99, backgroundColor: 'rgba(255,255,255,0.12)' }}>
                  <T v="caption">
                    {ch >= 0 ? '+' : '−'}
                    {usd(Math.abs(ch))} today
                  </T>
                </View>
              )}
            </Animated.View>
          ) : (
            <Skeleton w={140} h={18} r={9} />
          )}
        </View>
        <Animated.View entering={rise(200)} style={{ alignItems: 'center', marginTop: compact ? 4 : 10 }}>
          <CardStack cards={w.cards.filter((c) => c.status !== 'pending')} width={cardW} onPressCard={(c) => router.push({ pathname: '/card/[id]', params: { id: c.id } })} />
        </Animated.View>
        <Animated.View entering={fade(450)} style={{ alignItems: 'center', marginTop: compact ? 10 : 14 }}>
          <Chip label={`Protected by ${protectedBy}`} icon="shield" onPress={() => router.push('/(tabs)/security')} />
        </Animated.View>
        <View onLayout={onActionsLayout} style={{ flexDirection: 'row', justifyContent: 'center', gap: compact ? 4 : 8, marginTop: compact ? 12 : 18 }}>
          <Action i={0} icon="send" label="Send" onPress={() => router.push('/send')} />
          <Action i={1} icon="receive" label="Receive" onPress={() => router.push('/receive')} />
          <Action i={2} icon="swap" label="Swap" onPress={() => router.push('/swap')} />
          <Action i={3} icon="scan" label="Scan" onPress={() => router.push('/scan')} />
          <Action i={4} icon="more" label="More" onPress={() => router.push('/advanced')} />
        </View>
      </Animated.View>
      </Animated.View>
      </GestureDetector>

      <Animated.View pointerEvents="none" style={[{ position: 'absolute', inset: 0, backgroundColor: '#000' } as object, scrimSt]} />

      {/* draggable sheet */}
      <Animated.View style={[{ position: 'absolute', left: 0, right: 0, top: 0, height: SH - expandedTop, backgroundColor: colors.sheet, borderTopLeftRadius: 28, borderTopRightRadius: 28, zIndex: 2, shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 30, shadowOffset: { width: 0, height: -8 }, elevation: 20 }, sheetSt]}>
        <GestureDetector gesture={handlePan}>
          <View style={{ paddingTop: 10, paddingHorizontal: 20, paddingBottom: 10 }}>
            <Animated.View style={[{ alignSelf: 'center', height: 5, borderRadius: 3, backgroundColor: 'rgba(0,0,0,0.14)', marginBottom: 14 }, handleSt]} />
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <View style={{ flexDirection: 'row', gap: 4, backgroundColor: 'rgba(0,0,0,0.05)', padding: 4, borderRadius: 99 }}>
                {(['recent', 'assets'] as const).map((k) => (
                  <Press key={k} hapticKind="select" onPress={() => setTab(k)}>
                    <View style={{ paddingHorizontal: 14, paddingVertical: 6, borderRadius: 99, backgroundColor: tab === k ? '#fff' : 'transparent' }}>
                      <T v="bodyMedium" color={tab === k ? colors.ink : colors.inkMuted}>
                        {k === 'recent' ? 'Recent' : 'Assets'}
                      </T>
                    </View>
                  </Press>
                ))}
              </View>
              <Press onPress={() => (open ? snapTo(false) : router.push('/(tabs)/activity'))} hapticKind="select">
                <T v="caption" color={colors.inkMuted}>
                  {open ? 'Close' : 'See all'}
                </T>
              </Press>
            </View>
          </View>
        </GestureDetector>
        <GestureDetector gesture={bodyPan}>
          <Animated.ScrollView
            showsVerticalScrollIndicator={false}
            scrollEnabled={open}
            onScroll={onListScroll}
            scrollEventThrottle={16}
            refreshControl={open ? <RefreshControl refreshing={w.refreshing} onRefresh={() => w.refresh()} tintColor={colors.inkMuted} /> : undefined}
            contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: 160, gap: 8 }}
          >
            {tab === 'recent' && !w.loaded.history
              ? [0, 1, 2].map((i) => <Skeleton key={i} w="100%" h={68} r={18} light />)
              : tab === 'recent' && !w.txs.length
                ? (
                    <Animated.View entering={rise()} style={{ alignItems: 'center', gap: 10, paddingVertical: 18 }}>
                      <T v="bodyMedium" color={colors.ink}>
                        No activity yet
                      </T>
                      <T v="caption" color={colors.inkMuted} center>
                        Receive money to your wallet address, or get free test SOL on devnet.
                      </T>
                      <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                        <Chip label="Receive" icon="receive" tone="light" onPress={() => router.push('/receive')} />
                        <Chip label={funding ? 'Requesting…' : 'Get 1 test SOL'} icon="sparkle" tone="light" onPress={funding ? undefined : getTestSol} />
                      </View>
                    </Animated.View>
                  )
              : tab === 'recent'
              ? [...pinned, ...rest].map((tx, i) => (
                  <Animated.View key={tx.id} entering={rise(i * 50)}>
                    <TxRow tx={tx} c={w.contact(tx.contactId)} now={now} onPress={() => router.push({ pathname: '/tx/[id]', params: { id: tx.id } })} />
                  </Animated.View>
                ))
              : [
                  ...w.tokens.map((t, i) => (
                    <Animated.View key={t.symbol} entering={rise(i * 50)}>
                      <TokenLightRow t={t} onPress={() => router.push({ pathname: '/token/[symbol]', params: { symbol: t.id } })} />
                    </Animated.View>
                  )),
                  w.tokens.some((t) => t.priceSource) ? (
                    <T key="src" v="caption" color={colors.inkMuted} center style={{ marginTop: 6 }}>
                      Prices by {[...new Set(w.tokens.map((t) => t.priceSource).filter(Boolean))].join(' and ')}{w.tokens.some((t) => t.priceSource === MARKET_SOURCE) ? ' API' : ''}
                    </T>
                  ) : null,
                ]}
          </Animated.ScrollView>
        </GestureDetector>
      </Animated.View>
    </View>
  );
}
