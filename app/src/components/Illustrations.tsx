import React, { useEffect } from 'react';
import { View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming, interpolate } from 'react-native-reanimated';
import { BankCard } from './BankCard';
import { Icon } from './Icon';
import { Glow } from './Screen';
import type { Card } from '@/lib/mock';

// Illustration-only cards (drawn by us, no real data).
const CARDS: Card[] = [
  { id: 'a', kind: 'nfc', bank: 'Your bank', nickname: 'Daily card', last4: '••••', theme: 'crimson', status: 'active', approvals: 0, addedAt: 0 },
  { id: 'b', kind: 'nfc', bank: 'Your bank', nickname: 'Backup', last4: '••••', theme: 'teal', status: 'active', approvals: 0, addedAt: 0 },
];

// Vector-built illustrations (no generated art — see memory/ui-design-direction). All idle-animate.

function useLoop(ms: number) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withRepeat(withTiming(1, { duration: ms, easing: Easing.inOut(Easing.sin) }), -1, true);
  }, []);
  return t;
}

export function IllTap({ size = 220 }: { size?: number }) {
  const t = useLoop(1600);
  const card = useAnimatedStyle(() => ({ transform: [{ translateX: interpolate(t.value, [0, 1], [-6, 10]) }, { translateY: interpolate(t.value, [0, 1], [8, -4]) }, { rotate: `${interpolate(t.value, [0, 1], [18, 10])}deg` }] }));
  const ring = useAnimatedStyle(() => ({ opacity: 0.5 + t.value * 0.5, transform: [{ scale: 0.9 + t.value * 0.2 }] }));
  const k = size / 220;
  return (
    <View style={{ width: size, height: size }}>
      <Glow x={size * 0.6} y={size * 0.4} size={180 * k} color="#FF6B57" opacity={0.9} drift={6} />
      <View style={{ position: 'absolute', left: 100 * k, top: 14 * k, width: 100 * k, height: 190 * k, borderRadius: 24 * k, transform: [{ rotate: '-8deg' }], overflow: 'hidden', borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)' }}>
        <LinearGradient colors={['#3A3A40', '#0E0E10']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ flex: 1 }} />
        <View style={{ position: 'absolute', left: 10 * k, top: 10 * k, width: 32 * k, height: 44 * k, borderRadius: 10 * k, backgroundColor: 'rgba(255,255,255,0.08)' }} />
      </View>
      <Animated.View style={[{ position: 'absolute', left: 128 * k, top: 54 * k, width: 46 * k, height: 46 * k, borderRadius: 23 * k, borderWidth: 3, borderColor: '#FF8A73', shadowColor: '#FF6B57', shadowOpacity: 1, shadowRadius: 14, elevation: 8 }, ring]} />
      <Animated.View style={[{ position: 'absolute', left: 4 * k, top: 84 * k }, card]}>
        <BankCard card={CARDS[0]} width={150 * k} showTag={false} />
      </Animated.View>
    </View>
  );
}

export function IllShield({ size = 220, icon = 'shield' as 'shield' | 'lock' | 'key' }) {
  const t = useLoop(2200);
  const spin = useSharedValue(0);
  useEffect(() => {
    spin.value = withRepeat(withTiming(360, { duration: 14000, easing: Easing.linear }), -1, false);
  }, []);
  const k = size / 220;
  const float = useAnimatedStyle(() => ({ transform: [{ translateY: interpolate(t.value, [0, 1], [6, -6]) }] }));
  const orbit = useAnimatedStyle(() => ({ transform: [{ rotate: `${spin.value}deg` }] }));
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Glow x={size / 2} y={size / 2} size={200 * k} color="#FF6B57" opacity={0.7} drift={4} />
      <Animated.View style={[{ position: 'absolute', width: 170 * k, height: 170 * k, borderRadius: 85 * k, borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)', borderStyle: 'dashed' }, orbit]}>
        <View style={{ position: 'absolute', top: -6, left: 85 * k - 6, width: 12, height: 12, borderRadius: 6, backgroundColor: '#FFD2C4' }} />
        <View style={{ position: 'absolute', bottom: 10 * k, right: 4 * k, width: 8, height: 8, borderRadius: 4, backgroundColor: '#FF8A73' }} />
      </Animated.View>
      <Animated.View style={float}>
        <LinearGradient colors={['#FF8A73', '#C4161C']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ width: 108 * k, height: 108 * k, borderRadius: 34 * k, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)' }}>
          <Icon name={icon} size={56 * k} color="#fff" strokeWidth={1.8} />
        </LinearGradient>
      </Animated.View>
    </View>
  );
}

export function IllBackup({ size = 220 }: { size?: number }) {
  const t = useLoop(1800);
  const k = size / 220;
  const a = useAnimatedStyle(() => ({ transform: [{ rotate: `${interpolate(t.value, [0, 1], [-12, -8])}deg` }, { translateY: interpolate(t.value, [0, 1], [0, -6]) }] }));
  const b = useAnimatedStyle(() => ({ transform: [{ rotate: `${interpolate(t.value, [0, 1], [6, 10])}deg` }, { translateY: interpolate(t.value, [0, 1], [-4, 4]) }] }));
  return (
    <View style={{ width: size, height: size }}>
      <Glow x={size / 2} y={size * 0.5} size={200 * k} color="#FF6B57" opacity={0.6} drift={4} />
      <Animated.View style={[{ position: 'absolute', left: 18 * k, top: 46 * k }, a]}>
        <BankCard card={CARDS[1]} width={150 * k} sheen={false} showTag={false} />
      </Animated.View>
      <Animated.View style={[{ position: 'absolute', left: 52 * k, top: 86 * k }, b]}>
        <BankCard card={CARDS[0]} width={150 * k} showTag={false} />
      </Animated.View>
      <View style={{ position: 'absolute', right: 14 * k, bottom: 26 * k, width: 52 * k, height: 52 * k, borderRadius: 18 * k, backgroundColor: '#F2A93B', alignItems: 'center', justifyContent: 'center', shadowColor: '#F2A93B', shadowOpacity: 0.7, shadowRadius: 14, elevation: 8 }}>
        <Icon name="key" size={28 * k} color="#3A1A00" strokeWidth={2} />
      </View>
    </View>
  );
}
