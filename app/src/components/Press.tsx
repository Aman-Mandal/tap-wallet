import React from 'react';
import { Pressable, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { haptic } from '@/lib/haptics';

const APressable = Animated.createAnimatedComponent(Pressable);

/** Pressable that springs down on touch and fires a haptic. */
export function Press({
  style,
  scaleTo = 0.96,
  hapticKind = 'tap',
  onPressIn,
  onPressOut,
  onPress,
  children,
  ...p
}: Omit<PressableProps, 'style' | 'children'> & {
  style?: StyleProp<ViewStyle>;
  scaleTo?: number;
  hapticKind?: keyof typeof haptic | 'none';
  children?: React.ReactNode;
}) {
  const s = useSharedValue(1);
  const st = useAnimatedStyle(() => ({ transform: [{ scale: s.value }] }));
  return (
    <APressable
      {...p}
      onPressIn={(e) => {
        s.set(withSpring(scaleTo, { damping: 18, stiffness: 420 }));
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        s.set(withSpring(1, { damping: 12, stiffness: 260 }));
        onPressOut?.(e);
      }}
      onPress={(e) => {
        if (hapticKind !== 'none') (haptic[hapticKind] as () => void)();
        onPress?.(e);
      }}
      style={[style, st]}
    >
      {children}
    </APressable>
  );
}
