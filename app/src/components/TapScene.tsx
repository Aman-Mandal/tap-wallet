import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, {
  Easing,
  cancelAnimation,
  interpolate,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Path } from 'react-native-svg';
import { BankCard } from './BankCard';
import { Icon } from './Icon';
import { colors, screen } from '@/lib/theme';

/** Shrink the whole scene on short phones so title + buttons always fit. */
const FIT = Math.min(1, Math.max(0.68, (screen.h - 360) / 480));
import type { Card } from '@/lib/mock';

const ACircle = Animated.createAnimatedComponent(Circle);
const APath = Animated.createAnimatedComponent(Path);

export type TapPhase = 'waiting' | 'reading' | 'read' | 'error';

const PHONE_W = 220;
const PHONE_H = 440;
const RING = 132;
const R = 62;
const CIRC = 2 * Math.PI * R;

function Pulse({ delay, color }: { delay: number; color: string }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withDelay(delay, withRepeat(withTiming(1, { duration: 2000, easing: Easing.out(Easing.cubic) }), -1, false));
  }, []);
  const st = useAnimatedStyle(() => ({ opacity: interpolate(t.value, [0, 0.15, 1], [0, 0.7, 0]), transform: [{ scale: interpolate(t.value, [0, 1], [0.5, 2.1]) }] }));
  return <Animated.View pointerEvents="none" style={[{ position: 'absolute', width: RING, height: RING, borderRadius: RING / 2, borderWidth: 2, borderColor: color }, st]} />;
}

/**
 * The tap moment (Figma 04 · Hold your card): back of the phone with the NFC antenna glow,
 * pulse rings while waiting, the user's card flying in and snapping flat, a progress ring while reading,
 * and a drawn check mark when done. `phase` is driven by the NFC session (mocked for now).
 */
export function TapScene({ card, phase }: { card: Card; phase: TapPhase }) {
  const cardP = useSharedValue(0); // 0 = hovering off to the side, 1 = flat on the antenna
  const bob = useSharedValue(0);
  const prog = useSharedValue(0);
  const check = useSharedValue(0);
  const enter = useSharedValue(0);
  const err = useSharedValue(0);

  useEffect(() => {
    enter.value = withSpring(1, { damping: 22, stiffness: 120 });
    bob.value = withRepeat(withTiming(1, { duration: 1400, easing: Easing.inOut(Easing.sin) }), -1, true);
  }, []);

  useEffect(() => {
    if (phase === 'waiting') {
      cardP.value = withSpring(0);
      prog.value = withTiming(0, { duration: 200 });
      check.value = 0;
      err.value = withTiming(0);
    } else if (phase === 'reading') {
      cardP.value = withSpring(1, { damping: 22, stiffness: 150 });
      prog.value = withTiming(0.92, { duration: 1500, easing: Easing.out(Easing.quad) });
    } else if (phase === 'read') {
      cardP.value = withSpring(1);
      prog.value = withTiming(1, { duration: 220 });
      check.value = withDelay(180, withTiming(1, { duration: 420, easing: Easing.out(Easing.cubic) }));
    } else if (phase === 'error') {
      cancelAnimation(prog);
      err.value = withTiming(1, { duration: 200 });
      cardP.value = withSequence(withTiming(0.6, { duration: 120 }), withSpring(0, { damping: 9 }));
      prog.value = withTiming(0, { duration: 500 });
    }
  }, [phase]);

  const sceneSt = useAnimatedStyle(() => ({ opacity: enter.value, transform: [{ translateY: (1 - enter.value) * 40 }, { scale: (0.92 + enter.value * 0.08) * FIT }] }));
  const cardSt = useAnimatedStyle(() => {
    const p = cardP.value;
    return {
      transform: [
        { translateX: interpolate(p, [0, 1], [70, 0]) + (1 - enter.value) * 260 },
        { translateY: interpolate(p, [0, 1], [150, -40]) + (1 - p) * bob.value * 10 },
        { rotate: `${interpolate(p, [0, 1], [-14, 0])}deg` },
        { scale: interpolate(p, [0, 1], [0.62, 0.56]) },
      ],
      opacity: interpolate(p, [0, 1], [0.97, 0.9]),
    };
  });
  const glowSt = useAnimatedStyle(() => ({ opacity: 0.55 + bob.value * 0.3 + cardP.value * 0.15, transform: [{ scale: 1 + bob.value * 0.08 }] }));
  const ringProps = useAnimatedProps(() => ({ strokeDashoffset: CIRC * (1 - prog.value) }));
  const checkProps = useAnimatedProps(() => ({ strokeDashoffset: 40 * (1 - check.value) }));
  const checkSt = useAnimatedStyle(() => ({ opacity: check.value > 0 ? 1 : 0, transform: [{ scale: 0.6 + check.value * 0.4 }] }));
  const ringColor = phase === 'error' ? colors.amber : colors.coralSoft;

  return (
    <Animated.View style={[{ width: 360, height: 480, marginVertical: (-480 * (1 - FIT)) / 2, alignItems: 'center', justifyContent: 'center' }, sceneSt]}>
      {/* phone back */}
      <View style={styles.phone}>
        <LinearGradient colors={['#3C3C42', '#18181B', '#0C0C0E']} locations={[0, 0.6, 1]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[StyleSheet.absoluteFill, { borderRadius: 44 }]} />
        <View style={[StyleSheet.absoluteFill, { borderRadius: 44, borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.14)', borderTopColor: 'rgba(255,255,255,0.3)' }]} />
        <View style={styles.camera}>
          <View style={styles.lens} />
          <View style={styles.lens} />
        </View>
      </View>
      {/* antenna */}
      <View style={styles.antennaWrap} pointerEvents="none">
        <Animated.View style={[styles.antennaGlow, glowSt]}>
          <LinearGradient colors={['rgba(255,107,87,0.9)', 'rgba(255,107,87,0)']} style={{ flex: 1, borderRadius: 90 }} start={{ x: 0.5, y: 0.5 }} end={{ x: 1, y: 1 }} />
        </Animated.View>
        {phase !== 'read' && (
          <>
            <Pulse delay={0} color={ringColor} />
            <Pulse delay={660} color={ringColor} />
            <Pulse delay={1320} color={ringColor} />
          </>
        )}
        <Svg width={RING} height={RING} style={{ position: 'absolute', transform: [{ rotate: '-90deg' }] }}>
          <Circle cx={RING / 2} cy={RING / 2} r={R} stroke="rgba(255,255,255,0.12)" strokeWidth={5} fill="none" />
          <ACircle cx={RING / 2} cy={RING / 2} r={R} stroke={ringColor} strokeWidth={5} strokeLinecap="round" fill="none" strokeDasharray={`${CIRC}`} animatedProps={ringProps} />
        </Svg>
        <View style={[styles.core, phase === 'error' && { backgroundColor: '#FFE1B3' }]}>
          {phase === 'read' ? null : <Icon name="contactless" size={28} color="#7A0C12" />}
          <Animated.View style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }, checkSt]}>
            <Svg width={30} height={30} viewBox="0 0 24 24">
              <APath d="M20 6 9 17l-5-5" stroke="#7A0C12" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" fill="none" strokeDasharray="40" animatedProps={checkProps} />
            </Svg>
          </Animated.View>
        </View>
      </View>
      {/* the user's card */}
      <Animated.View style={[{ position: 'absolute' }, cardSt]} pointerEvents="none">
        <BankCard card={card} />
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  phone: {
    width: PHONE_W,
    height: PHONE_H,
    borderRadius: 44,
    shadowColor: '#000',
    shadowOpacity: 0.6,
    shadowRadius: 50,
    shadowOffset: { width: 0, height: 30 },
    elevation: 20,
  },
  camera: { position: 'absolute', left: 20, top: 20, width: 70, height: 96, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.06)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'space-evenly' },
  lens: { width: 26, height: 26, borderRadius: 13, backgroundColor: '#050505', borderWidth: 2, borderColor: 'rgba(255,255,255,0.18)' },
  antennaWrap: { position: 'absolute', top: 480 / 2 - PHONE_H / 2 + 170 - RING / 2, width: RING, height: RING, alignItems: 'center', justifyContent: 'center' },
  antennaGlow: { position: 'absolute', width: 180, height: 180, borderRadius: 90 },
  core: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#FFC2B3',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.coral,
    shadowOpacity: 1,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 0 },
    elevation: 12,
  },
});
