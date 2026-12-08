import React, { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { Press } from './Press';
import { T } from './Text';
import { Icon, type IconName } from './Icon';
import { colors, gradients } from '@/lib/theme';

type Kind = 'dark' | 'accent' | 'ghost' | 'outline' | 'light' | 'danger' | 'hero';

/** Pill CTA (Figma Button/Dark + Button/Accent). Accent has a slow shimmer sweep. */
export function Button({
  label,
  kind = 'dark',
  icon = 'arrow',
  showIcon = true,
  onPress,
  style,
  disabled,
  small,
  loading,
}: {
  label: string;
  kind?: Kind;
  icon?: IconName;
  showIcon?: boolean;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  disabled?: boolean;
  small?: boolean;
  /** shows a spinner and blocks presses */
  loading?: boolean;
}) {
  if (kind === 'hero') return <HeroButton label={label} onPress={onPress} style={style} />;
  const h = small ? 44 : 56;
  const fg = kind === 'light' ? colors.ink : kind === 'danger' ? '#FFB3A8' : colors.white;
  return (
    <Press onPress={disabled || loading ? undefined : onPress} hapticKind={disabled || loading ? 'none' : 'press'} style={[{ opacity: disabled ? 0.45 : 1 }, style]}>
      <View
        style={[
          styles.base,
          { height: h, borderRadius: h / 2 },
          kind === 'dark' && styles.dark,
          kind === 'ghost' && { backgroundColor: colors.w08 },
          kind === 'outline' && { borderWidth: 1, borderColor: 'rgba(255,255,255,0.28)' },
          kind === 'light' && { backgroundColor: colors.white },
          kind === 'danger' && { backgroundColor: 'rgba(229,38,46,0.16)', borderWidth: 1, borderColor: 'rgba(255,107,87,0.35)' },
        ]}
      >
        {kind === 'accent' && (
          <>
            <LinearGradient colors={gradients.accent as unknown as [string, string]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={StyleSheet.absoluteFill} />
            {!disabled && <Shimmer />}
          </>
        )}
        {loading ? (
          <ActivityIndicator color={fg} />
        ) : (
          <>
            <T v="bodyMedium" color={fg}>
              {label}
            </T>
            {showIcon && <Icon name={icon} size={18} color={fg} />}
          </>
        )}
      </View>
    </Press>
  );
}

/**
 * Primary onboarding CTA: deep navy pill, lit top edge, label left, a coral disc with an arrow that nudges forward
 * and emits a soft pulse ring, plus a slow light sweep across the surface.
 */
function HeroButton({ label, onPress, style }: { label: string; onPress?: () => void; style?: StyleProp<ViewStyle> }) {
  const t = useSharedValue(0);
  const ring = useSharedValue(0);
  useEffect(() => {
    t.value = withRepeat(withTiming(1, { duration: 900, easing: Easing.inOut(Easing.sin) }), -1, true);
    ring.value = withRepeat(withTiming(1, { duration: 1800, easing: Easing.out(Easing.quad) }), -1, false);
  }, []);
  const arrow = useAnimatedStyle(() => ({ transform: [{ translateX: t.value * 4 }] }));
  const pulse = useAnimatedStyle(() => ({ opacity: 0.55 * (1 - ring.value), transform: [{ scale: 1 + ring.value * 0.18 }] }));
  return (
    <Press onPress={onPress} hapticKind="press" scaleTo={0.97} style={style}>
      <View style={styles.heroShadow}>
      <View style={[styles.hero]}>
        <LinearGradient colors={['#1B2B45', '#0E1828', '#0A1120']} start={{ x: 0, y: 0 }} end={{ x: 0, y: 1 }} style={StyleSheet.absoluteFill} />
        <LinearGradient colors={['rgba(255,138,115,0.22)', 'rgba(255,138,115,0)']} start={{ x: 1, y: 0.5 }} end={{ x: 0.45, y: 0.5 }} style={StyleSheet.absoluteFill} />
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: 32, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', borderTopColor: 'rgba(255,255,255,0.22)' }]} />
        <Shimmer />
        <T v="title17" style={{ flex: 1, paddingLeft: 26 }}>
          {label}
        </T>
        <View style={{ width: 52, height: 52, alignItems: 'center', justifyContent: 'center', marginRight: 6 }}>
          <Animated.View style={[{ position: 'absolute', width: 52, height: 52, borderRadius: 26, borderWidth: 1.5, borderColor: '#FF8A73' }, pulse]} />
          <LinearGradient colors={['#FF8A73', '#E5262E']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' }}>
            <Animated.View style={arrow}>
              <Icon name="arrow" size={22} strokeWidth={2} />
            </Animated.View>
          </LinearGradient>
        </View>
      </View>
      </View>
    </Press>
  );
}

function Shimmer() {
  const x = useSharedValue(-1);
  useEffect(() => {
    x.value = withRepeat(withTiming(1.6, { duration: 2600, easing: Easing.inOut(Easing.quad) }), -1, false);
  }, []);
  const st = useAnimatedStyle(() => ({ transform: [{ translateX: x.value * 260 }, { rotate: '18deg' }] }));
  return (
    <Animated.View pointerEvents="none" style={[{ position: 'absolute', top: -20, bottom: -20, width: 60 }, st]}>
      <LinearGradient colors={['rgba(255,255,255,0)', 'rgba(255,255,255,0.35)', 'rgba(255,255,255,0)']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ flex: 1 }} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  hero: { height: 64, borderRadius: 32, flexDirection: 'row', alignItems: 'center', overflow: 'hidden' },
  heroShadow: {
    borderRadius: 32,
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 26,
    shadowOffset: { width: 0, height: 14 },
    elevation: 12,
  },
  base: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 20, overflow: 'hidden' },
  dark: {
    backgroundColor: colors.navy,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 10,
  },
});

/** Round glass icon button (back, close, bell). */
export function IconButton({ icon, onPress, size = 40, dot, tint }: { icon: IconName; onPress?: () => void; size?: number; dot?: boolean; tint?: string }) {
  return (
    <Press onPress={onPress} scaleTo={0.9}>
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: tint ?? 'rgba(255,255,255,0.10)',
          borderWidth: 1,
          borderColor: 'rgba(255,255,255,0.12)',
        }}
      >
        <Icon name={icon} size={size * 0.5} />
        {dot && <View style={{ position: 'absolute', top: 4, right: 4, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.coral }} />}
      </View>
    </Press>
  );
}
