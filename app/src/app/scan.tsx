import React, { useEffect, useRef, useState } from 'react';
import { Dimensions, Linking, View } from 'react-native';
import { router } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import Animated, { Easing, FadeIn, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withSpring, withTiming } from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button, IconButton } from '@/components/Button';
import { Avatar } from '@/components/Bits';
import { isAddress, useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { shortAddr } from '@/lib/format';
import { haptic } from '@/lib/haptics';
import { rise, pop } from '@/lib/motion';

const { width: SW } = Dimensions.get('window');
const BOX = SW - 96;

/** Parses a plain address or a Solana Pay link: solana:<address>?amount=1.5&spl-token=<mint>&message=… */
function parse(data: string) {
  const s = data.trim();
  if (isAddress(s)) return { address: s };
  const m = /^solana:([1-9A-HJ-NP-Za-km-z]{32,44})(\?.*)?$/.exec(s);
  if (!m || !isAddress(m[1])) return null;
  const q = new URLSearchParams((m[2] ?? '').slice(1));
  const amount = q.get('amount') ?? undefined;
  return { address: m[1], amount: amount && /^\d+(\.\d+)?$/.test(amount) ? amount : undefined, mint: q.get('spl-token') ?? undefined, message: q.get('message') ?? q.get('memo') ?? undefined };
}

/** QR scanner: real camera; accepts Solana addresses and Solana Pay links. */
export default function Scan() {
  const w = useWallet();
  const [perm, requestPerm] = useCameraPermissions();
  const [found, setFound] = useState<ReturnType<typeof parse>>(null);
  const [bad, setBad] = useState(false);
  const lock = useRef(false);
  const laser = useSharedValue(0);
  const corners = useSharedValue(1);
  useEffect(() => {
    laser.value = withRepeat(withTiming(1, { duration: 1600, easing: Easing.inOut(Easing.quad) }), -1, true);
    corners.value = withRepeat(withSequence(withTiming(0.94, { duration: 900 }), withTiming(1, { duration: 900 })), -1);
  }, [laser, corners]);
  useEffect(() => {
    if (perm && !perm.granted && perm.canAskAgain) requestPerm();
  }, [perm, requestPerm]);
  const laserSt = useAnimatedStyle(() => ({ transform: [{ translateY: laser.value * (BOX - 4) }], opacity: found ? 0 : 1 }));
  const boxSt = useAnimatedStyle(() => ({ transform: [{ scale: corners.value }] }));
  const ok = !!found;
  const corner = (pos: object, rot: string) => <View style={[{ position: 'absolute', width: 44, height: 44, borderColor: ok ? colors.green : bad ? '#FF8A73' : '#fff', borderTopWidth: 4, borderLeftWidth: 4, borderTopLeftRadius: 18, transform: [{ rotate: rot }] }, pos]} />;

  const onScan = (data: string) => {
    if (lock.current) return;
    const p = parse(data);
    if (!p) {
      if (!bad) haptic.warning();
      setBad(true);
      setTimeout(() => setBad(false), 1500);
      return;
    }
    lock.current = true;
    setFound(p);
    corners.set(withSpring(0.86));
    haptic.success();
  };

  const c = found ? w.contacts.find((x) => x.address === found.address) : undefined;
  const pay = () => {
    if (!found) return;
    if (found.address === w.walletAddress) {
      setFound(null);
      lock.current = false;
      return;
    }
    const id = w.addContact('', found.address);
    const tok = (found.mint && w.tokens.find((t) => t.id === found.mint)) || w.tokens.find((t) => t.amount > 0) || w.tokens[0];
    if (!tok) return;
    w.setDraft({ contactId: id, amount: found.amount ? parseFloat(found.amount) : 0, amountText: found.amount ?? '0', tokenId: tok.id, symbol: tok.symbol, note: found.message });
    router.replace('/send/amount');
  };
  const avatarFor = c ?? { initials: found?.address.slice(0, 2).toUpperCase() ?? '', hue: ['#9ED6FF', '#3D7BD9'] as [string, string] };

  return (
    <Screen gradient={['#050505', '#0B0B0D', '#050505']} glows={[{ x: SW / 2, y: 360, size: 360, color: ok ? '#3FBF7F' : '#C4161C', opacity: 0.25 }]}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, height: 56 }}>
        <IconButton icon="close" onPress={() => router.back()} />
        <T v="bodyMedium">Scan to pay</T>
        <View style={{ width: 40 }} />
      </View>
      <View style={{ alignItems: 'center', marginTop: 40 }}>
        <Animated.View style={[{ width: BOX, height: BOX }, boxSt]}>
          <View style={{ position: 'absolute', top: 10, left: 10, right: 10, bottom: 10, borderRadius: 24, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.03)' }}>
            {perm?.granted && !found && <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={({ data }) => onScan(data)} />}
          </View>
          {corner({ left: 0, top: 0 }, '0deg')}
          {corner({ right: 0, top: 0 }, '90deg')}
          {corner({ right: 0, bottom: 0 }, '180deg')}
          {corner({ left: 0, bottom: 0 }, '270deg')}
          {perm?.granted && (
            <Animated.View style={[{ position: 'absolute', left: 16, right: 16, height: 3 }, laserSt]}>
              <LinearGradient colors={['rgba(255,107,87,0)', '#FF6B57', 'rgba(255,107,87,0)']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ flex: 1, borderRadius: 2 }} />
            </Animated.View>
          )}
          {found && (
            <Animated.View entering={pop()} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
              <Avatar c={avatarFor} size={96} radius={30} border={3} />
            </Animated.View>
          )}
        </Animated.View>
      </View>
      <View style={{ alignItems: 'center', marginTop: 34, gap: 6, paddingHorizontal: 20 }}>
        {found ? (
          <Animated.View entering={rise()} style={{ alignItems: 'center', gap: 6 }}>
            <T v="title22">{found.address === w.walletAddress ? 'That’s your own wallet' : (c?.name ?? shortAddr(found.address))}</T>
            <T v="caption" color={colors.w55}>
              {shortAddr(found.address)}
              {found.amount ? ` · asks for ${found.amount}` : ''}
            </T>
          </Animated.View>
        ) : perm && !perm.granted ? (
          <Animated.View entering={FadeIn} style={{ alignItems: 'center', gap: 6 }}>
            <T v="title22">Camera access needed</T>
            <T v="caption" color={colors.w55} center>
              Allow the camera to scan wallet QR codes.
            </T>
          </Animated.View>
        ) : (
          <Animated.View entering={FadeIn} style={{ alignItems: 'center', gap: 6 }}>
            <T v="title22">{bad ? 'Not a Solana address' : 'Point at a wallet QR'}</T>
            <T v="caption" color={colors.w55}>
              Solana addresses and payment links
            </T>
          </Animated.View>
        )}
      </View>
      <View style={{ flex: 1 }} />
      <View style={{ paddingHorizontal: 20, gap: 10 }}>
        {found ? (
          <Animated.View entering={rise(150)} style={{ gap: 10 }}>
            {found.address !== w.walletAddress && <Button label={`Pay ${c?.name.split(' ')[0] ?? shortAddr(found.address)}`} kind="accent" onPress={pay} />}
            <Button
              label="Scan again"
              kind="ghost"
              showIcon={false}
              onPress={() => {
                setFound(null);
                lock.current = false;
              }}
            />
          </Animated.View>
        ) : perm && !perm.granted ? (
          <Button label={perm.canAskAgain ? 'Allow camera' : 'Open settings'} onPress={() => (perm.canAskAgain ? requestPerm() : Linking.openSettings())} />
        ) : null}
      </View>
    </Screen>
  );
}
