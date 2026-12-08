import React, { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import Animated, { FadeInUp, FadeOutUp, LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { T } from './Text';
import { Icon, type IconName } from './Icon';
import { Press } from './Press';
import { colors } from '@/lib/theme';
import { haptic } from '@/lib/haptics';

type Kind = 'success' | 'error' | 'info';
type Item = { id: number; kind: Kind; text: string };
let push: ((i: Omit<Item, 'id'>) => void) | null = null;

/** Small pill toasts at the top. Call from anywhere: toast.error('…'). */
export const toast = {
  success: (text: string) => push?.({ kind: 'success', text }),
  error: (text: string) => push?.({ kind: 'error', text }),
  info: (text: string) => push?.({ kind: 'info', text }),
};

const LOOK: Record<Kind, { icon: IconName; color: string; bg: string }> = {
  success: { icon: 'check', color: colors.green, bg: 'rgba(22,28,24,0.96)' },
  error: { icon: 'info', color: '#FF8A73', bg: 'rgba(36,14,14,0.96)' },
  info: { icon: 'info', color: '#9BD8FF', bg: 'rgba(18,22,30,0.96)' },
};

export function ToastHost() {
  const ins = useSafeAreaInsets();
  const [items, setItems] = useState<Item[]>([]);
  const n = useRef(0);
  useEffect(() => {
    push = (i) => {
      const id = ++n.current;
      setItems((p) => (p.some((x) => x.text === i.text) ? p : [...p.slice(-2), { ...i, id }]));
      if (i.kind === 'error') haptic.error();
      setTimeout(() => setItems((p) => p.filter((x) => x.id !== id)), i.kind === 'error' ? 4200 : 2600);
    };
    return () => {
      push = null;
    };
  }, []);
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', top: ins.top + 6, left: 16, right: 16, alignItems: 'center', gap: 6, zIndex: 1000, elevation: 1000 }}>
      {items.map((i) => {
        const l = LOOK[i.kind];
        return (
          <Animated.View key={i.id} entering={FadeInUp.duration(260)} exiting={FadeOutUp.duration(200)} layout={LinearTransition.duration(200)}>
            <Press onPress={() => setItems((p) => p.filter((x) => x.id !== i.id))} hapticKind="none" scaleTo={0.97}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: 360, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 99, backgroundColor: l.bg, shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 16, shadowOffset: { width: 0, height: 6 } }}>
                <Icon name={l.icon} size={15} color={l.color} strokeWidth={2.4} />
                <T v="caption" color={colors.white} style={{ flexShrink: 1 }} numberOfLines={2}>
                  {i.text}
                </T>
              </View>
            </Press>
          </Animated.View>
        );
      })}
    </View>
  );
}
