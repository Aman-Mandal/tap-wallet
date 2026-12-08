import React, { useEffect, useState } from 'react';
import { Linking, Share, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import QRCode from 'react-native-qrcode-svg';
import Animated, { FadeInDown, ZoomIn, useAnimatedStyle, useSharedValue, withRepeat, withTiming, Easing, FadeIn, FadeOut } from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Body, Chip, Coin, TopBar } from '@/components/Bits';
import { toast } from '@/components/Toast';
import { humanError } from '@/chain/rpc';
import { USDC_FAUCET_URL } from '@/chain/config';
import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { useWallet } from '@/lib/store';
import { colors, compact } from '@/lib/theme';

const HALO = compact ? 236 : 300;
const QR = compact ? 160 : 200;
import { shortAddr } from '@/lib/format';
import { haptic } from '@/lib/haptics';
import { rise, pop, popSmall } from '@/lib/motion';

/** The only address the user ever sees: the vault. */
export default function Receive() {
  const w = useWallet();
  const WALLET_ADDRESS = w.walletAddress;
  const [funding, setFunding] = useState(false);
  const getSol = async () => {
    setFunding(true);
    try {
      await w.airdropToWallet();
      toast.success('1 test SOL arrived');
    } catch (e) {
      toast.error(humanError(e));
    } finally {
      setFunding(false);
    }
  };
  const [copied, setCopied] = useState(false);
  const spin = useSharedValue(0);
  useEffect(() => {
    spin.value = withRepeat(withTiming(360, { duration: 9000, easing: Easing.linear }), -1, false);
  }, []);
  const halo = useAnimatedStyle(() => ({ transform: [{ rotate: `${spin.value}deg` }] }));
  const copy = async () => {
    await Clipboard.setStringAsync(WALLET_ADDRESS);
    haptic.success();
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  return (
    <Screen gradient="send" locations={[0, 0.3, 0.55, 0.75, 1]} glows={[{ x: 200, y: 300, size: 460, color: '#E5262E', opacity: 0.5 }]}>
      <TopBar title="Receive" />
      <Body pad={0} footerPad={0} footer={<>
      <View style={{ paddingHorizontal: 20, flexDirection: 'row', gap: 12 }}>
        <Button style={{ flex: 1 }} label="Copy" kind="ghost" icon="copy" onPress={copy} />
        <Button style={{ flex: 1 }} label="Share" icon="share" onPress={() => Share.share({ message: WALLET_ADDRESS })} />
      </View>
      </>}>
      <View style={{ alignItems: 'center', marginTop: 20 }}>
        <View style={{ width: HALO, height: HALO, alignItems: 'center', justifyContent: 'center' }}>
          <Animated.View style={[{ position: 'absolute', width: HALO, height: HALO, borderRadius: HALO / 2, borderWidth: 2, borderColor: 'rgba(255,210,196,0.35)', borderStyle: 'dashed' }, halo]} />
          <Animated.View entering={pop()} style={{ padding: 18, borderRadius: 32, backgroundColor: '#fff', shadowColor: colors.coral, shadowOpacity: 0.6, shadowRadius: 40, elevation: 18 }}>
            <QRCode value={`solana:${WALLET_ADDRESS}`} size={QR} color="#151518" backgroundColor="#fff" ecl="M" />
            <View style={{ position: 'absolute', top: 18 + QR / 2 - 22, left: 18 + QR / 2 - 22, width: 44, height: 44, borderRadius: 14, backgroundColor: colors.crimson, alignItems: 'center', justifyContent: 'center', borderWidth: 3, borderColor: '#fff' }}>
              <T v="bodyMedium" style={{ fontFamily: 'Onest_600SemiBold' }}>
                t.
              </T>
            </View>
          </Animated.View>
        </View>
      </View>
      <Animated.View entering={rise(200)} style={{ alignItems: 'center', gap: 6, marginTop: 18 }}>
        <T v="label" color={colors.w55}>
          Your wallet address
        </T>
        <Press onPress={copy} hapticKind="none">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 18, paddingVertical: 10, borderRadius: 99, backgroundColor: 'rgba(255,255,255,0.1)' }}>
            <T v="title17" style={{ fontVariant: ['tabular-nums'] }}>
              {shortAddr(WALLET_ADDRESS)}
            </T>
            {copied ? (
              <Animated.View entering={popSmall()} exiting={FadeOut}>
                <Icon name="check" size={18} color={colors.green} strokeWidth={2.4} />
              </Animated.View>
            ) : (
              <Animated.View entering={FadeIn}>
                <Icon name="copy" size={18} color={colors.w80} />
              </Animated.View>
            )}
          </View>
        </Press>
        <T v="caption" color={copied ? colors.green : colors.w55}>
          {copied ? 'Copied' : 'Tap to copy'}
        </T>
      </Animated.View>
      <Animated.View entering={rise(300)} style={{ marginHorizontal: 20, marginTop: 22, padding: 14, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.06)', flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ flexDirection: 'row' }}>
          {w.tokens.map((t, i) => (
            <View key={t.symbol} style={{ marginLeft: i ? -10 : 0, borderWidth: 2, borderColor: '#2a0a0c', borderRadius: 20 }}>
              <Coin t={t} size={30} />
            </View>
          ))}
        </View>
        <T v="caption" color={colors.w80} style={{ flex: 1 }}>
          Solana devnet: test SOL, test USDC and any devnet token. Don’t send real money here.
        </T>
      </Animated.View>
      <Animated.View entering={rise(380)} style={{ marginHorizontal: 20, marginTop: 10, flexDirection: 'row', gap: 8, justifyContent: 'center' }}>
        <Chip label={funding ? 'Requesting…' : 'Get 1 test SOL'} icon="sparkle" onPress={funding ? undefined : getSol} />
        <Chip label="Test USDC faucet" icon="link" onPress={() => Linking.openURL(USDC_FAUCET_URL)} />
      </Animated.View>
      </Body>
    </Screen>
  );
}
