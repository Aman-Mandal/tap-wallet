import React, { useState } from 'react';
import { View } from 'react-native';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withSpring, withTiming, Extrapolation } from 'react-native-reanimated';
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import { BankCard, CARD_RATIO } from './BankCard';
import { haptic } from '@/lib/haptics';
import type { Card } from '@/lib/mock';

/**
 * Wallet-style stack: front card follows your thumb (with tilt), flick it away and it tucks behind;
 * cards behind fan up and slightly rotate. Haptic tick on every swap.
 */
export function CardStack({ cards, width = 364, onPressCard }: { cards: Card[]; width?: number; onPressCard?: (c: Card) => void }) {
  // Swipe order. Cards load from chain after the first render, so ids not seen yet are appended (not just the
  // initial list, which is often empty and left the stack blank on a fresh launch).
  const [swiped, setOrder] = useState<string[]>([]);
  const order = [...swiped.filter((id) => cards.some((c) => c.id === id)), ...cards.map((c) => c.id).filter((id) => !swiped.includes(id))];
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const h = width * CARD_RATIO;

  const cycle = () => {
    haptic.select();
    setOrder(order.length ? [...order.slice(1), order[0]] : order);
    tx.value = 0;
    ty.value = 0;
  };

  const pan = usePanGesture({
    // Horizontal swipes only: a vertical drag fails here so the home screen's pull-to-refresh can take it.
    activeOffsetX: [-8, 8],
    failOffsetY: [-12, 12],
    onUpdate: (e) => {
      tx.value = e.translationX;
      ty.value = e.translationY * 0.25;
    },
    onDeactivate: (e) => {
      if (Math.abs(e.translationX) > width * 0.28 || Math.abs(e.velocityX) > 900) {
        const dir = e.translationX > 0 ? 1 : -1;
        tx.value = withTiming(dir * width * 1.15, { duration: 180 }, () => scheduleOnRN(cycle));
      } else {
        tx.value = withSpring(0, { damping: 22, stiffness: 200 });
        ty.value = withSpring(0);
      }
    },
  });

  const frontId = order.find((id) => cards.some((c) => c.id === id));
  const openFront = () => {
    const c = cards.find((x) => x.id === frontId);
    if (c && onPressCard) onPressCard(c);
  };
  const tap = useTapGesture({
    onDeactivate: (e) => {
      if (!e.canceled) scheduleOnRN(openFront);
    },
  });
  const gesture = useCompetingGestures(pan, tap);

  const frontSt = useAnimatedStyle(() => ({
    transform: [
      { translateX: tx.value },
      { translateY: ty.value },
      { rotate: `${interpolate(tx.value, [-width, width], [-14, 14])}deg` },
      { scale: interpolate(Math.abs(tx.value), [0, width], [1, 0.94], Extrapolation.CLAMP) },
    ],
  }));
  const behindStyle = (i: number) => {
    'worklet';
    {
      const p = interpolate(Math.abs(tx.value), [0, width * 0.5], [0, 1], Extrapolation.CLAMP);
      const lift = i === 1 ? p : 0;
      return {
        transform: [
          { translateY: -18 * i + lift * 18 },
          { scale: 1 - 0.07 * i + lift * 0.07 },
          { rotate: `${(i % 2 ? -3 : 2.5) * (1 - lift)}deg` },
        ],
        opacity: 1 - 0.2 * i + lift * 0.2,
      };
    }
  };
  const b1 = useAnimatedStyle(() => behindStyle(1));
  const b2 = useAnimatedStyle(() => behindStyle(2));

  const byId = (id: string) => cards.find((c) => c.id === id)!;
  const visible = order.filter((id) => cards.some((c) => c.id === id)).slice(0, 3);

  return (
    <View style={{ width, height: h + 40, alignItems: 'center', justifyContent: 'flex-end' }}>
      {visible
        .map((id, i) => ({ id, i }))
        .reverse()
        .map(({ id, i }) =>
          i === 0 ? (
            <GestureDetector key={id} gesture={gesture}>
              <Animated.View style={[{ position: 'absolute', bottom: 0 }, frontSt]}>
                <BankCard card={byId(id)} width={width} live />
              </Animated.View>
            </GestureDetector>
          ) : (
            <Animated.View key={id} style={[{ position: 'absolute', bottom: 0 }, i === 1 ? b1 : b2]}>
              <BankCard card={byId(id)} width={width} sheen={false} />
            </Animated.View>
          ),
        )}
    </View>
  );
}
