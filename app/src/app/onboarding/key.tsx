import React, { useState } from 'react';
import { View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import Animated, { FadeIn } from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Body, Row, TopBar } from '@/components/Bits';
import { IllShield } from '@/components/Illustrations';
import { WordReveal } from '@/components/Reveal';
import { colors, compact } from '@/lib/theme';
import { haptic } from '@/lib/haptics';
import { rise } from '@/lib/motion';
import { useWallet } from '@/lib/store';
import { humanError } from '@/chain/rpc';
import { walletAppAvailable } from '@/chain/keys';
import { shortAddr } from '@/lib/format';

/**
 * Who holds this phone's key (factor 1; the bank card is factor 2). Default: a Mobile Wallet Adapter wallet: Seed Vault
 * on Seeker (secure hardware) or the wallet app the user already has. Or a key created and kept by this app.
 * `next=restore` continues to lost-phone recovery instead of creating a wallet.
 */
export default function PhoneKey() {
  const w = useWallet();
  const { next } = useLocalSearchParams<{ next?: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState<string | null>(null);
  const go = () => (next === 'restore' ? router.replace('/restore') : router.replace('/onboarding/create'));

  const useWalletApp = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const a = await w.connectWallet();
      haptic.success();
      setConnected(`${a.label ?? 'Wallet'} · ${shortAddr(a.address)}`);
      setTimeout(go, 700);
    } catch (e) {
      haptic.error();
      const msg = String((e as Error)?.message ?? e);
      setError(/no.*wallet|not found|ActivityNotFound|NO_INSTALLED/i.test(msg) ? 'No wallet app found on this phone. Install one (or use Seed Vault on Seeker), or let tap keep the key.' : humanError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen gradient="dark" glows={[{ x: 200, y: 160, size: 400, color: '#E5262E', opacity: 0.45 }]}>
      <TopBar />
      <Body>
        <View style={{ alignItems: 'center' }}>
          <IllShield size={compact ? 140 : 190} icon="key" />
        </View>
        <View style={{ gap: 8, marginTop: 6 }}>
          <WordReveal text="Two keys, both yours" v="h1" />
          <T v="body" color={colors.w64}>
            Every payment needs this phone’s key and a tap of your bank card. Choose who keeps the phone’s key.
          </T>
        </View>
        <Animated.View entering={rise(120)} style={{ gap: 10, marginTop: 18 }}>
          {walletAppAvailable ? (
            <Row
              icon="shield"
              title="Seed Vault or my wallet app"
              subtitle={connected ?? (busy ? 'Waiting for your wallet…' : 'Recommended. Seeker’s secure hardware, or Phantom / Solflare')}
              onPress={useWalletApp}
            />
          ) : (
            <Row icon="shield" title="Seed Vault or my wallet app" subtitle="Needs the tap Android app (not available here)" />
          )}
          <Row icon="key" title="Let tap keep it" subtitle="A new key stored in this phone’s secure storage" onPress={busy ? undefined : go} />
        </Animated.View>
        {error && (
          <Animated.View entering={FadeIn.duration(300)} style={{ marginTop: 14 }}>
            <T v="caption" color="#FFB3A8">
              {error}
            </T>
          </Animated.View>
        )}
      </Body>
    </Screen>
  );
}
