import React from 'react';
import { View, type TextStyle, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { type as typeScale, colors } from '@/lib/theme';
import { rise } from '@/lib/motion';

/**
 * Staggered word reveal (video: words rise in one after another). Words listed in `accent` render in blush.
 */
export function WordReveal({ text, v = 'h1', delay = 0, step = 70, accent = [], color = colors.white, style }: { text: string; v?: keyof typeof typeScale; delay?: number; step?: number; accent?: string[]; color?: string; style?: StyleProp<ViewStyle> }) {
  const lines = text.split('\n');
  let idx = 0;
  return (
    <View style={style}>
      {lines.map((line, li) => (
        <View key={li} style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {line.split(' ').map((w, wi) => {
            const i = idx++;
            return (
              <Animated.Text
                key={wi}
                entering={rise(delay + i * step)}
                style={[typeScale[v] as TextStyle, { color: accent.includes(w) ? colors.blush : color }]}
              >
                {w}
                {wi < line.split(' ').length - 1 ? ' ' : ''}
              </Animated.Text>
            );
          })}
        </View>
      ))}
    </View>
  );
}

/** Wrap children for a staggered fade/rise entrance. */
export function Rise({ i = 0, base = 0, step = 70, children, style }: { i?: number; base?: number; step?: number; children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <Animated.View entering={rise(base + i * step)} style={style}>
      {children}
    </Animated.View>
  );
}
