import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Dimensions, Linking, View } from 'react-native';
import { router } from 'expo-router';
import Animated, { FadeIn, FadeOut, useAnimatedStyle, useSharedValue, withTiming, Easing } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Glow, Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button, IconButton } from '@/components/Button';
import { Coin } from '@/components/Bits';
import { Press } from '@/components/Press';
import { Icon } from '@/components/Icon';
import { TapScene } from '@/components/TapScene';
import { Burst, Curtain, Sparkle } from '@/components/Effects';
import { useSignTap } from '@/lib/useCardTap';
import { humanError } from '@/chain/rpc';
import { explorerTx } from '@/chain/config';
import type { Prepared } from '@/chain/vault';
import type { Quote } from '@/chain/swap';
import { useWallet } from '@/lib/store';
import { colors, compact } from '@/lib/theme';
import { fromRaw, num } from '@/lib/format';
import { haptic } from '@/lib/haptics';
import { fade, pop, rise } from '@/lib/motion';
import type { Token } from '@/lib/mock';

const { width: SW, height: SH } = Dimensions.get('window');

/**
 * Swap ceremony: (1) the phone re-quotes and proposes the vault transaction (wrap → swap → unwrap, with the minimum
 * output fixed in it), (2) the card signs a challenge bound to exactly that transaction, (3) card-vault verifies and
 * votes, Squads executes. Same as a send; only the inner instructions differ.
 */
export default function SwapTap() {
  const w = useWallet();
  const d = w.swapDraft;
  const card = w.activeCards.find((c) => c.status === 'active') ?? w.activeCards[0];
  const [stage, setStage] = useState<'tap' | 'out' | 'done'>('tap');
  const [prep, setPrep] = useState<{ p: Prepared; q: Quote } | null>(null);
  const [prepErr, setPrepErr] = useState<string | null>(null);
  const [result, setResult] = useState<{ sig?: string; error?: string; pending: boolean }>({ pending: true });
  const fadeV = useSharedValue(1);
  const preparing = useRef(false);

  const prepare = async () => {
    if (!d || preparing.current) return;
    preparing.current = true;
    setPrepErr(null);
    setPrep(null);
    try {
      setPrep(await w.prepareSwap(d.quote));
    } catch (e) {
      setPrepErr(humanError(e));
      haptic.error();
    } finally {
      preparing.current = false;
    }
  };
  useEffect(() => {
    const t = setTimeout(prepare, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tIn = w.swapTokens.find((t) => t.id === d?.quote.input.id);
  const tOut = w.swapTokens.find((t) => t.id === d?.quote.output.id);
  const q = prep?.q ?? d?.quote;
  const inStr = d && tIn ? `${d.inText} ${tIn.symbol}` : '';
  const outStr = q && tOut ? `${num(fromRaw(q.outRaw, tOut.decimals))} ${tOut.symbol}` : '';

  const tap = useSignTap({
    challenge: prep?.p.challenge ?? null,
    cards: w.tapCards,
    locked: prep?.p.locked ?? false,
    country: w.tapPlan.country,
    onTap: async (r) => {
      if (!prep || !tIn || !tOut) return;
      setResult({ pending: true });
      setTimeout(() => {
        fadeV.set(withTiming(0, { duration: 380, easing: Easing.in(Easing.quad) }));
        setStage('out');
      }, 450);
      try {
        const sig = await w.approveSwap(prep.p, r, prep.q, { in: inStr, out: outStr });
        setResult({ sig, pending: false });
      } catch (e) {
        setResult({ error: humanError(e), pending: false });
      }
    },
  });
  const sceneSt = useAnimatedStyle(() => ({ opacity: fadeV.value, transform: [{ scale: 0.9 + fadeV.value * 0.1 }] }));

  if (!d || !tIn || !tOut) return null;

  if (stage !== 'tap') {
    return (
      <Result
        result={result}
        tIn={tIn}
        tOut={tOut}
        inStr={inStr}
        outStr={outStr}
        cardName={w.card(card?.id)?.nickname ?? 'your card'}
        stage={stage}
        onDone={() => setStage('done')}
        onRetry={() => {
          fadeV.set(1);
          setStage('tap');
          tap.retry();
          prepare();
        }}
      />
    );
  }

  const ready = !!prep;
  const phase = tap.phase;
  const title = prepErr
    ? 'Couldn’t start the swap'
    : tap.method === 'none'
      ? 'This card needs NFC'
      : phase === 'error'
        ? 'Card not read'
        : phase === 'reading'
          ? 'Approving…'
          : phase === 'read'
            ? 'Card read'
            : !ready
              ? 'Getting ready…'
              : tap.method === 'test'
                ? 'Tap to approve\nwith your test card'
                : 'Hold your card to the\nback of your phone';
  const sub = prepErr
    ? prepErr
    : tap.method === 'none'
      ? 'Real bank cards can only be read by the Android app with NFC.'
      : phase === 'error'
        ? tap.error ?? 'Hold it still and try again'
        : phase === 'reading'
          ? 'Keep it still for a second'
          : phase === 'read'
            ? 'You can remove it now'
            : !ready
              ? 'Getting the latest price and preparing your swap'
              : tap.method === 'test'
                ? 'Test card (devnet) · tap the phone'
                : card
                  ? `${card.nickname} or any of your cards`
                  : '';

  return (
    <Screen gradient="night" glows={[{ x: SW / 2, y: SH * 0.4, size: 380, color: '#8C6BFF', opacity: 0.4 }]}>
      <Animated.View style={[{ flex: 1 }, sceneSt]}>
        <Animated.View entering={rise()} style={{ alignSelf: 'center', marginTop: 12, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 10, paddingRight: 16, paddingVertical: 10, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.06)' }}>
          <View style={{ flexDirection: 'row' }}>
            <Coin t={tIn} size={30} />
            <View style={{ marginLeft: -10 }}>
              <Coin t={tOut} size={30} />
            </View>
          </View>
          <View>
            <T v="bodyMedium">Swapping {inStr}</T>
            <T v="caption" color={colors.w55}>
              for ≈ {outStr}
            </T>
          </View>
        </Animated.View>
        <Press onPress={tap.method === 'test' && ready ? tap.tapTest : undefined} hapticKind="none" scaleTo={1} style={{ alignItems: 'center', marginTop: 4, opacity: ready ? 1 : 0.6 }}>
          {card && <TapScene card={card} phase={phase} />}
        </Press>
        <Animated.View key={title} entering={rise()} exiting={FadeOut.duration(120)} style={{ alignItems: 'center', gap: 8, paddingHorizontal: 20 }}>
          <T v="title22" center style={{ fontSize: 26, lineHeight: 32 }}>
            {title}
          </T>
          <T v="body" color={prepErr || phase === 'error' ? '#FFB3A8' : colors.w64} center>
            {sub}
          </T>
        </Animated.View>
        <View style={{ flex: 1 }} />
        <View style={{ paddingHorizontal: 20, paddingBottom: 4, gap: 6 }}>
          {prepErr ? (
            <Button label="Try again" icon="refresh" onPress={prepare} />
          ) : phase === 'error' ? (
            <Button label="Try again" icon="refresh" onPress={tap.retry} />
          ) : tap.method === 'test' && ready ? (
            <Button label="Approve with test card" kind="accent" icon="card" onPress={tap.tapTest} disabled={phase !== 'waiting'} />
          ) : null}
          <Press onPress={() => router.back()} hapticKind="select" style={{ alignSelf: 'center', padding: 10 }}>
            <T v="bodyMedium" color={colors.w80}>
              Cancel
            </T>
          </Press>
        </View>
      </Animated.View>
    </Screen>
  );
}

function Result({
  result,
  tIn,
  tOut,
  inStr,
  outStr,
  cardName,
  stage,
  onDone,
  onRetry,
}: {
  result: { sig?: string; error?: string; pending: boolean };
  tIn: Token;
  tOut: Token;
  inStr: string;
  outStr: string;
  cardName: string;
  stage: 'out' | 'done';
  onDone: () => void;
  onRetry: () => void;
}) {
  const w = useWallet();
  const ins = useSafeAreaInsets();
  const failed = !!result.error;
  const heroFrac = compact ? 0.34 : 0.4;
  const heroH = SH * heroFrac;
  const show = stage === 'done' && !result.pending;
  useEffect(() => {
    if (show) (failed ? haptic.error : haptic.success)();
  }, [show, failed]);
  const finish = () => {
    router.dismissAll();
    router.replace('/(tabs)');
    setTimeout(() => w.setSwapDraft(null), 500);
  };

  return (
    <View style={{ flex: 1, backgroundColor: failed ? '#14080A' : '#1C0A2A' }}>
      <Screen gradient={failed ? ['#2A1012', '#1A0A0B', '#0B0506'] : ['#5A3AB8', '#2A1660', '#0B0506']} pad={false}>
        <Curtain colorsTop={failed ? '#5A2A2E' : '#B8A2FF'} colorsBottom={failed ? '#2A1214' : '#5A3AB8'} to={heroFrac} onDone={onDone} />
        {stage === 'done' && result.pending && (
          <Animated.View entering={FadeIn.duration(300)} style={{ position: 'absolute', top: heroH + 40, left: 0, right: 0, alignItems: 'center', gap: 12 }}>
            <ActivityIndicator color="#fff" />
            <T v="bodyMedium">Swapping on Solana…</T>
            <T v="caption" color={colors.w55}>
              Usually a few seconds
            </T>
          </Animated.View>
        )}
        {show && (
          <View style={{ flex: 1 }}>
            <View style={{ height: heroH, alignItems: 'center', justifyContent: 'center', paddingTop: ins.top }}>
              {!failed && <Glow x={SW / 2} y={heroH * 0.55} size={heroH * 1.1} color="#FFFFFF" opacity={0.3} drift={10} />}
              {failed ? (
                <Animated.View entering={pop()} style={{ width: 96, height: 96, borderRadius: 48, backgroundColor: 'rgba(255,138,115,0.16)', alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name="close" size={44} color="#FF8A73" strokeWidth={2.2} />
                </Animated.View>
              ) : (
                <Animated.View entering={pop()} style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                  <Coin t={tIn} size={compact ? 64 : 76} />
                  <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.18)', alignItems: 'center', justifyContent: 'center' }}>
                    <Icon name="arrow" size={20} />
                  </View>
                  <Coin t={tOut} size={compact ? 64 : 76} />
                </Animated.View>
              )}
              {!failed && (
                <>
                  <Sparkle x={48} y={ins.top + 40} size={20} />
                  <Sparkle x={SW - 70} y={ins.top + 70} size={16} delay={300} />
                  <Sparkle x={SW - 100} y={heroH - 70} size={12} delay={600} />
                </>
              )}
            </View>
            {!failed && <Burst originY={heroH * 0.5} />}
            <View style={{ position: 'absolute', top: ins.top + 8, right: 20 }}>
              <IconButton icon="close" onPress={finish} tint="rgba(255,255,255,0.18)" />
            </View>

            <View style={{ flex: 1, alignItems: 'center', paddingHorizontal: 20, paddingTop: 20, gap: 8 }}>
              <Animated.View entering={rise(150)}>
                <T v="label" color={failed ? '#FF8A73' : '#C9B8FF'}>
                  {failed ? 'Not swapped' : 'Swapped'}
                </T>
              </Animated.View>
              <Animated.View entering={rise(220)} style={{ alignItems: 'center', gap: 2 }}>
                <T v="title22" color={failed ? colors.w55 : colors.white}>
                  −{inStr}
                </T>
                <T v="amount" color={failed ? colors.w55 : '#9FE8C2'} numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 34, lineHeight: 42 }}>
                  +{outStr}
                </T>
              </Animated.View>
              <Animated.View entering={rise(380)} style={{ marginTop: 6, alignItems: 'center' }}>
                {failed ? (
                  <T v="body" color="#FFB3A8" center>
                    {result.error}
                  </T>
                ) : (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 99, backgroundColor: 'rgba(255,255,255,0.08)' }}>
                    <Icon name="card" size={15} color={colors.blush} />
                    <T v="caption" color={colors.w80}>
                      Approved with {cardName} · just now
                    </T>
                  </View>
                )}
              </Animated.View>
            </View>

            <Animated.View entering={fade(600)} style={{ paddingHorizontal: 20, paddingBottom: Math.max(ins.bottom, 12) + 4 }}>
              {failed ? (
                <View style={{ flexDirection: 'row', gap: 12 }}>
                  <Button style={{ flex: 1 }} label="Close" kind="outline" showIcon={false} onPress={finish} />
                  <Button style={{ flex: 1 }} label="Try again" kind="light" icon="refresh" onPress={onRetry} />
                </View>
              ) : (
                <View style={{ flexDirection: 'row', gap: 12 }}>
                  <Button style={{ flex: 1 }} label="View on explorer" kind="outline" showIcon={false} onPress={() => result.sig && Linking.openURL(explorerTx(result.sig))} />
                  <Button style={{ flex: 1 }} label="Done" kind="light" showIcon={false} onPress={finish} />
                </View>
              )}
            </Animated.View>
          </View>
        )}
      </Screen>
    </View>
  );
}
