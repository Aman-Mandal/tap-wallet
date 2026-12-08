import React, { useEffect } from 'react';
import { Pressable, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { haptic } from '@/lib/haptics';

/** Figma Toggle: coral gradient when on; knob springs with a slight stretch. */
export function Toggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  const p = useSharedValue(value ? 1 : 0);
  const press = useSharedValue(0);
  useEffect(() => {
    p.value = withSpring(value ? 1 : 0, { damping: 15, stiffness: 220 });
  }, [value]);
  const knob = useAnimatedStyle(() => ({ width: 22 + press.value * 6, transform: [{ translateX: interpolate(p.value, [0, 1], [3, 23 - press.value * 6]) }] }));
  const on = useAnimatedStyle(() => ({ opacity: p.value }));
  return (
    <Pressable
      onPressIn={() => (press.value = withTiming(1, { duration: 120 }))}
      onPressOut={() => (press.value = withTiming(0, { duration: 160 }))}
      onPress={() => {
        haptic.toggle(!value);
        onChange(!value);
      }}
    >
      <View style={{ width: 48, height: 28, borderRadius: 14, backgroundColor: 'rgba(255,255,255,0.16)', justifyContent: 'center', overflow: 'hidden' }}>
        <Animated.View style={[{ position: 'absolute', inset: 0 } as any, on]}>
          <LinearGradient colors={['#FF8A73', '#D9161F']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ flex: 1 }} />
        </Animated.View>
        <Animated.View style={[{ height: 22, borderRadius: 11, backgroundColor: '#fff', shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 4, elevation: 3 }, knob]} />
      </View>
    </Pressable>
  );
}
