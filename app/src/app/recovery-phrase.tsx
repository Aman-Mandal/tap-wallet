import React, { useEffect, useState } from 'react';
import { AppState, Platform, Pressable, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import * as LocalAuthentication from 'expo-local-authentication';
import * as ScreenCapture from 'expo-screen-capture';
import type { PublicKey } from '@solana/web3.js';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Body, Chip, TopBar } from '@/components/Bits';
import { Icon } from '@/components/Icon';
import { newRecoveryPhrase, WORDS } from '@/chain/recovery';
import { useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { haptic } from '@/lib/haptics';
import { rise } from '@/lib/motion';

/**
 * Create a recovery phrase (12 words). Rules (docs/security.md, "Recovery phrase"): made here from the system RNG, shown once
 * after a biometric check, revealed only by holding ~1.5 s (then stays until Hide / leaving / app in background), screenshots / recording blocked and hidden in the app switcher, no copy
 * button, never stored or sent. After the user confirms 3 words only the PUBLIC key is kept:
 *  - mode=onboarding: in memory until the wallet is created with it (set instantly at creation);
 *  - mode=new: an existing wallet sets it with phone + a card tap (SetBackup, active after recovery_delay: 24 h for new wallets).
 */
const HOLD_MS = 1500;

export default function RecoveryPhrase() {
  const { mode = 'new' } = useLocalSearchParams<{ mode?: 'onboarding' | 'new' }>();
  const w = useWallet();
  const [step, setStep] = useState<'intro' | 'show' | 'confirm'>('intro');
  const [phrase, setPhrase] = useState<{ words: string[]; publicKey: PublicKey } | null>(null);
  const [shown, setShown] = useState(false);
  const [written, setWritten] = useState(false);
  const [quiz, setQuiz] = useState<{ i: number; opts: string[] }[]>([]);
  const [picked, setPicked] = useState<Record<number, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const hold = useSharedValue(0);
  const holdSt = useAnimatedStyle(() => ({ width: `${hold.value * 100}%` }));

  // Words hide as soon as the app leaves the foreground (app switcher, notification shade, lock).
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'active') setShown(false);
    });
    return () => sub.remove();
  }, []);

  ScreenCapture.usePreventScreenCapture('recovery-phrase');
  useEffect(() => {
    if (Platform.OS === 'ios') ScreenCapture.enableAppSwitcherProtectionAsync(0.9).catch(() => {});
    return () => {
      if (Platform.OS === 'ios') ScreenCapture.disableAppSwitcherProtectionAsync().catch(() => {});
    };
  }, []);

  // 3 positions to confirm, each with 4 options (the right word + 3 random ones): no keyboard involved. New positions
  // and no answers every time the check is opened, so going back to look at the words doesn't carry answers over.
  const openCheck = () => {
    if (!phrase) return;
    const idx = [...Array(12).keys()].sort(() => Math.random() - 0.5).slice(0, 3).sort((a, b) => a - b);
    setQuiz(
      idx.map((i) => {
        const opts = new Set([phrase.words[i]]);
        while (opts.size < 4) opts.add(WORDS[Math.floor(Math.random() * WORDS.length)]);
        return { i, opts: [...opts].sort(() => Math.random() - 0.5) };
      }),
    );
    setPicked({});
    setErr(null);
    setShown(false);
    setStep('confirm');
  };
  const backToWords = () => {
    setQuiz([]);
    setPicked({});
    setErr(null);
    setStep('show');
  };

  const begin = async () => {
    setErr(null);
    const level = await LocalAuthentication.getEnrolledLevelAsync().catch(() => LocalAuthentication.SecurityLevel.NONE);
    if (level !== LocalAuthentication.SecurityLevel.NONE) {
      const r = await LocalAuthentication.authenticateAsync({ promptMessage: 'Show recovery phrase', fallbackLabel: 'Use passcode' });
      if (!r.success) return setErr('Unlock with your fingerprint, face or passcode to see the phrase.');
    }
    setPhrase(newRecoveryPhrase());
    setShown(false);
    setWritten(false);
    setStep('show');
  };

  const finish = () => {
    if (!phrase) return;
    if (quiz.some((q) => picked[q.i] !== phrase.words[q.i])) {
      haptic.error();
      setErr('Some words don’t match. Check your paper and try again.');
      setPicked({});
      return;
    }
    const key = phrase.publicKey;
    setPhrase(null); // drop the words: from here on only the public key exists in the app
    setQuiz([]);
    setPicked({});
    haptic.success();
    if (mode === 'onboarding') {
      w.setPendingRecovery(key);
      router.replace('/onboarding/card');
    } else {
      router.replace({ pathname: '/confirm-tap', params: { purpose: 'set-recovery', key: key.toBase58() } });
    }
  };

  const skip = () => {
    w.setPendingRecovery(null);
    router.replace('/onboarding/card');
  };

  if (step === 'intro')
    return (
      <Screen gradient="night" glows={[{ x: 200, y: 200, size: 400, color: '#C4161C', opacity: 0.4 }]}>
        <TopBar title={mode === 'onboarding' ? undefined : 'Recovery phrase'} />
        <Body
          footer={
            <>
              <Button label="Show my recovery phrase" kind="accent" icon="key" onPress={begin} />
              {mode === 'onboarding' && <Button label="Skip — I’ll add a second card instead" kind="ghost" showIcon={false} onPress={skip} />}
            </>
          }
        >
          <View style={{ gap: 10, marginTop: 20 }}>
            <Animated.View entering={rise(0)}>
              <Chip label="For emergencies only" icon="key" tone="amber" />
            </Animated.View>
            <Animated.View entering={rise(80)}>
              <T v="h1">Your recovery phrase</T>
            </Animated.View>
            <Animated.View entering={rise(150)}>
              <T v="body" color={colors.w64}>
                12 words that get you back in if you lose your card or this phone. They can’t send money on their own.
              </T>
            </Animated.View>
          </View>
          <View style={{ gap: 12, marginTop: 26 }}>
            {[
              ['eye', 'Write it on paper. Don’t photograph it or save it in notes or the cloud.'],
              ['lock', 'We never see it. It isn’t stored on this phone, so it can’t be shown again later.'],
              ['refresh', 'It works once: after a recovery, you make a new one.'],
              ['card', 'A second bank card is the easiest backup. You can have both.'],
            ].map(([icon, line], i) => (
              <Animated.View key={i} entering={rise(220 + i * 60)} style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
                <Icon name={icon as 'eye'} size={18} color={colors.coral} />
                <T v="body" color={colors.w64} style={{ flex: 1 }}>
                  {line}
                </T>
              </Animated.View>
            ))}
          </View>
          {err && (
            <T v="caption" color="#FFB3A8" style={{ marginTop: 16 }}>
              {err}
            </T>
          )}
        </Body>
      </Screen>
    );

  if (step === 'show' && phrase)
    return (
      <Screen gradient="night">
        <TopBar
          title="Write these down"
          onBack={() => {
            setShown(false);
            setStep('intro');
          }}
        />
        <Body footer={<Button label="I wrote them down" kind="accent" disabled={!written} onPress={openCheck} />}>
          <T v="body" color={colors.w64} style={{ marginTop: 6 }}>
            Hold the box for a second to show the words, then write them in order on paper. Screenshots are blocked here.
          </T>
          <Pressable
            delayLongPress={HOLD_MS}
            onPressIn={() => {
              if (shown) return;
              haptic.select();
              hold.set(withTiming(1, { duration: HOLD_MS, easing: Easing.linear }));
            }}
            onPressOut={() => {
              cancelAnimation(hold);
              hold.set(withTiming(0, { duration: 150 }));
            }}
            onLongPress={() => {
              if (shown) return;
              setShown(true);
              setWritten(true);
              haptic.success();
            }}
            style={{ marginTop: 18, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.06)', padding: 14 }}
          >
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {phrase.words.map((word, i) => (
                <View key={i} style={{ width: '31%', flexGrow: 1, flexDirection: 'row', gap: 6, alignItems: 'center', paddingVertical: 10, paddingHorizontal: 10, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.06)' }}>
                  <T v="caption" color={colors.w40}>
                    {i + 1}
                  </T>
                  <T v="bodyMedium" color={shown ? colors.white : 'transparent'} style={shown ? undefined : { backgroundColor: 'rgba(255,255,255,0.12)', borderRadius: 6 }}>
                    {shown ? word : '••••••'}
                  </T>
                </View>
              ))}
            </View>
            {shown ? (
              <Pressable onPress={() => setShown(false)} hitSlop={8} style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, marginTop: 12, paddingVertical: 4 }}>
                <Icon name="eye" size={14} color={colors.w80} />
                <T v="caption" color={colors.w80}>
                  Tap to hide
                </T>
              </Pressable>
            ) : (
              <View style={{ marginTop: 12, gap: 8, alignItems: 'center' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Icon name="eye" size={14} color={colors.w55} />
                  <T v="caption" color={colors.w55}>
                    Hold for a second to reveal
                  </T>
                </View>
                <View style={{ width: 120, height: 3, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.1)', overflow: 'hidden' }}>
                  <Animated.View style={[{ height: 3, backgroundColor: colors.coral }, holdSt]} />
                </View>
              </View>
            )}
          </Pressable>
        </Body>
      </Screen>
    );

  return (
    <Screen gradient="night">
      <TopBar title="Check your words" onBack={backToWords} />
      <Body footer={<Button label={mode === 'onboarding' ? 'Continue' : 'Continue to card tap'} kind="accent" disabled={quiz.some((q) => !picked[q.i])} onPress={finish} />}>
        <T v="body" color={colors.w64} style={{ marginTop: 6 }}>
          Pick the right word for each number, from your paper.
        </T>
        <View style={{ gap: 18, marginTop: 20 }}>
          {quiz.map((q) => (
            <View key={q.i} style={{ gap: 8 }}>
              <T v="label" color={colors.w55}>
                Word #{q.i + 1}
              </T>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {q.opts.map((o) => (
                  <Chip key={o} label={o} active={picked[q.i] === o} onPress={() => setPicked((p) => ({ ...p, [q.i]: o }))} />
                ))}
              </View>
            </View>
          ))}
        </View>
        {err && (
          <T v="caption" color="#FFB3A8" style={{ marginTop: 16 }}>
            {err}
          </T>
        )}
      </Body>
    </Screen>
  );
}
