import '@/chain/polyfills';
import React, { useEffect } from 'react';
import { View } from 'react-native';
import { Stack, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useFonts, Onest_400Regular, Onest_500Medium, Onest_600SemiBold } from '@expo-google-fonts/onest';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { WalletProvider } from '@/lib/store';
import { ToastHost } from '@/components/Toast';
import { colors } from '@/lib/theme';
import { setScreen } from '@/lib/telemetry';

SplashScreen.preventAutoHideAsync().catch(() => {});

export default function RootLayout() {
  const [loaded] = useFonts({ Onest_400Regular, Onest_500Medium, Onest_600SemiBold });
  // Route templates only (e.g. "tx/[id]"), never the params (addresses, amounts).
  const segments = useSegments();
  const route = segments.join('/') || 'index';
  useEffect(() => setScreen(route), [route]);
  useEffect(() => {
    if (loaded) SplashScreen.hideAsync().catch(() => {});
  }, [loaded]);
  if (!loaded) return <View style={{ flex: 1, backgroundColor: colors.bgBase }} />;

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.bgBase }}>
      <SafeAreaProvider>
        <WalletProvider>
          {/* Every pushed screen slides up from the bottom (like Scan) and can be swiped down to go back. */}
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bgBase }, animation: 'slide_from_bottom', gestureDirection: 'vertical', animationDuration: 380 }}>
            <Stack.Screen name="index" options={{ animation: 'none' }} />
            <Stack.Screen name="welcome" options={{ animation: 'fade' }} />
            <Stack.Screen name="unlock" options={{ animation: 'fade' }} />
            <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
            <Stack.Screen name="send/tap" options={{ gestureEnabled: false }} />
            <Stack.Screen name="swap/tap" options={{ gestureEnabled: false }} />
            <Stack.Screen name="restore/wait" options={{ gestureEnabled: false, animation: 'fade' }} />
            <Stack.Screen name="removed" options={{ gestureEnabled: false, animation: 'fade' }} />
            {/* dragging tilts the card here, so no swipe-to-close */}
            <Stack.Screen name="card/[id]" options={{ gestureEnabled: false }} />
            <Stack.Screen name="onboarding/card" options={{ gestureEnabled: false }} />
            <Stack.Screen name="card/add" options={{ gestureEnabled: false }} />
            <Stack.Screen name="confirm-tap" options={{ gestureEnabled: false }} />
          </Stack>
          <ToastHost />
        </WalletProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
