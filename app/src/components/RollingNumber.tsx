import React, { useEffect, useRef, useState } from 'react';
import { Text, View, type TextStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withSpring, withTiming, Easing } from 'react-native-reanimated';
import { type as typeScale, colors } from '@/lib/theme';
import { splitAmount } from '@/lib/format';

const DIGITS = '0123456789';
const SPRING = { damping: 20, stiffness: 150, mass: 0.9 };

/** Measures the real advance width of each digit for a text style (so "1" isn't as wide as "0"). */
function useDigitWidths(style: TextStyle) {
  const acc = useRef<number[]>([]);
  const [w, setW] = useState<number[] | null>(null);
  const measurer = (
    <View pointerEvents="none" style={{ position: 'absolute', opacity: 0, flexDirection: 'row', top: -1000 }}>
      {DIGITS.split('').map((d, i) => (
        <Text
          key={d}
          style={style}
          onLayout={(e) => {
            acc.current[i] = e.nativeEvent.layout.width;
            if (acc.current.filter((x) => x > 0).length === 10 && !w) setW([...acc.current]);
          }}
        >
          {d}
        </Text>
      ))}
    </View>
  );
  return { widths: w, measurer };
}

function Digit({ d, lh, style, delay, from, widths }: { d: number; lh: number; style: TextStyle; delay: number; from: number; widths: number[] | null }) {
  const y = useSharedValue(-from * lh);
  const maxW = widths ? Math.max(...widths) : (style.fontSize ?? 48) * 0.62;
  const cw = useSharedValue(widths ? widths[from] : maxW);
  useEffect(() => {
    y.value = withDelay(delay, withSpring(-d * lh, SPRING));
  }, [d, lh]);
  useEffect(() => {
    if (widths) cw.value = withDelay(delay, withSpring(widths[d], SPRING));
  }, [d, widths]);
  const col = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }, { translateX: (cw.value - maxW) / 2 }] }));
  const box = useAnimatedStyle(() => ({ width: cw.value }));
  return (
    <Animated.View style={[{ height: lh, overflow: 'hidden' }, box]}>
      <Animated.View style={[{ width: maxW }, col]}>
        {DIGITS.split('').map((c) => (
          <Text key={c} style={[style, { height: lh, lineHeight: lh, width: maxW, textAlign: 'center' }]}>
            {c}
          </Text>
        ))}
      </Animated.View>
    </Animated.View>
  );
}

function Glyph({ c, style, lh, appear }: { c: string; style: TextStyle; lh: number; appear: number }) {
  const o = useSharedValue(0);
  useEffect(() => {
    o.value = withDelay(appear, withTiming(1, { duration: 300, easing: Easing.out(Easing.cubic) }));
  }, []);
  const st = useAnimatedStyle(() => ({ opacity: o.value, transform: [{ translateY: (1 - o.value) * 8 }] }));
  return <Animated.Text style={[style, { height: lh, lineHeight: lh }, st]}>{c}</Animated.Text>;
}

/**
 * Odometer-style number: each digit is a 0–9 column that rolls to its value (staggered from the left) and whose width
 * follows the real glyph width. Decimals are smaller and dimmed. Changing `value` rolls only digits that change.
 */
export function RollingNumber({
  value,
  v = 'amount',
  color = colors.white,
  decScale = 0.72,
  stagger = 45,
  startFromZero = true,
}: {
  value: string;
  v?: keyof typeof typeScale;
  color?: string;
  decScale?: number;
  stagger?: number;
  startFromZero?: boolean;
}) {
  const base = typeScale[v] as TextStyle;
  const size = base.fontSize ?? 48;
  const lh = Math.round(size * 1.12);
  const { whole, dec } = splitAmount(value);
  const big: TextStyle = { ...base, color, lineHeight: lh, includeFontPadding: false };
  const small: TextStyle = { ...base, fontSize: size * decScale, color: 'rgba(255,255,255,0.45)', lineHeight: lh, includeFontPadding: false };
  const mBig = useDigitWidths(big);
  const mSmall = useDigitWidths(small);
  const chars = [...whole.split('').map((c) => ({ c, s: big, m: mBig.widths })), ...dec.split('').map((c) => ({ c, s: small, m: mSmall.widths }))];
  const n = chars.length;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: lh }}>
      {mBig.measurer}
      {mSmall.measurer}
      {chars.map(({ c, s, m }, i) => {
        // key from the right so the ones place keeps its column while the number grows
        const key = `p${n - i}`;
        const di = DIGITS.indexOf(c);
        return di >= 0 ? (
          <Digit key={key} d={di} lh={lh} style={s} delay={i * stagger} from={startFromZero ? 0 : di} widths={m} />
        ) : (
          <Glyph key={key + c} c={c} style={s} lh={lh} appear={i * stagger} />
        );
      })}
    </View>
  );
}
