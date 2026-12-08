import React from 'react';
import { Text as RNText, type TextProps, type TextStyle, type StyleProp } from 'react-native';
import { colors, type } from '@/lib/theme';
import { splitAmount } from '@/lib/format';

type Variant = keyof typeof type;

export function T({ v = 'body', color = colors.white, style, center, ...p }: TextProps & { v?: Variant; color?: string; center?: boolean; style?: StyleProp<TextStyle> }) {
  return <RNText {...p} style={[type[v], { color }, center && { textAlign: 'center' }, style]} />;
}

/** "$12,480.50" with dimmed, smaller decimals (Figma: decimals at 45%). */
export function Amount({ value, v = 'amount', color = colors.white, decScale = 0.72, style }: { value: string; v?: Variant; color?: string; decScale?: number; style?: StyleProp<TextStyle> }) {
  const { whole, dec } = splitAmount(value);
  const base = type[v];
  return (
    <RNText style={[base, { color }, style]}>
      {whole}
      {!!dec && <RNText style={{ fontSize: base.fontSize * decScale, color: color === colors.white ? 'rgba(255,255,255,0.45)' : color, opacity: color === colors.white ? 1 : 0.5 }}>{dec}</RNText>}
    </RNText>
  );
}
