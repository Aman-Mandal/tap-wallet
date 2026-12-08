import React from 'react';
import { ScrollView, View, type StyleProp, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Image } from 'expo-image';
import Animated, { useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { T } from './Text';
import { Icon, type IconName } from './Icon';
import { IconButton } from './Button';
import { Press } from './Press';
import { colors } from '@/lib/theme';
import type { Contact, Token } from '@/lib/mock';

export function Chip({ label, icon, iconColor = colors.coral, tone = 'glass', style, onPress, active }: { label: string; icon?: IconName; iconColor?: string; tone?: 'glass' | 'amber' | 'green' | 'light'; style?: StyleProp<ViewStyle>; onPress?: () => void; active?: boolean }) {
  const bg = active ? 'rgba(255,107,87,0.34)' : tone === 'amber' ? 'rgba(242,169,59,0.16)' : tone === 'green' ? 'rgba(63,191,127,0.16)' : tone === 'light' ? '#fff' : 'rgba(255,255,255,0.10)';
  const fg = tone === 'light' ? colors.ink : tone === 'amber' ? '#FFD49A' : tone === 'green' ? '#9FE8C2' : colors.white;
  const body = (
    <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 99, backgroundColor: bg, alignSelf: 'flex-start' }, style]}>
      {icon && <Icon name={icon} size={14} color={tone === 'amber' ? colors.amber : tone === 'green' ? colors.green : iconColor} />}
      <T v="caption" color={fg}>
        {label}
      </T>
    </View>
  );
  return onPress ? (
    <Press onPress={onPress} hapticKind="select">
      {body}
    </Press>
  ) : (
    body
  );
}

export function Avatar({ c, size = 44, radius, border }: { c: Pick<Contact, 'initials' | 'hue'>; size?: number; radius?: number; border?: number }) {
  return (
    <LinearGradient
      colors={c.hue}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={{ width: size, height: size, borderRadius: radius ?? size * 0.32, alignItems: 'center', justifyContent: 'center', borderWidth: border ?? 0, borderColor: '#fff' }}
    >
      <T v={size > 56 ? 'title22' : size > 40 ? 'bodyMedium' : 'caption'} style={{ fontSize: size * 0.34, lineHeight: size * 0.42 }}>
        {c.initials}
      </T>
    </LinearGradient>
  );
}

/** Token logo: the real icon from Jupiter when known, else a neutral gradient glyph. */
export function Coin({ t, size = 40 }: { t: Pick<Token, 'glyph' | 'colors'> & { icon?: string }; size?: number }) {
  const [broken, setBroken] = React.useState(false);
  if (t.icon && !broken)
    return (
      <View style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.08)' }}>
        <Image source={{ uri: t.icon }} style={{ width: size, height: size }} contentFit="cover" transition={200} cachePolicy="memory-disk" onError={() => setBroken(true)} />
      </View>
    );
  return (
    <LinearGradient colors={t.colors} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center' }}>
      <T v="bodyMedium" style={{ fontSize: size * 0.42, lineHeight: size * 0.5 }}>
        {t.glyph}
      </T>
    </LinearGradient>
  );
}

/** Shimmering placeholder block for loading states. */
export function Skeleton({ w, h, r = 10, style, light }: { w: number | `${number}%`; h: number; r?: number; style?: StyleProp<ViewStyle>; light?: boolean }) {
  const o = useSharedValue(0.5);
  React.useEffect(() => {
    o.value = withRepeat(withTiming(1, { duration: 750 }), -1, true);
  }, [o]);
  const st = useAnimatedStyle(() => ({ opacity: o.value }));
  return <Animated.View style={[{ width: w, height: h, borderRadius: r, backgroundColor: light ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.09)' }, st, style]} />;
}

export function TopBar({ title, right, onBack, left = 'back' }: { title?: string; right?: React.ReactNode; onBack?: () => void; left?: IconName | null }) {
  return (
    <View style={{ height: 56, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      {left ? <IconButton icon={left} onPress={onBack ?? (() => (router.canGoBack() ? router.back() : router.replace('/')))} /> : <View style={{ width: 40 }} />}
      <T v="bodyMedium">{title}</T>
      {right ?? <View style={{ width: 40 }} />}
    </View>
  );
}

/** Dark glass list row (Figma SettingsRow / TokenRow). */
export function Row({
  icon,
  leading,
  title,
  subtitle,
  value,
  valueSub,
  chevron = true,
  onPress,
  danger,
  right,
  tone,
}: {
  icon?: IconName;
  leading?: React.ReactNode;
  title: string;
  subtitle?: string;
  value?: string;
  valueSub?: string;
  chevron?: boolean;
  onPress?: () => void;
  danger?: boolean;
  right?: React.ReactNode;
  tone?: 'amber' | 'ice';
}) {
  const tile = tone === 'amber' ? ['rgba(242,169,59,0.35)', 'rgba(224,138,30,0.25)'] : tone === 'ice' ? ['rgba(155,216,255,0.35)', 'rgba(61,123,217,0.3)'] : ['rgba(255,107,87,0.35)', 'rgba(196,22,28,0.35)'];
  const body = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.06)' }}>
      {leading ??
        (icon && (
          <LinearGradient colors={tile as [string, string]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={icon} size={20} color={danger ? '#FFB3A8' : '#fff'} />
          </LinearGradient>
        ))}
      <View style={{ flex: 1, gap: 2 }}>
        <T v="bodyMedium" color={danger ? '#FFB3A8' : colors.white}>
          {title}
        </T>
        {!!subtitle && (
          <T v="caption" color={colors.w55}>
            {subtitle}
          </T>
        )}
      </View>
      {(value || valueSub) && (
        <View style={{ alignItems: 'flex-end', gap: 2 }}>
          {!!value && <T v="bodyMedium">{value}</T>}
          {!!valueSub && (
            <T v="caption" color={colors.w55}>
              {valueSub}
            </T>
          )}
        </View>
      )}
      {right}
      {chevron && onPress && <Icon name="chevron" size={18} color={colors.w40} />}
    </View>
  );
  return onPress ? (
    <Press onPress={onPress} scaleTo={0.98}>
      {body}
    </Press>
  ) : (
    body
  );
}

export function Section({ title, action, onAction, children, style }: { title: string; action?: string; onAction?: () => void; children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ gap: 10 }, style]}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 4 }}>
        <T v="label" color={colors.w55}>
          {title}
        </T>
        {action && (
          <Press onPress={onAction} hapticKind="select">
            <T v="caption" color={colors.coralSoft}>
              {action}
            </T>
          </Press>
        )}
      </View>
      {children}
    </View>
  );
}

export function useBottomPad(extra = 0) {
  const ins = useSafeAreaInsets();
  return Math.max(ins.bottom, 12) + extra;
}

/**
 * Standard page body: content scrolls when it does not fit (small phones), the footer (buttons) stays pinned with
 * consistent spacing. Use instead of a flex spacer so nothing ever overlaps on any screen size.
 */
export function Body({ children, footer, style, pad = 20, footerPad = 20 }: { children: React.ReactNode; footer?: React.ReactNode; style?: StyleProp<ViewStyle>; pad?: number; footerPad?: number }) {
  return (
    <>
      <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={[{ flexGrow: 1, paddingHorizontal: pad, paddingBottom: 20 }, style]}>
        {children}
      </ScrollView>
      {footer && <View style={{ paddingHorizontal: footerPad, paddingTop: 12, gap: 12 }}>{footer}</View>}
    </>
  );
}
