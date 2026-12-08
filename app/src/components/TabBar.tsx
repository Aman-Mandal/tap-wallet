import React, { useEffect } from 'react';
import { View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, FadeInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { BottomTabBarProps } from 'expo-router/tabs';
import { Icon, type IconName } from './Icon';
import { Press } from './Press';
import { rise } from '@/lib/motion';

const ICONS: Record<string, IconName> = { index: 'home', cards: 'card', activity: 'activity', security: 'shield' };
const SLOT = 52;
const GAP = 8;

/** Floating dark pill tab bar; the crimson active disc springs between tabs. */
export function TabBar({ state, navigateToTab }: BottomTabBarProps) {
  const ins = useSafeAreaInsets();
  const x = useSharedValue(state.index * (SLOT + GAP));
  useEffect(() => {
    x.value = withSpring(state.index * (SLOT + GAP), { damping: 16, stiffness: 180, mass: 0.8 });
  }, [state.index]);
  const disc = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));

  return (
    <Animated.View entering={rise(300)} pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: Math.max(ins.bottom, 12) + 6, alignItems: 'center' }}>
      <View
        style={{
          flexDirection: 'row',
          gap: GAP,
          padding: 6,
          borderRadius: 99,
          backgroundColor: 'rgba(28,28,31,0.94)',
          borderWidth: 1,
          borderColor: 'rgba(255,255,255,0.08)',
          shadowColor: '#000',
          shadowOpacity: 0.35,
          shadowRadius: 30,
          shadowOffset: { width: 0, height: 10 },
          elevation: 16,
        }}
      >
        <Animated.View style={[{ position: 'absolute', left: 6, top: 6, width: SLOT, height: SLOT, borderRadius: SLOT / 2, overflow: 'hidden' }, disc]}>
          <LinearGradient colors={['#FF4A3D', '#A30E14']} style={{ flex: 1 }} />
        </Animated.View>
        {state.routes.map((r, i) => {
          const focused = state.index === i;
          return (
            <Press
              key={r.key}
              hapticKind="select"
              scaleTo={0.88}
              onPress={() => {
                if (!focused) navigateToTab(r.key);
              }}
            >
              <View style={{ width: SLOT, height: SLOT, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name={ICONS[r.name] ?? 'home'} size={22} color={focused ? '#fff' : 'rgba(255,255,255,0.55)'} />
              </View>
            </Press>
          );
        })}
      </View>
    </Animated.View>
  );
}
