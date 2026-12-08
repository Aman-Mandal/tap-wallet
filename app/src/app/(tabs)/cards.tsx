import React from 'react';
import { Dimensions, RefreshControl, View } from 'react-native';
import { router } from 'expo-router';
import Animated, { FadeInDown, interpolate, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, Extrapolation, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Backdrop } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Skeleton } from '@/components/Bits';
import { BankCard, CARD_RATIO } from '@/components/BankCard';
import { Press } from '@/components/Press';
import { Icon } from '@/components/Icon';
import { useNow } from '@/components/Effects';
import { useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { countdown } from '@/lib/format';
import type { Card } from '@/lib/mock';
import { rise } from '@/lib/motion';

const { width: SW } = Dimensions.get('window');
const CW = SW - 40;
const CH = CW * CARD_RATIO;
const PEEK = 74;

/** One card in the wallet stack; pulling down fans the stack open (Apple-Wallet-like rubber band). */
function StackCard({ card, i, y, now }: { card: Card; i: number; y: SharedValue<number>; now: number }) {
  const st = useAnimatedStyle(() => {
    const pull = interpolate(y.value, [-200, 0], [1, 0], Extrapolation.CLAMP);
    return { transform: [{ translateY: i * pull * 40 }, { scale: interpolate(y.value, [0, 300], [1, 0.96 - i * 0.01], Extrapolation.CLAMP) }] };
  });
  const pending = card.status !== 'active';
  return (
    <Animated.View entering={rise(120 + i * 90)} style={[{ height: PEEK, zIndex: i }, st]}>
      <Press onPress={() => router.push({ pathname: '/card/[id]', params: { id: card.id } })} scaleTo={0.98}>
        <View>
          <BankCard card={card} width={CW} sheen={i === 0} dimmed={pending} />
          {pending && card.readyAt && (
            <View style={{ position: 'absolute', right: 16, top: 52, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 99, backgroundColor: 'rgba(0,0,0,0.45)' }}>
              <Icon name="clock" size={13} color={colors.amber} />
              <T v="caption" color="#FFD49A">
                {card.status === 'pending' ? 'Active in' : 'Removed in'} {countdown(card.readyAt - now).short}
              </T>
            </View>
          )}
        </View>
      </Press>
    </Animated.View>
  );
}

export default function Cards() {
  const w = useWallet();
  const ins = useSafeAreaInsets();
  const now = useNow();
  const y = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    y.value = e.contentOffset.y;
  });
  const active = w.cards.filter((c) => c.status === 'active').length;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bgBase }}>
      <Backdrop gradient="dark" glows={[{ x: SW, y: 80, size: 420, color: '#C4161C', opacity: 0.45 }]} />
      <Animated.ScrollView showsVerticalScrollIndicator={false} onScroll={onScroll} scrollEventThrottle={16} refreshControl={<RefreshControl refreshing={w.refreshing} onRefresh={() => w.refresh()} tintColor="#fff" />} contentContainerStyle={{ paddingTop: ins.top + 16, paddingHorizontal: 20, paddingBottom: 160 }}>
        <Animated.View entering={rise()} style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}>
          <View>
            <T v="h1">
              Cards
            </T>
            <T v="caption" color={colors.w55}>
              {active} of 4 · each can approve payments
            </T>
          </View>
          <Press onPress={() => router.push('/card/add')} scaleTo={0.9}>
            <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.1)', alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="plus" size={22} />
            </View>
          </Press>
        </Animated.View>
        <View style={{ marginTop: 24, paddingBottom: w.cards.length ? CH - PEEK : 0 }}>
          {!w.loaded.chain ? (
            <Skeleton w="100%" h={CH} r={20} />
          ) : !w.cards.length ? (
            <View style={{ padding: 20, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.05)', gap: 6 }}>
              <T v="bodyMedium">No cards</T>
              <T v="caption" color={colors.w64}>
                Payments need a card tap. Add a card to send again.
              </T>
            </View>
          ) : (
            w.cards.map((c, i) => <StackCard key={c.id} card={c} i={i} y={y} now={now} />)
          )}
        </View>
        <Animated.View entering={rise(400)} style={{ marginTop: 28, gap: 14 }}>
          <View style={{ padding: 16, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.05)', gap: 6 }}>
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              <Icon name="info" size={16} color={colors.coralSoft} />
              <T v="bodyMedium">How cards work</T>
            </View>
            <T v="caption" color={colors.w64}>
              Any of your cards can approve a payment with one tap. New cards become active after {w.waits.card}, so a stolen phone can’t quietly add its own. Only a card’s public key is used — card numbers are never read.
            </T>
          </View>
          <Button label={w.cards.length >= 4 ? 'You have 4 cards (the most)' : 'Add a card'} kind="ghost" icon="plus" onPress={() => router.push('/card/add')} disabled={w.cards.length >= 4 || !w.loaded.chain} />
        </Animated.View>
      </Animated.ScrollView>
    </View>
  );
}
