import React, { useEffect, useMemo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { Easing, interpolate, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from 'react-native-reanimated';
import Svg, { Defs, Ellipse, G, LinearGradient as SG, Path, Pattern, RadialGradient, Rect, Stop } from 'react-native-svg';
import { T } from './Text';
import { Icon } from './Icon';
import { cardThemes, colors, fonts } from '@/lib/theme';
import { tiltX, tiltY, useTilt } from '@/lib/tilt';
import type { Card } from '@/lib/mock';

export const CARD_RATIO = 216 / 364;

/** Per-theme metal: base gradient + engraving ink + accent for the guilloché and the bank name. */
const METAL = {
  crimson: { ink: 'rgba(255,225,215,0.95)', guilloche: 'rgba(255,200,185,0.16)', name: '#FFFFFF', iris: ['rgba(255,140,120,0)', 'rgba(255,190,150,0.28)', 'rgba(255,120,190,0.22)', 'rgba(140,170,255,0.18)', 'rgba(255,140,120,0)'] },
  teal: { ink: 'rgba(210,245,240,0.95)', guilloche: 'rgba(170,240,230,0.14)', name: '#FFFFFF', iris: ['rgba(120,255,230,0)', 'rgba(150,255,220,0.24)', 'rgba(140,190,255,0.22)', 'rgba(220,170,255,0.16)', 'rgba(120,255,230,0)'] },
  graphite: { ink: 'rgba(240,222,180,0.95)', guilloche: 'rgba(232,201,135,0.14)', name: '#E8C987', iris: ['rgba(255,230,170,0)', 'rgba(255,225,160,0.26)', 'rgba(200,220,255,0.16)', 'rgba(255,190,220,0.14)', 'rgba(255,230,170,0)'] },
} as const;

/** Guilloché rosette (banknote-style engraving) — a ring of thin rotated ellipses. */
function Guilloche({ w, h, color }: { w: number; h: number; color: string }) {
  const cx = w * 0.84;
  const cy = h * 0.62;
  const rings = useMemo(() => Array.from({ length: 22 }, (_, i) => i * (180 / 22)), []);
  return (
    <Svg width={w} height={h} style={StyleSheet.absoluteFill} pointerEvents="none">
      <G>
        {rings.map((a) => (
          <Ellipse key={a} cx={cx} cy={cy} rx={w * 0.34} ry={h * 0.17} stroke={color} strokeWidth={0.6} fill="none" transform={`rotate(${a} ${cx} ${cy})`} />
        ))}
        {[0.42, 0.5, 0.58].map((r) => (
          <Ellipse key={r} cx={cx} cy={cy} rx={w * r} ry={w * r} stroke={color} strokeWidth={0.5} fill="none" opacity={0.6} />
        ))}
      </G>
    </Svg>
  );
}

/** Fine horizontal brushing + soft vignette — reads as satin metal. */
function Brushed({ w, h, id }: { w: number; h: number; id: string }) {
  return (
    <Svg width={w} height={h} style={StyleSheet.absoluteFill} pointerEvents="none">
      <Defs>
        <Pattern id={`br${id}`} width={6} height={2} patternUnits="userSpaceOnUse">
          <Rect width={6} height={0.6} fill="#fff" opacity={0.05} />
          <Rect y={1} width={3} height={0.5} fill="#000" opacity={0.06} />
        </Pattern>
        <RadialGradient id={`vg${id}`} cx="30%" cy="20%" r="95%">
          <Stop offset="0.55" stopColor="#000" stopOpacity={0} />
          <Stop offset="1" stopColor="#000" stopOpacity={0.35} />
        </RadialGradient>
      </Defs>
      <Rect width={w} height={h} fill={`url(#br${id})`} />
      <Rect width={w} height={h} fill={`url(#vg${id})`} />
    </Svg>
  );
}

/** Gold EMV chip with contact segments and a bevel. */
function Chip({ k }: { k: number }) {
  const W = 46 * k;
  const H = 35 * k;
  return (
    <View style={{ width: W, height: H, borderRadius: 7 * k, shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 3, shadowOffset: { width: 0, height: 1 } }}>
      <Svg width={W} height={H} viewBox="0 0 46 35">
        <Defs>
          <SG id="gold" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor="#FFF0C2" />
            <Stop offset="0.35" stopColor="#E3C27A" />
            <Stop offset="0.7" stopColor="#B8914A" />
            <Stop offset="1" stopColor="#F1D89A" />
          </SG>
        </Defs>
        <Rect x="0.5" y="0.5" width="45" height="34" rx="7" fill="url(#gold)" stroke="rgba(90,60,10,0.45)" strokeWidth="0.8" />
        <Path d="M0.5 12h13M0.5 23h13M32.5 12h13M32.5 23h13M13.5 0.5v34M32.5 0.5v34M13.5 17.5h19" stroke="rgba(90,60,10,0.45)" strokeWidth="0.8" fill="none" />
        <Rect x="17" y="8" width="12" height="19" rx="3" fill="none" stroke="rgba(90,60,10,0.45)" strokeWidth="0.8" />
        <Rect x="1.5" y="1.5" width="43" height="12" rx="6" fill="#fff" opacity={0.18} />
      </Svg>
    </View>
  );
}

/**
 * Bank card drawn by us — brushed metal, guilloché engraving, gold chip, engraved type, bevelled edge, a sheen sweep and
 * (when `live`) a highlight + iridescence that follow the phone's tilt. No card-network logos (hard rule 3).
 */
export function BankCard({
  card,
  width = 364,
  style,
  sheen = true,
  showTag = true,
  dimmed = false,
  live = false,
}: {
  card: Pick<Card, 'bank' | 'nickname' | 'last4' | 'theme' | 'status'>;
  width?: number;
  style?: StyleProp<ViewStyle>;
  sheen?: boolean;
  showTag?: boolean;
  dimmed?: boolean;
  live?: boolean;
}) {
  useTilt(live);
  const k = width / 364;
  const h = width * CARD_RATIO;
  const R = 22 * k;
  const th = cardThemes[card.theme];
  const m = METAL[card.theme];
  const id = `${card.theme}${Math.round(width)}`;
  const x = useSharedValue(-1);
  useEffect(() => {
    if (!sheen) return;
    x.value = withDelay(900, withRepeat(withSequence(withTiming(1.4, { duration: 1800, easing: Easing.inOut(Easing.cubic) }), withTiming(1.4, { duration: 3600 }), withTiming(-1, { duration: 0 })), -1));
  }, [sheen]);
  const sheenSt = useAnimatedStyle(() => ({ transform: [{ translateX: x.value * width }, { rotate: '-30deg' }] }));
  const lightSt = useAnimatedStyle(() => ({ transform: [{ translateX: tiltX.value * width * 0.45 }, { translateY: tiltY.value * h * 0.45 }] }));
  const irisSt = useAnimatedStyle(() => ({
    opacity: live ? interpolate(Math.abs(tiltX.value) + Math.abs(tiltY.value), [0, 1], [0.35, 0.9]) : 0.35,
    transform: [{ translateX: -width * 0.5 + tiltX.value * width * 0.5 }],
  }));
  const engraved = { textShadowColor: 'rgba(0,0,0,0.45)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 1 };

  return (
    <View style={[{ width, height: h, borderRadius: R, shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 28 * k + 6, shadowOffset: { width: 0, height: 16 * k + 4 }, elevation: 14 }, style]}>
      {/* bevel: light top-left → dark → light bottom-right */}
      <LinearGradient colors={['rgba(255,255,255,0.55)', 'rgba(255,255,255,0.06)', 'rgba(0,0,0,0.4)', 'rgba(255,255,255,0.22)']} locations={[0, 0.35, 0.7, 1]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ flex: 1, borderRadius: R, padding: 1 }}>
        <View style={{ flex: 1, borderRadius: R - 1, overflow: 'hidden', backgroundColor: th[2] }}>
          <LinearGradient colors={th as unknown as [string, string, string, string]} locations={[0, 0.38, 0.78, 1]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
          {/* anisotropic metal reflection bands */}
          <LinearGradient
            colors={['rgba(255,255,255,0)', 'rgba(255,255,255,0.20)', 'rgba(255,255,255,0.02)', 'rgba(0,0,0,0.22)', 'rgba(255,255,255,0.10)', 'rgba(0,0,0,0.10)']}
            locations={[0, 0.18, 0.34, 0.55, 0.76, 1]}
            start={{ x: 0, y: 0.1 }}
            end={{ x: 1, y: 0.9 }}
            style={StyleSheet.absoluteFill}
          />
          <Guilloche w={width} h={h} color={m.guilloche} />
          <Brushed w={width} h={h} id={id} />
          {/* iridescent film */}
          <Animated.View pointerEvents="none" style={[{ position: 'absolute', top: 0, bottom: 0, left: 0, width: width * 2 }, irisSt]}>
            <LinearGradient colors={m.iris as unknown as [string, string, string, string, string]} start={{ x: 0, y: 0.2 }} end={{ x: 1, y: 0.8 }} style={{ flex: 1 }} />
          </Animated.View>
          {/* specular highlight that follows tilt */}
          <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: width * 0.05, top: -h * 0.35, width: width * 0.7, height: h * 1.1 }, lightSt]}>
            <Svg width="100%" height="100%">
              <Defs>
                <RadialGradient id={`hl${id}`} cx="50%" cy="50%" r="50%">
                  <Stop offset="0" stopColor="#fff" stopOpacity={0.22} />
                  <Stop offset="1" stopColor="#fff" stopOpacity={0} />
                </RadialGradient>
              </Defs>
              <Rect width="100%" height="100%" fill={`url(#hl${id})`} />
            </Svg>
          </Animated.View>
          {sheen && (
            <Animated.View pointerEvents="none" style={[{ position: 'absolute', top: -h * 0.6, left: width * 0.15, width: width * 0.22, height: h * 2.2 }, sheenSt]}>
              <LinearGradient colors={['rgba(255,255,255,0)', 'rgba(255,255,255,0.18)', 'rgba(255,255,255,0)']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ flex: 1 }} />
            </Animated.View>
          )}
          {dimmed && <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(12,10,10,0.42)' }]} />}

          {/* content */}
          <View style={{ flex: 1, padding: 22 * k, justifyContent: 'space-between' }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <T v="label" color={m.name} style={[{ fontFamily: fonts.semibold, fontSize: 12.5 * k, lineHeight: 16 * k, letterSpacing: 1.6 * k }, engraved]}>
                {card.bank}
              </T>
              <Icon name="contactless" size={22 * k} color={m.ink} />
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 * k }}>
              <Chip k={k} />
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' }}>
              <View style={{ gap: 2 * k }}>
                <T v="title17" color={m.ink} style={[{ fontSize: 17 * k, lineHeight: 22 * k }, engraved]}>
                  {card.nickname}
                </T>
                <T v="caption" color={m.ink} style={[{ fontSize: 13 * k, lineHeight: 17 * k, letterSpacing: 2 * k, opacity: 0.75 }, engraved]}>
                  KEY {card.last4}
                </T>
              </View>
              {showTag &&
                (card.status === 'active' ? (
                  <T v="title17" color={m.ink} style={[{ fontFamily: fonts.semibold, fontSize: 20 * k, lineHeight: 24 * k, letterSpacing: -0.5 * k, opacity: 0.9 }, engraved]}>
                    tap.
                  </T>
                ) : (
                  <T v="label" color={colors.amber} style={{ fontSize: 10 * k }}>
                    {card.status === 'pending' ? 'Activating' : 'Removing'}
                  </T>
                ))}
            </View>
          </View>
        </View>
      </LinearGradient>
    </View>
  );
}
