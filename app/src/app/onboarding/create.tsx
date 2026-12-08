import React, { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import Animated, { FadeIn, FadeInDown, ZoomIn, useAnimatedStyle, useSharedValue, withRepeat, withTiming, Easing } from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Body, TopBar } from '@/components/Bits';
import { Icon } from '@/components/Icon';
import { IllShield } from '@/components/Illustrations';
import { WordReveal } from '@/components/Reveal';
import { colors, compact } from '@/lib/theme';
import { haptic } from '@/lib/haptics';
import { rise, pop } from '@/lib/motion';
import { Linking } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useWallet } from '@/lib/store';
import { humanError } from '@/chain/rpc';
import { FAUCET_URL } from '@/chain/config';
import { toast } from '@/components/Toast';

const STEPS_BUILTIN = ['Creating this phone’s key', 'Storing it in secure storage', 'Getting test SOL for network fees', 'Ready for your bank card'];
const STEPS_WALLET = ['Using the key in your wallet', 'Nothing secret stored in tap', 'Getting test SOL for network fees', 'Ready for your bank card'];

function Spinner() {
  const r = useSharedValue(0);
  useEffect(() => {
    r.value = withRepeat(withTiming(360, { duration: 800, easing: Easing.linear }), -1, false);
  }, []);
  const st = useAnimatedStyle(() => ({ transform: [{ rotate: `${r.value}deg` }] }));
  return <Animated.View style={[{ width: 22, height: 22, borderRadius: 11, borderWidth: 2.5, borderColor: 'rgba(255,255,255,0.15)', borderTopColor: colors.coralSoft }, st]} />;
}

/**
 * Step 1 of account creation (real): the phone key is generated and kept in the OS secure store, then the devnet faucet
 * funds it for network fees. The wallet itself is created in the next step together with the first card (one tx).
 */
export default function Create() {
  const w = useWallet();
  const STEPS = w.phoneHolder?.kind === 'wallet' ? STEPS_WALLET : STEPS_BUILTIN;
  const [done, setDone] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [feeAddr, setFeeAddr] = useState<string | null>(null);
  const run = async () => {
    setError(null);
    setDone(0);
    try {
      await new Promise((r) => setTimeout(r, 500));
      haptic.tick();
      setDone(1);
      const p = w.preparePhone();
      await new Promise((r) => setTimeout(r, 450));
      haptic.tick();
      setDone(2);
      await p.then((a) => setFeeAddr(a));
      haptic.tick();
      setDone(4);
      haptic.success();
    } catch (e) {
      setError(humanError(e));
      haptic.error();
      // The key exists by now (only the faucet failed): show its address so it can be funded by hand.
      w.phoneAddress().then(setFeeAddr).catch(() => {});
    }
  };
  const copyAddr = async () => {
    if (!feeAddr) return;
    await Clipboard.setStringAsync(feeAddr);
    haptic.tick();
    toast.info('Address copied');
  };
  useEffect(() => {
    // One wallet per phone: if it already exists, onboarding continues at the backup step instead of starting over.
    if (w.hasWallet) {
      router.replace('/onboarding/backup');
      return;
    }
    const t = setTimeout(run, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const finished = done >= STEPS.length;

  return (
    <Screen gradient="send" locations={[0, 0.3, 0.55, 0.75, 1]} glows={[{ x: 200, y: 200, size: 420, color: '#E5262E', opacity: 0.5 }]}>
      <TopBar />
      <Body pad={0} footerPad={0} footer={<>
      {finished && (
        <Animated.View entering={FadeIn.duration(400)} style={{ paddingHorizontal: 20, paddingBottom: 8 }}>
          <Button label="Continue" kind="accent" icon="key" onPress={() => router.push({ pathname: '/recovery-phrase', params: { mode: 'onboarding' } })} />
        </Animated.View>
      )}
      {error && (
        <Animated.View entering={FadeIn.duration(300)} style={{ paddingHorizontal: 20, paddingBottom: 8, gap: 10 }}>
          <Button label="Try again" icon="refresh" onPress={run} />
          {feeAddr ? (
            <Button
              label="Copy address and open faucet"
              kind="ghost"
              icon="link"
              onPress={async () => {
                await copyAddr();
                Linking.openURL(FAUCET_URL);
              }}
            />
          ) : null}
        </Animated.View>
      )}
      </>}>
      <View style={{ alignItems: 'center', marginTop: 10 }}>
        <IllShield size={compact ? 160 : 220} icon={finished ? 'shield' : 'lock'} />
      </View>
      <View style={{ paddingHorizontal: 20, gap: 8 }}>
        <WordReveal text={error ? 'Almost there' : finished ? 'This phone is ready' : 'Setting things up'} v="h1" key={String(finished) + String(!!error)} />
        <T v="body" color={error ? '#FFB3A8' : colors.w64}>
          {error ?? (finished ? 'Next, add your bank card. It will approve every payment.' : 'This takes a few seconds. No paperwork.')}
        </T>
        {error && feeAddr ? (
          <Animated.View entering={FadeIn.duration(300)} style={{ marginTop: 8, gap: 6 }}>
            <T v="caption" color={colors.w64}>
              Send at least 0.05 test SOL (devnet) to this address, then tap Try again.
            </T>
            <Pressable onPress={copyAddr} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: 14, paddingVertical: 12, paddingHorizontal: 14 }}>
              <T v="caption" color={colors.white} style={{ flex: 1 }} selectable>
                {feeAddr}
              </T>
              <Icon name="copy" size={18} color={colors.white} />
            </Pressable>
          </Animated.View>
        ) : null}
      </View>
      <View style={{ paddingHorizontal: 20, marginTop: 26, gap: 14 }}>
        {STEPS.map((s, i) => (
          <Animated.View key={s} entering={rise(200 + i * 90)} style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <View style={{ width: 28, alignItems: 'center' }}>
              {i < done ? (
                <Animated.View entering={pop()} style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: colors.coral, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name="check" size={14} strokeWidth={2.6} />
                </Animated.View>
              ) : i === done && error ? (
                <Icon name="close" size={16} color="#FF8A73" />
              ) : i === done ? (
                <Spinner />
              ) : (
                <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: 'rgba(255,255,255,0.2)' }} />
              )}
            </View>
            <T v="bodyMedium" color={i <= done ? colors.white : colors.w40}>
              {s}
            </T>
          </Animated.View>
        ))}
      </View>
      </Body>
    </Screen>
  );
}
