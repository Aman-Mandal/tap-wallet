import React, { useEffect } from 'react';
import { StyleSheet, View, type ViewStyle, type StyleProp } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming } from 'react-native-reanimated';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { gradients } from '@/lib/theme';

export type GlowSpec = { x: number; y: number; size: number; color: string; opacity?: number; drift?: number };

/** Soft radial light blob (Figma: blurred ellipse). Slowly drifts so the background feels alive. */
export function Glow({ x, y, size, color, opacity = 0.6, drift = 24, delay = 0 }: GlowSpec & { delay?: number }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withDelay(delay, withRepeat(withTiming(1, { duration: 7000 + size * 6, easing: Easing.inOut(Easing.sin) }), -1, true));
  }, []);
  const st = useAnimatedStyle(() => ({
    transform: [{ translateX: (t.value - 0.5) * drift }, { translateY: (0.5 - t.value) * drift * 0.7 }, { scale: 1 + t.value * 0.08 }],
  }));
  const id = `g${Math.round(x)}${Math.round(y)}${size}`;
  return (
    <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: x - size / 2, top: y - size / 2, width: size, height: size }, st]}>
      <Svg width={size} height={size}>
        <Defs>
          <RadialGradient id={id} cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={color} stopOpacity={opacity} />
            <Stop offset="0.45" stopColor={color} stopOpacity={opacity * 0.45} />
            <Stop offset="1" stopColor={color} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect width={size} height={size} fill={`url(#${id})`} />
      </Svg>
    </Animated.View>
  );
}

export function Backdrop({ gradient = 'dark', glows = [], locations }: { gradient?: keyof typeof gradients | readonly string[]; glows?: GlowSpec[]; locations?: number[] }) {
  const colorsArr = (typeof gradient === 'string' ? gradients[gradient] : gradient) as unknown as [string, string, ...string[]];
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <LinearGradient colors={colorsArr} locations={locations as any} style={StyleSheet.absoluteFill} />
      {glows.map((g, i) => (
        <Glow key={i} {...g} delay={i * 600} />
      ))}
    </View>
  );
}

/** Full-screen page: gradient backdrop + glows + safe-area padding. */
export function Screen({
  gradient = 'dark',
  glows,
  locations,
  children,
  style,
  pad = true,
}: {
  gradient?: keyof typeof gradients | readonly string[];
  glows?: GlowSpec[];
  locations?: number[];
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  pad?: boolean;
}) {
  const ins = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: '#0B0506' }}>
      <StatusBar style="light" />
      <Backdrop gradient={gradient} glows={glows} locations={locations} />
      <View style={[{ flex: 1 }, pad && { paddingTop: ins.top, paddingBottom: Math.max(ins.bottom, 12) }, style]}>{children}</View>
    </View>
  );
}
