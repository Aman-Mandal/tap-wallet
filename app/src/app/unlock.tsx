import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import * as LocalAuthentication from 'expo-local-authentication';
import Animated, { Easing, FadeIn, useAnimatedStyle, useSharedValue, withRepeat, withTiming, withSequence, ZoomIn } from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { useWallet } from '@/lib/store';
import { haptic } from '@/lib/haptics';
import { colors } from '@/lib/theme';
import { pop } from '@/lib/motion';

/**
 * Biometric once per session (decided 2026-11-14). Uses the device passcode when there is no biometric enrolled; if the
 * phone has no lock at all it opens directly (the key is still in the secure store, readable only while unlocked).
 */
export default function Unlock() {
  const w = useWallet();
  const [ok, setOk] = useState(false);
  const pulse = useSharedValue(0);
  useEffect(() => {
    pulse.value = withRepeat(withSequence(withTiming(1, { duration: 900, easing: Easing.out(Easing.quad) }), withTiming(0, { duration: 900 })), -1);
    const t = setTimeout(auth, 500);
    return () => clearTimeout(t);
  }, []);
  const ring = useAnimatedStyle(() => ({ opacity: 0.2 + pulse.value * 0.5, transform: [{ scale: 1 + pulse.value * 0.15 }] }));

  async function auth() {
    let passed = true;
    try {
      const level = await LocalAuthentication.getEnrolledLevelAsync();
      if (level !== LocalAuthentication.SecurityLevel.NONE) passed = (await LocalAuthentication.authenticateAsync({ promptMessage: 'Unlock tap.', fallbackLabel: 'Use passcode' })).success;
    } catch {
      passed = false;
    }
    if (!passed) {
      haptic.error();
      return;
    }
    haptic.success();
    setOk(true);
    w.unlock();
    setTimeout(() => router.replace('/(tabs)'), 650);
  }

  return (
    <Screen gradient="welcome" locations={[0, 0.4, 0.8, 1]} glows={[{ x: 200, y: 380, size: 460, color: '#E5262E', opacity: 0.5 }]}>
      <Animated.View entering={FadeIn.duration(500)} style={{ paddingHorizontal: 20, paddingTop: 12 }}>
        <T v="title22" style={{ fontSize: 28, lineHeight: 34, fontFamily: 'Onest_600SemiBold' }}>
          tap.
        </T>
      </Animated.View>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 26 }}>
        <Press onPress={auth} hapticKind="tap" scaleTo={0.92}>
          <View style={{ width: 140, height: 140, alignItems: 'center', justifyContent: 'center' }}>
            <Animated.View style={[{ position: 'absolute', width: 140, height: 140, borderRadius: 70, borderWidth: 2, borderColor: colors.blush }, ring]} />
            <View style={{ width: 104, height: 104, borderRadius: 52, backgroundColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center' }}>
              {ok ? (
                <Animated.View entering={pop()}>
                  <Icon name="check" size={48} strokeWidth={2} />
                </Animated.View>
              ) : (
                <Icon name="fingerprint" size={52} strokeWidth={1.4} />
              )}
            </View>
          </View>
        </Press>
        <View style={{ alignItems: 'center', gap: 6 }}>
          <T v="h1" center>{ok ? 'Welcome back' : 'Unlock your wallet'}</T>
          <T v="body" color={colors.w64} center>
            One unlock covers this session.{'\n'}It ends when you lock your phone.
          </T>
        </View>
      </View>
      <View style={{ paddingHorizontal: 20 }}>
        <Button label="Unlock" kind="ghost" showIcon={false} onPress={auth} />
      </View>
    </Screen>
  );
}
