import React, { useEffect, useState } from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { Easing, interpolate, useAnimatedStyle, useSharedValue, withRepeat, withSpring, withTiming, Extrapolation, withSequence } from 'react-native-reanimated';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import { T } from './Text';
import { Icon } from './Icon';
import { haptic } from '@/lib/haptics';
import { gradients } from '@/lib/theme';

const THUMB = 60;
const PAD = 6;

/**
 * Slide to send: thumb follows the finger, the track fills with coral, haptic "tension" ticks every 20 %,
 * a lock click at the end, then `onComplete`. Releasing early springs back. Label shimmers while idle.
 */
export function SlideToSend({ label, onComplete, disabled }: { label: string; onComplete: () => void; disabled?: boolean }) {
  const [w, setW] = useState(0);
  const max = Math.max(1, w - THUMB - PAD * 2);
  const x = useSharedValue(0);
  const step = useSharedValue(0);
  const done = useSharedValue(0);
  const shimmer = useSharedValue(0);

  useEffect(() => {
    shimmer.value = withRepeat(withTiming(1, { duration: 2200, easing: Easing.inOut(Easing.quad) }), -1, false);
  }, []);

  const tick = () => haptic.select();
  const lock = () => {
    haptic.lock();
    onComplete();
  };

  const pan = usePanGesture({
    enabled: !disabled,
    minDistance: 2,
    onUpdate: (e) => {
      if (done.value) return;
      const v = Math.min(max, Math.max(0, e.translationX));
      x.value = v;
      const s = Math.floor((v / max) * 5);
      if (s !== step.value) {
        step.value = s;
        scheduleOnRN(tick);
      }
    },
    onDeactivate: () => {
      if (done.value) return;
      if (x.value > max * 0.86) {
        done.value = 1;
        x.value = withSpring(max, { damping: 20, stiffness: 300 });
        scheduleOnRN(lock);
      } else {
        x.value = withSpring(0, { damping: 15, stiffness: 160 });
        step.value = 0;
      }
    },
  });

  const thumbSt = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { scale: interpolate(x.value, [0, max], [1, 1.06]) }] }));
  const fillSt = useAnimatedStyle(() => ({ width: x.value + THUMB + PAD, opacity: interpolate(x.value, [0, 30], [0.0, 1], Extrapolation.CLAMP) }));
  const labelSt = useAnimatedStyle(() => ({ opacity: interpolate(x.value, [0, max * 0.5], [1, 0], Extrapolation.CLAMP) }));
  const shimmerSt = useAnimatedStyle(() => ({ transform: [{ translateX: interpolate(shimmer.value, [0, 1], [-80, w]) }] }));

  return (
    <View
      onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)}
      style={{ height: THUMB + PAD * 2, borderRadius: 40, backgroundColor: '#121214', borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', justifyContent: 'center', overflow: 'hidden' }}
    >
      <Animated.View style={[{ position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 40, overflow: 'hidden' }, fillSt]}>
        <LinearGradient colors={gradients.accent as unknown as [string, string]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ flex: 1 }} />
      </Animated.View>
      <Animated.View style={[{ position: 'absolute', left: THUMB + 20, right: 20, alignItems: 'center' }, labelSt]}>
        <T v="bodyMedium" color="rgba(255,255,255,0.64)">
          {label}
        </T>
        <Animated.View pointerEvents="none" style={[{ position: 'absolute', top: -10, bottom: -10, width: 70 }, shimmerSt]}>
          <LinearGradient colors={['rgba(18,18,20,0)', 'rgba(255,255,255,0.22)', 'rgba(18,18,20,0)']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ flex: 1 }} />
        </Animated.View>
      </Animated.View>
      <GestureDetector gesture={pan}>
        <Animated.View style={[{ position: 'absolute', left: PAD, width: THUMB, height: THUMB, borderRadius: THUMB / 2, overflow: 'hidden' }, thumbSt]}>
          <LinearGradient colors={['#FF8A73', '#E5262E']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="arrow" size={24} />
          </LinearGradient>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

/** Horizontal shake for invalid input (amount over balance, etc.). */
export function useShake() {
  const s = useSharedValue(0);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: s.value }] }));
  const shake = () => {
    s.set(withSequence(withTiming(-10, { duration: 50 }), withTiming(10, { duration: 50 }), withTiming(-6, { duration: 50 }), withTiming(6, { duration: 50 }), withTiming(0, { duration: 50 })));
  };
  return { style, shake };
}
