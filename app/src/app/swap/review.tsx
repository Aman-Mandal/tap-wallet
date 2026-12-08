import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import * as LocalAuthentication from 'expo-local-authentication';
import Animated from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Coin, TopBar } from '@/components/Bits';
import { Glass } from '@/components/Glass';
import { Icon } from '@/components/Icon';
import { BankCard } from '@/components/BankCard';
import { SlideToSend } from '@/components/SlideToSend';
import { useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { fromRaw, num, usd } from '@/lib/format';
import { rise } from '@/lib/motion';
import { MarketCheck } from '@/components/MarketCheck';

function Line({ k, v, sub, i, color }: { k: string; v: React.ReactNode; sub?: string; i: number; color?: string }) {
  return (
    <Animated.View entering={rise(150 + i * 50)} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 11, borderTopWidth: i ? 1 : 0, borderTopColor: 'rgba(255,255,255,0.08)' }}>
      <T v="body" color={colors.w55}>
        {k}
      </T>
      <View style={{ alignItems: 'flex-end', flexShrink: 1, paddingLeft: 12 }}>
        {typeof v === 'string' ? (
          <T v="bodyMedium" color={color}>
            {v}
          </T>
        ) : (
          v
        )}
        {!!sub && (
          <T v="caption" color={colors.w55}>
            {sub}
          </T>
        )}
      </View>
    </Animated.View>
  );
}

/** Swap review. The phone screen is the only trusted display (the card has none), so the minimum you accept is shown. */
export default function SwapReview() {
  const w = useWallet();
  const d = w.swapDraft;
  const [slideKey, setSlideKey] = useState(0);
  useFocusEffect(useCallback(() => setSlideKey((k) => k + 1), []));
  if (!d) return null;
  const q = d.quote;
  const tIn = w.swapTokens.find((t) => t.id === q.input.id);
  const tOut = w.swapTokens.find((t) => t.id === q.output.id);
  if (!tIn || !tOut) return null;
  const inAmt = fromRaw(q.inRaw, tIn.decimals);
  const out = fromRaw(q.outRaw, tOut.decimals);
  const min = fromRaw(q.minOutRaw, tOut.decimals);
  const fee = fromRaw(q.feeRaw, tIn.decimals);
  const impact = q.priceImpactPct;
  const card = w.activeCards.find((k) => k.status === 'active');
  const blocked = w.frozen ? 'Your wallet is frozen. Unfreeze it in Security to swap.' : !card ? 'Add a card first — a card tap approves every swap.' : w.lowFees ? 'This phone needs test SOL for network fees. Top it up in Settings.' : null;

  const go = async () => {
    if (w.askEverySend) {
      const r = await LocalAuthentication.authenticateAsync({ promptMessage: 'Confirm swap' }).catch(() => ({ success: false }));
      if (!r.success) return;
    }
    router.push('/swap/tap');
  };

  return (
    <Screen gradient="send" locations={[0, 0.25, 0.45, 0.6, 1]} glows={[{ x: 320, y: 60, size: 420, color: '#8C6BFF', opacity: 0.32 }]}>
      <TopBar title="Review swap" />
      <View style={{ paddingHorizontal: 20, gap: 14, flex: 1 }}>
        <Animated.View entering={rise()}>
          <Glass radius={28} fill={0.08} style={{ padding: 18 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 14, paddingBottom: 14 }}>
              <View style={{ alignItems: 'center', gap: 6, flex: 1 }}>
                <Coin t={tIn} size={44} />
                <T v="title17" numberOfLines={1} adjustsFontSizeToFit>
                  {d.inText} {tIn.symbol}
                </T>
              </View>
              <Icon name="arrow" size={20} color={colors.w55} />
              <View style={{ alignItems: 'center', gap: 6, flex: 1 }}>
                <Coin t={tOut} size={44} />
                <T v="title17" numberOfLines={1} adjustsFontSizeToFit>
                  ≈ {num(out)} {tOut.symbol}
                </T>
              </View>
            </View>
            <Line i={1} k="You get at least" v={`${num(min)} ${tOut.symbol}`} sub={`slippage ${q.slippageBps / 100} % · otherwise nothing is swapped`} />
            <Line i={2} k="Rate" v={`1 ${tIn.symbol} ≈ ${num(out / inAmt)} ${tOut.symbol}`} sub={tIn.hasPrice ? `you pay ≈ ${usd(inAmt * tIn.price)}` : undefined} />
            <Line i={3} k="Price impact" v={`${impact < 0.01 ? '<0.01' : impact.toFixed(2)} %`} color={impact >= 10 ? '#FFB3A8' : impact >= 2 ? '#FFD49A' : undefined} />
            <Line i={4} k="Market fee" v={`${num(fee)} ${tIn.symbol}`} sub="0.25 % · devnet test market" />
            <Line i={5} k="Network fee" v="≈ 0.006 SOL" sub="test SOL, paid by this phone" />
            <Line
              i={6}
              k="Approve with"
              v={
                card ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <BankCard card={card} width={44} sheen={false} showTag={false} style={{ borderRadius: 5 }} />
                    <T v="bodyMedium">{w.activeCards.length > 1 ? 'Any of your cards' : card.nickname}</T>
                  </View>
                ) : (
                  <T v="bodyMedium" color="#FFB3A8">
                    No card
                  </T>
                )
              }
            />
          </Glass>
        </Animated.View>
        <MarketCheck tokens={[{ id: tIn.id, symbol: tIn.symbol }, { id: tOut.id, symbol: tOut.symbol }]} swap={{ inId: tIn.id, outId: tOut.id, rate: out / inAmt }} />
        {blocked && (
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', padding: 12, borderRadius: 14, backgroundColor: w.frozen ? 'rgba(61,123,217,0.22)' : 'rgba(242,169,59,0.18)' }}>
            <Icon name={w.frozen ? 'snow' : 'info'} size={16} color={w.frozen ? '#9BD8FF' : colors.amber} />
            <T v="caption" style={{ flex: 1 }}>
              {blocked}
            </T>
          </View>
        )}
        <View style={{ flex: 1 }} />
        <Animated.View entering={rise(500)} style={{ gap: 10 }}>
          <SlideToSend key={slideKey} label={`Slide to swap ${d.inText} ${tIn.symbol}`} onComplete={go} disabled={!!blocked} />
          <T v="caption" color={colors.w55} center>
            You’ll tap your card next
          </T>
        </Animated.View>
      </View>
    </Screen>
  );
}
