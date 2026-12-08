import React, { useEffect, useState } from 'react';
import { Dimensions, StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  interpolate,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
  Extrapolation,
} from 'react-native-reanimated';
import Svg, { Circle, Defs, LinearGradient as SvgGrad, Path, Stop } from 'react-native-svg';
import { scheduleOnRN } from 'react-native-worklets';
import { Icon } from './Icon';
import { T } from './Text';
import { haptic } from '@/lib/haptics';
import { colors } from '@/lib/theme';

const APath = Animated.createAnimatedComponent(Path);
const ACircle = Animated.createAnimatedComponent(Circle);
const { width: SW, height: SH } = Dimensions.get('window');

/**
 * Liquid curtain (motion spec: blur-out → curtain with a curved edge → success hero).
 * Drops from the top; the bottom edge bulges while moving and settles into the hero curve.
 */
export function Curtain({ colorsTop = '#FF8A73', colorsBottom = '#C4161C', to = 0.56, delay = 0, duration = 900, onDone }: { colorsTop?: string; colorsBottom?: string; to?: number; delay?: number; duration?: number; onDone?: () => void }) {
  const p = useSharedValue(0);
  useEffect(() => {
    p.value = withDelay(
      delay,
      withTiming(1, { duration, easing: Easing.bezier(0.7, 0, 0.2, 1) }, (f) => {
        if (f && onDone) scheduleOnRN(onDone);
      }),
    );
  }, []);
  const props = useAnimatedProps(() => {
    // overshoot to full screen, then retract to the hero height
    const full = SH + 120;
    const target = SH * to;
    const h = p.value < 0.6 ? interpolate(p.value, [0, 0.6], [0, full]) : interpolate(p.value, [0.6, 1], [full, target]);
    const bulge = p.value < 0.6 ? interpolate(p.value, [0, 0.6], [140, 40]) : interpolate(p.value, [0.6, 0.85, 1], [-60, 70, 34], Extrapolation.CLAMP);
    return { d: `M0 0 H${SW} V${h} Q${SW / 2} ${h + bulge} 0 ${h} Z` };
  });
  return (
    <Svg width={SW} height={SH + 260} style={StyleSheet.absoluteFill} pointerEvents="none">
      <Defs>
        <SvgGrad id="cur" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={colorsTop} />
          <Stop offset="1" stopColor={colorsBottom} />
        </SvgGrad>
      </Defs>
      <APath animatedProps={props} fill="url(#cur)" />
    </Svg>
  );
}

const CONFETTI = ['#FFFFFF', '#FFD2C4', '#FF8A73', '#FFC58A', '#E5262E'];

function Particle({ i, n, originY }: { i: number; n: number; originY: number }) {
  const t = useSharedValue(0);
  const [cfg] = useState(() => {
    const a = (i / n) * Math.PI * 2 + Math.random() * 0.4;
    const dist = 120 + Math.random() * 180;
    return { dx: Math.cos(a) * dist, dy: Math.sin(a) * dist - 60, rot: Math.random() * 720 - 360, size: 5 + Math.random() * 7, color: CONFETTI[i % CONFETTI.length], round: i % 3 === 0, delay: Math.random() * 120, dur: 1300 + Math.random() * 500 };
  });
  useEffect(() => {
    t.value = withDelay(cfg.delay, withTiming(1, { duration: cfg.dur, easing: Easing.out(Easing.cubic) }));
  }, []);
  const st = useAnimatedStyle(() => ({
    opacity: interpolate(t.value, [0, 0.1, 0.75, 1], [0, 1, 1, 0]),
    transform: [{ translateX: cfg.dx * t.value }, { translateY: cfg.dy * t.value + 160 * t.value * t.value }, { rotate: `${cfg.rot * t.value}deg` }, { scale: 1 - t.value * 0.3 }],
  }));
  return (
    <Animated.View
      style={[
        { position: 'absolute', left: SW / 2, top: originY, width: cfg.size, height: cfg.round ? cfg.size : cfg.size * 1.8, borderRadius: cfg.round ? cfg.size : 2, backgroundColor: cfg.color },
        st,
      ]}
    />
  );
}

/** Confetti burst from a point (success moment). */
export function Burst({ originY = SH * 0.3, count = 34 }: { originY?: number; count?: number }) {
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {Array.from({ length: count }, (_, i) => (
        <Particle key={i} i={i} n={count} originY={originY} />
      ))}
    </View>
  );
}

/** Twinkling four-point sparkle. */
export function Sparkle({ x, y, size = 18, delay = 0 }: { x: number; y: number; size?: number; delay?: number }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withDelay(delay, withRepeat(withSequence(withTiming(1, { duration: 700 }), withTiming(0.2, { duration: 900 })), -1, true));
  }, []);
  const st = useAnimatedStyle(() => ({ opacity: t.value, transform: [{ scale: 0.6 + t.value * 0.5 }, { rotate: `${t.value * 45}deg` }] }));
  return (
    <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: x, top: y }, st]}>
      <Icon name="sparkle" size={size} color="#fff" />
    </Animated.View>
  );
}

/**
 * Press-and-hold control (Freeze): a ring fills while held (1.4 s), haptic ticks at each quarter,
 * heavy thump on completion. Releasing early drains the ring.
 */
export function HoldButton({ label, sub, icon = 'snow', onComplete, tone = 'ice', size = 168 }: { label: string; sub?: string; icon?: 'snow' | 'lock' | 'refresh'; onComplete: () => void; tone?: 'ice' | 'coral'; size?: number }) {
  const p = useSharedValue(0);
  const pressed = useSharedValue(0);
  const r = size / 2 - 8;
  const C = 2 * Math.PI * r;
  const col = tone === 'ice' ? '#9BD8FF' : colors.coralSoft;
  const tick = () => haptic.select();
  const fire = () => {
    haptic.heavy();
    onComplete();
  };
  useAnimatedReaction(
    () => Math.floor(p.value * 4),
    (q, prev) => {
      if (prev !== null && q > prev && q < 4 && pressed.value) scheduleOnRN(tick);
    },
  );
  const ringProps = useAnimatedProps(() => ({ strokeDashoffset: C * (1 - p.value) }));
  const st = useAnimatedStyle(() => ({ transform: [{ scale: 1 - pressed.value * 0.05 }] }));
  const glow = useAnimatedStyle(() => ({ opacity: 0.25 + p.value * 0.6, transform: [{ scale: 1 + p.value * 0.25 }] }));
  return (
    <View style={{ alignItems: 'center', gap: 14 }}>
      <View
        onTouchStart={() => {
          pressed.value = withTiming(1, { duration: 120 });
          haptic.tap();
          p.value = withTiming(1, { duration: 1400, easing: Easing.linear }, (f) => {
            if (f) scheduleOnRN(fire);
          });
        }}
        onTouchEnd={() => {
          pressed.value = withTiming(0, { duration: 160 });
          if (p.value < 1) p.value = withTiming(0, { duration: 400 });
        }}
        onTouchCancel={() => {
          pressed.value = withTiming(0);
          p.value = withTiming(0, { duration: 400 });
        }}
        style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}
      >
        <Animated.View style={[{ position: 'absolute', width: size, height: size, borderRadius: size / 2, backgroundColor: col }, glow]} />
        <Animated.View style={[{ width: size - 28, height: size - 28, borderRadius: size, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.08)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)' }, st]}>
          <Icon name={icon} size={44} color={col} strokeWidth={1.4} />
        </Animated.View>
        <Svg width={size} height={size} style={{ position: 'absolute', transform: [{ rotate: '-90deg' }] }}>
          <Circle cx={size / 2} cy={size / 2} r={r} stroke="rgba(255,255,255,0.1)" strokeWidth={4} fill="none" />
          <ACircle cx={size / 2} cy={size / 2} r={r} stroke={col} strokeWidth={4} strokeLinecap="round" fill="none" strokeDasharray={`${C}`} animatedProps={ringProps} />
        </Svg>
      </View>
      <View style={{ alignItems: 'center', gap: 2 }}>
        <T v="title17">{label}</T>
        {!!sub && (
          <T v="caption" color={colors.w55} center>
            {sub}
          </T>
        )}
      </View>
    </View>
  );
}

/** Live countdown text that re-renders every second. */
export function useNow(intervalMs = 1000) {
  const [now, setNow] = React.useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
