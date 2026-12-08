import React, { useEffect } from 'react';
import { View } from 'react-native';
import Animated, { Easing, interpolate, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withSpring, withTiming } from 'react-native-reanimated';
import Svg, { Defs, Ellipse, LinearGradient as SG, Path, Rect, Stop } from 'react-native-svg';

/** Paper plane that launches in from the bottom-left with overshoot, then floats. */
export function PlaneHero({ size = 220, delay = 0 }: { size?: number; delay?: number }) {
  const t = useSharedValue(0);
  const f = useSharedValue(0);
  useEffect(() => {
    t.value = withDelay(delay, withSpring(1, { damping: 18, stiffness: 80, mass: 1 }));
    f.value = withDelay(delay + 900, withRepeat(withTiming(1, { duration: 1800, easing: Easing.inOut(Easing.sin) }), -1, true));
  }, []);
  const st = useAnimatedStyle(() => ({
    opacity: interpolate(t.value, [0, 0.3], [0, 1]),
    transform: [
      { translateX: interpolate(t.value, [0, 1], [-200, 0]) },
      { translateY: interpolate(t.value, [0, 1], [220, 0]) + f.value * -10 },
      { rotate: `${interpolate(t.value, [0, 1], [30, 8]) + f.value * 3}deg` },
      { scale: interpolate(t.value, [0, 1], [0.4, 1]) },
    ],
  }));
  const trail = useAnimatedStyle(() => ({ opacity: interpolate(t.value, [0.2, 1], [0, 0.5]), transform: [{ scaleX: t.value }] }));
  return (
    <View style={{ width: size, height: size * 0.86 }}>
      <Animated.View style={[{ position: 'absolute', left: -size * 0.4, top: size * 0.5, width: size * 0.8, height: 6, borderRadius: 3, backgroundColor: '#FFE3DA', transformOrigin: 'right' }, trail]} />
      <Animated.View style={st}>
        <Svg width={size} height={size * 0.86} viewBox="0 0 220 190">
          <Path d="M210 6 10 92l64 22z" fill="#FFFFFF" />
          <Path d="M210 6 74 114l18 70z" fill="#FFD2C4" />
          <Path d="M210 6 92 184l38-50 46 26z" fill="#FFF3EE" />
          <Path d="M74 114l18 70 38-50z" fill="#E87A6A" />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** Hourglass whose sand drains and which flips every few seconds (scheduled transfers). */
export function HourglassHero({ size = 150, delay = 0 }: { size?: number; delay?: number }) {
  const enter = useSharedValue(0);
  const flip = useSharedValue(0);
  const sand = useSharedValue(0);
  useEffect(() => {
    enter.value = withDelay(delay, withSpring(1, { damping: 20, stiffness: 110 }));
    sand.value = withDelay(delay + 400, withRepeat(withSequence(withTiming(1, { duration: 3200, easing: Easing.linear }), withTiming(1, { duration: 700 }), withTiming(0, { duration: 0 })), -1));
    flip.value = withDelay(delay + 400, withRepeat(withSequence(withTiming(0, { duration: 3200 }), withTiming(180, { duration: 700, easing: Easing.inOut(Easing.cubic) }), withTiming(0, { duration: 0 })), -1));
  }, []);
  const st = useAnimatedStyle(() => ({ opacity: enter.value, transform: [{ translateY: (1 - enter.value) * -80 }, { rotate: `${flip.value}deg` }, { scale: 0.6 + enter.value * 0.4 }] }));
  const top = useAnimatedStyle(() => ({ transform: [{ scaleY: 1 - sand.value }], opacity: 1 - sand.value * 0.3 }));
  const bot = useAnimatedStyle(() => ({ transform: [{ scaleY: sand.value }] }));
  const k = size / 150;
  return (
    <Animated.View style={[{ width: size, height: size * 1.3, alignItems: 'center' }, st]}>
      <Svg width={size} height={size * 1.3} viewBox="0 0 150 195" style={{ position: 'absolute' }}>
        <Defs>
          <SG id="frame" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor="#FF8A73" />
            <Stop offset="1" stopColor="#C4161C" />
          </SG>
        </Defs>
        <Rect x="10" y="4" width="130" height="16" rx="8" fill="url(#frame)" />
        <Rect x="10" y="175" width="130" height="16" rx="8" fill="url(#frame)" />
        <Path d="M30 20 C30 70 70 80 70 97 C70 114 30 124 30 175 L120 175 C120 124 80 114 80 97 C80 80 120 70 120 20 Z" fill="rgba(255,255,255,0.22)" stroke="rgba(255,255,255,0.7)" strokeWidth="2" />
        <Ellipse cx="75" cy="97" rx="3" ry="40" fill="rgba(255,220,160,0.0)" />
      </Svg>
      {/* top sand */}
      <Animated.View style={[{ position: 'absolute', top: 34 * k, width: 70 * k, height: 50 * k, borderBottomLeftRadius: 35 * k, borderBottomRightRadius: 35 * k, backgroundColor: '#FFC58A', transformOrigin: 'bottom' }, top]} />
      {/* stream */}
      <View style={{ position: 'absolute', top: 92 * k, width: 3, height: 70 * k, backgroundColor: 'rgba(255,197,138,0.8)' }} />
      {/* bottom sand */}
      <Animated.View style={[{ position: 'absolute', bottom: 22 * k, width: 84 * k, height: 44 * k, borderTopLeftRadius: 42 * k, borderTopRightRadius: 42 * k, backgroundColor: '#FFB066', transformOrigin: 'bottom' }, bot]} />
    </Animated.View>
  );
}

/** Soft cloud bank for the bottom of a hero. */
export function Clouds({ width, color = '#FFE3DA' }: { width: number; color?: string }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withRepeat(withTiming(1, { duration: 6000, easing: Easing.inOut(Easing.sin) }), -1, true);
  }, []);
  const a = useAnimatedStyle(() => ({ transform: [{ translateX: t.value * 18 }] }));
  const b = useAnimatedStyle(() => ({ transform: [{ translateX: -t.value * 14 }] }));
  const blob = (x: number, y: number, w: number, h: number, o: number) => <View style={{ position: 'absolute', left: x, top: y, width: w, height: h, borderRadius: h, backgroundColor: color, opacity: o }} />;
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 140 }}>
      <Animated.View style={[{ position: 'absolute', inset: 0 } as any, a]}>
        {blob(-40, 60, width * 0.55, 110, 0.55)}
        {blob(width * 0.45, 50, width * 0.6, 120, 0.5)}
      </Animated.View>
      <Animated.View style={[{ position: 'absolute', inset: 0 } as any, b]}>
        {blob(width * 0.1, 80, width * 0.5, 100, 0.85)}
        {blob(width * 0.55, 85, width * 0.55, 100, 0.8)}
      </Animated.View>
    </View>
  );
}
