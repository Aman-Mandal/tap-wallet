import React from 'react';
import { View } from 'react-native';
import Animated from 'react-native-reanimated';
import { Press } from './Press';
import { T } from './Text';
import { Icon } from './Icon';
import { rise } from '@/lib/motion';

const ROWS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  ['.', '0', '⌫'],
];

/**
 * Custom numeric keypad (Figma KeypadKey). Rows flex to fill whatever height the parent gives it (keys clamp between
 * 44 and 64 pt), so it never overlaps content on short phones. Tick haptic per key, staggered entrance.
 */
export function Keypad({ onKey }: { onKey: (k: string) => void }) {
  return (
    <View style={{ flex: 1, maxHeight: 4 * 64 + 3 * 8, gap: 8, paddingHorizontal: 20 }}>
      {ROWS.map((row, r) => (
        <View key={r} style={{ flex: 1, minHeight: 44, flexDirection: 'row', gap: 8 }}>
          {row.map((k, c) => (
            <Animated.View key={k} entering={rise(100 + (r * 3 + c) * 24)} style={{ flex: 1 }}>
              <Press onPress={() => onKey(k)} onLongPress={k === '⌫' ? () => onKey('clear') : undefined} hapticKind="tick" scaleTo={0.92} style={{ flex: 1 }}>
                <View style={{ flex: 1, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.05)', alignItems: 'center', justifyContent: 'center' }}>
                  {k === '⌫' ? <Icon name="backspace" size={24} color="rgba(255,255,255,0.8)" /> : <T v="title22" style={{ fontSize: 26, lineHeight: 32 }}>{k}</T>}
                </View>
              </Press>
            </Animated.View>
          ))}
        </View>
      ))}
    </View>
  );
}

/** Apply a keypad key to an amount string (max 2 decimals, max 9 integer digits). */
export function applyKey(cur: string, k: string, maxDecimals = 2): { next: string; ok: boolean } {
  if (k === 'clear') return { next: '0', ok: true };
  if (k === '⌫') return { next: cur.length <= 1 ? '0' : cur.slice(0, -1), ok: true };
  if (k === '.') return cur.includes('.') || maxDecimals === 0 ? { next: cur, ok: false } : { next: cur + '.', ok: true };
  const [i, d] = cur.split('.');
  if (d !== undefined && d.length >= maxDecimals) return { next: cur, ok: false };
  if (d === undefined && i.length >= 9) return { next: cur, ok: false };
  if (cur === '0') return { next: k, ok: true };
  return { next: cur + k, ok: true };
}
