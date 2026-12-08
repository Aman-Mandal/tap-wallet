import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { router } from 'expo-router';
import Animated, { FadeIn, useAnimatedStyle, useSharedValue, withTiming, Easing } from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Chip, Coin, TopBar } from '@/components/Bits';
import { Press } from '@/components/Press';
import { Icon } from '@/components/Icon';
import { Keypad, applyKey } from '@/components/Keypad';
import { useShake } from '@/components/SlideToSend';
import { humanError } from '@/chain/rpc';
import { SOL_RESERVE, type Quote } from '@/chain/swap';
import { toRaw } from '@/chain/tokens';
import { useWallet } from '@/lib/store';
import { colors, compact } from '@/lib/theme';
import { fromRaw, num, usd } from '@/lib/format';
import { haptic } from '@/lib/haptics';
import { pop, rise } from '@/lib/motion';
import type { Token } from '@/lib/mock';

const SLIPPAGES = [50, 100, 300];
const QUOTE_EVERY_MS = 15_000;

/** Exact decimal string for a raw balance, cut to `maxDec` decimals (Max button). */
const exact = (raw: bigint, decimals: number, maxDec: number) => {
  if (raw <= 0n) return '0';
  const s = raw.toString().padStart(decimals + 1, '0');
  const w = s.slice(0, s.length - decimals) || '0';
  const f = s.slice(s.length - decimals, s.length - decimals + maxDec).replace(/0+$/, '');
  return f ? `${w}.${f}` : w;
};
const maxDecOf = (t: Token) => Math.min(t.decimals, t.symbol === 'USDC' ? 2 : 6);

/**
 * Swap — pick the direction, type an amount, see a live quote from the on-chain market. Quotes are read-only (no
 * transaction); the card tap comes after the review. Devnet: our own small test market, so prices move a lot.
 */
export default function Swap() {
  const w = useWallet();
  const list = w.swapTokens;
  const prev = w.swapDraft;
  const [inId, setInId] = useState(prev?.quote.input.id ?? list[0]?.id);
  const [raw, setRaw] = useState(prev?.inText ?? '0');
  const [slip, setSlip] = useState(prev?.quote.slippageBps ?? 100);
  const [quoteState, setQuote] = useState<Quote | null>(null);
  const [quotingState, setQuoting] = useState(false);
  const [qErrState, setQErr] = useState<string | null>(null);
  const { style: shakeSt, shake } = useShake();
  const seq = useRef(0);
  const spin = useSharedValue(0);
  const spinSt = useAnimatedStyle(() => ({ transform: [{ rotate: `${spin.value * 180}deg` }] }));

  const tIn = list.find((t) => t.id === inId) ?? list[0];
  const tOut = list.find((t) => t.id !== tIn?.id) ?? list[1];
  const amt = parseFloat(raw) || 0;
  const inRaw = tIn ? toRaw(raw.replace(/\.$/, '') || '0', tIn.decimals) : 0n;
  const reserve = tIn?.id === 'SOL' ? SOL_RESERVE : 0n;
  const over = !!tIn && inRaw > 0n && inRaw + reserve > tIn.raw;

  // Live quote: debounced on every change, refreshed every 15 s while the screen is open.
  useEffect(() => {
    if (!tIn || !tOut || inRaw <= 0n) return;
    let timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      const my = ++seq.current;
      setQuoting(true);
      setQErr(null);
      try {
        const q = await w.quoteSwap(tIn.id, tOut.id, raw.replace(/\.$/, ''), slip);
        if (my !== seq.current) return;
        setQuote(q);
        setQErr(null);
      } catch (e) {
        if (my !== seq.current) return;
        setQuote(null);
        setQErr(humanError(e));

      } finally {
        if (my === seq.current) setQuoting(false);
      }
      timer = setTimeout(run, QUOTE_EVERY_MS);
    };
    timer = setTimeout(run, 350);
    return () => {
      clearTimeout(timer);
      seq.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tIn?.id, tOut?.id, raw, slip]);

  if (!tIn || !tOut) return null;
  // Only a quote for exactly what is on screen counts (a stale one from before a change is hidden).
  const live = inRaw > 0n && !!quoteState && quoteState.input.id === tIn.id && quoteState.inRaw === inRaw && quoteState.slippageBps === slip;
  const quote = live ? quoteState : null;
  const quoting = inRaw > 0n && (quotingState || (!live && !qErrState));
  const qErr = inRaw > 0n ? qErrState : null;
  const maxDec = maxDecOf(tIn);
  const display = raw.includes('.') ? raw : num(amt);
  const out = quote ? fromRaw(quote.outRaw, tOut.decimals) : 0;
  const rate = quote && amt ? out / amt : null;
  const impact = quote?.priceImpactPct ?? 0;

  const onKey = (k: string) => {
    const { next, ok } = applyKey(raw, k, maxDec);
    if (!ok) {
      shake();
      haptic.error();
      return;
    }
    setRaw(next);
  };
  const flip = () => {
    haptic.select();
    spin.set(withTiming(spin.value + 1, { duration: 320, easing: Easing.out(Easing.cubic) }));
    // Keep the value: what you'd get becomes what you pay (cut to the new token's decimals).
    const nextRaw = quote ? exact(quote.outRaw, tOut.decimals, maxDecOf(tOut)) : '0';
    setInId(tOut.id);
    setRaw(nextRaw);
  };
  const setMax = () => {
    const avail = tIn.raw - reserve;
    setRaw(exact(avail > 0n ? avail : 0n, tIn.decimals, maxDec));
  };
  const review = () => {
    if (!quote || over || !amt || quoting) {
      shake();
      haptic.error();
      return;
    }
    w.setSwapDraft({ quote, inText: raw.replace(/\.$/, '') });
    router.push('/swap/review');
  };

  const status = over
    ? { text: tIn.id === 'SOL' && inRaw <= tIn.raw ? 'Keep 0.003 SOL for the new token account' : `More than your ${num(tIn.amount)} ${tIn.symbol}`, color: '#FFB3A8' }
    : qErr
      ? { text: qErr, color: '#FFB3A8' }
      : quote && impact >= 5
        ? { text: `Big price impact (${impact.toFixed(1)} %): the test market is small`, color: '#FFD49A' }
        : { text: `You have ${num(tIn.amount)} ${tIn.symbol}`, color: colors.w64 };

  return (
    <Screen gradient="send" locations={[0, 0.28, 0.46, 0.6, 1]} glows={[{ x: 320, y: 70, size: 420, color: '#8C6BFF', opacity: 0.35 }]}>
      <TopBar title="Swap" />

      <View style={{ paddingHorizontal: 20, gap: 6 }}>
        <Animated.View entering={pop(0)} style={[{ padding: 16, borderRadius: 24, backgroundColor: 'rgba(255,255,255,0.08)', gap: 6 }, shakeSt]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <T v="caption" color={colors.w55}>
              You pay
            </T>
            <Press onPress={setMax} hapticKind="select">
              <T v="caption" color={colors.w80}>
                Max
              </T>
            </Press>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <TokenPill t={tIn} />
            <T v="amount" numberOfLines={1} adjustsFontSizeToFit style={{ flex: 1, textAlign: 'right', fontSize: compact ? 30 : 36, lineHeight: compact ? 36 : 44 }} color={over ? '#FFB3A8' : colors.white}>
              {display}
            </T>
          </View>
          <T v="caption" color={colors.w55} style={{ textAlign: 'right' }}>
            {tIn.hasPrice && amt ? `≈ ${usd(amt * tIn.price)}${tIn.priceSource ? ` · ${tIn.priceSource}` : ''}` : ' '}
          </T>
        </Animated.View>

        <View style={{ height: 0, alignItems: 'center', zIndex: 2 }}>
          <Press onPress={flip} hapticKind="none" scaleTo={0.9} style={{ marginTop: -26 }}>
            <Animated.View style={[{ width: 46, height: 46, borderRadius: 23, backgroundColor: '#2A0F14', borderWidth: 3, borderColor: '#5A0A10', alignItems: 'center', justifyContent: 'center' }, spinSt]}>
              <Icon name="swap" size={20} />
            </Animated.View>
          </Press>
        </View>

        <Animated.View entering={pop(80)} style={{ padding: 16, borderRadius: 24, backgroundColor: 'rgba(255,255,255,0.05)', gap: 6 }}>
          <T v="caption" color={colors.w55}>
            You get
          </T>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <TokenPill t={tOut} />
            <View style={{ flex: 1, alignItems: 'flex-end' }}>
              {quoting && !quote ? (
                <ActivityIndicator color={colors.w64} />
              ) : (
                <T v="amount" numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: compact ? 30 : 36, lineHeight: compact ? 36 : 44 }} color={quote ? colors.white : colors.w40}>
                  {quote ? `≈ ${num(out)}` : '0'}
                </T>
              )}
            </View>
          </View>
          <T v="caption" color={colors.w55} style={{ textAlign: 'right' }}>
            {quote && tOut.hasPrice ? `≈ ${usd(out * tOut.price)}${tOut.priceSource ? ` · ${tOut.priceSource}` : ''}` : ' '}
          </T>
        </Animated.View>
      </View>

      <Animated.View key={status.text} entering={FadeIn} style={{ paddingHorizontal: 24, paddingTop: 10, gap: 4, alignItems: 'center' }}>
        <T v="caption" color={status.color} center numberOfLines={2}>
          {status.text}
        </T>
        {rate !== null && !qErr && (
          <T v="caption" color={colors.w55} center>
            1 {tIn.symbol} ≈ {num(rate)} {tOut.symbol} · impact {impact < 0.01 ? '<0.01' : impact.toFixed(2)} %{quoting ? ' · updating' : ''}
          </T>
        )}
      </Animated.View>

      <Animated.View entering={rise(200)} style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, marginVertical: compact ? 8 : 12 }}>
        <T v="caption" color={colors.w55}>
          Slippage
        </T>
        {SLIPPAGES.map((b) => (
          <Chip key={b} label={`${b / 100}%`} active={slip === b} onPress={() => setSlip(b)} />
        ))}
      </Animated.View>

      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Keypad onKey={onKey} />
      </View>
      <View style={{ paddingHorizontal: 20, paddingTop: 14 }}>
        <Button label={quoting && !quote ? 'Getting a price…' : 'Review swap'} kind="accent" onPress={review} disabled={!quote || over || !amt || w.frozen} />
      </View>
    </Screen>
  );
}

function TokenPill({ t }: { t: Token }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 6, paddingRight: 12, paddingVertical: 6, borderRadius: 99, backgroundColor: 'rgba(0,0,0,0.28)' }}>
      <Coin t={t} size={26} />
      <T v="bodyMedium">{t.symbol}</T>
    </View>
  );
}
