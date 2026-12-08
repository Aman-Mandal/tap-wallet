import React, { useEffect, useRef, useState } from 'react';
import { Dimensions, View } from 'react-native';
import { router } from 'expo-router';
import Animated, { interpolate, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, Extrapolation, type SharedValue, FadeIn } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Glass } from '@/components/Glass';
import { Press } from '@/components/Press';
import { WordReveal, Rise } from '@/components/Reveal';
import { IllBackup, IllShield, IllTap } from '@/components/Illustrations';
import { colors, compact } from '@/lib/theme';
import { haptic } from '@/lib/haptics';

const { width: SW } = Dimensions.get('window');
const ITEM = compact ? 214 : 240;
const ITEM_H = compact ? 250 : 300;
const ILL = compact ? 160 : 200;
const GAP = 16;
const SNAP = ITEM + GAP;
const SIDE = (SW - ITEM) / 2;

const SLIDES = [
  { title: 'Create your wallet', sub: 'One address. One balance.', ill: () => <IllShield size={ILL} icon="lock" /> },
  { title: 'Tap your bank card', sub: 'Your card approves every payment', ill: () => <IllTap size={ILL + 10} /> },
  { title: 'Add a backup', sub: 'A second card keeps you safe', ill: () => <IllBackup size={ILL + 10} /> },
];

function Slide({ i, x, s }: { i: number; x: SharedValue<number>; s: (typeof SLIDES)[number] }) {
  const st = useAnimatedStyle(() => {
    const d = (x.value - i * SNAP) / SNAP; // -1 … 0 … 1
    return {
      opacity: interpolate(Math.abs(d), [0, 1], [1, 0.55], Extrapolation.CLAMP),
      transform: [{ scale: interpolate(Math.abs(d), [0, 1], [1, 0.88], Extrapolation.CLAMP) }, { rotateZ: `${interpolate(d, [-1, 0, 1], [6, 0, -6], Extrapolation.CLAMP)}deg` }, { translateY: interpolate(Math.abs(d), [0, 1], [0, 18], Extrapolation.CLAMP) }],
    };
  });
  return (
    <Animated.View style={[{ width: ITEM, height: ITEM_H, marginRight: GAP }, st]}>
      <Glass radius={28} fill={0.1} style={{ flex: 1, padding: 20 }}>
        <T v="title17">{s.title}</T>
        <T v="caption" color={colors.w64} style={{ marginTop: 4 }}>
          {s.sub}
        </T>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'flex-end', marginBottom: -10 }}>{s.ill()}</View>
      </Glass>
    </Animated.View>
  );
}

function Dot({ i, x }: { i: number; x: SharedValue<number> }) {
  const st = useAnimatedStyle(() => {
    const d = Math.abs(x.value / SNAP - i);
    return { width: interpolate(d, [0, 1], [22, 6], Extrapolation.CLAMP), opacity: interpolate(d, [0, 1], [1, 0.4], Extrapolation.CLAMP) };
  });
  return <Animated.View style={[{ height: 6, borderRadius: 3, backgroundColor: '#fff' }, st]} />;
}

export default function Welcome() {
  const x = useSharedValue(SNAP);
  const ref = useRef<Animated.ScrollView>(null);
  const [page, setPage] = useState(1);
  const touching = useRef(false);

  const onPage = (p: number) => {
    setPage((old) => {
      if (old !== p) haptic.select();
      return p;
    });
  };
  const onScroll = useAnimatedScrollHandler({
    onScroll: (e) => {
      x.value = e.contentOffset.x;
    },
    onMomentumEnd: (e) => {
      scheduleOnRN(onPage, Math.round(e.contentOffset.x / SNAP));
    },
  });

  useEffect(() => {
    const t = setTimeout(() => ref.current?.scrollTo({ x: SNAP, animated: false }), 0);
    return () => clearTimeout(t);
  }, []);
  // auto-advance like the reference video
  useEffect(() => {
    const id = setInterval(() => {
      if (touching.current) return;
      const next = (page + 1) % SLIDES.length;
      ref.current?.scrollTo({ x: next * SNAP, animated: true });
      onPage(next);
    }, 3800);
    return () => clearInterval(id);
  }, [page]);

  return (
    <Screen gradient="welcome" locations={[0, 0.4, 0.8, 1]} glows={[{ x: 40, y: 80, size: 460, color: '#E5262E', opacity: 0.55 }, { x: SW, y: 720, size: 420, color: '#FF8A73', opacity: 0.45 }]}>
      <Animated.View entering={FadeIn.duration(600)} style={{ paddingHorizontal: 20, paddingTop: 12 }}>
        <T v="title22" style={{ fontSize: 28, lineHeight: 34, fontFamily: 'Onest_600SemiBold' }}>
          tap.
        </T>
      </Animated.View>
      <Rise i={0} base={150}>
        <Animated.ScrollView showsVerticalScrollIndicator={false}
          ref={ref}
          horizontal
          showsHorizontalScrollIndicator={false}
          snapToInterval={SNAP}
          decelerationRate="fast"
          contentContainerStyle={{ paddingHorizontal: SIDE - GAP / 2 + GAP / 2, paddingTop: 22 }}
          onScroll={onScroll}
          scrollEventThrottle={16}
          onTouchStart={() => (touching.current = true)}
          onTouchEnd={() => (touching.current = false)}
        >
          {SLIDES.map((s, i) => (
            <Slide key={s.title} i={i} x={x} s={s} />
          ))}
        </Animated.ScrollView>
        <View style={{ flexDirection: 'row', gap: 6, alignSelf: 'center', marginTop: 16 }}>
          {SLIDES.map((_, i) => (
            <Dot key={i} i={i} x={x} />
          ))}
        </View>
      </Rise>
      <View style={{ flex: 1, justifyContent: 'flex-end', paddingHorizontal: 20, gap: 16 }}>
        <WordReveal text={'Your bank card\nis your signature'} delay={350} accent={['signature']} />
        <Rise i={0} base={900}>
          <T v="body" color={colors.w64} style={{ color: 'rgba(255,255,255,0.72)' }}>
            No seed phrases. No paperwork.{'\n'}Just your phone and your card.
          </T>
        </Rise>
        <Rise i={1} base={1000} style={{ marginTop: 18, gap: 14 }}>
          <Button label="Get started" kind="hero" onPress={() => router.push('/onboarding/key')} />
          <Press onPress={() => router.push({ pathname: '/onboarding/key', params: { next: 'restore' } })} hapticKind="select" style={{ alignSelf: 'center', padding: 6 }}>
            <T v="bodyMedium" color={colors.w80}>
              I already have a wallet
            </T>
          </Press>
        </Rise>
      </View>
    </Screen>
  );
}
