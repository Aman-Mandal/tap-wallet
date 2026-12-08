import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { T } from '@/components/Text';
import { Icon } from '@/components/Icon';
import { colors } from '@/lib/theme';
import { marketEnabled, marketPrices, marketToken, MARKET_SOURCE, tokenWarnings, type Warning } from '@/chain/market';
import { mainnetMint } from '@/chain/tokens';

type Tok = { id: string; symbol: string };

/**
 * "Check before you tap": the card has no screen, so this review is the last thing the user reads before approving.
 * CoinGecko data for each token involved (liquidity, holder concentration, issuer powers, trust score) and, for a swap,
 * how the quoted rate compares with the CoinGecko market price. Shows nothing when market data is off.
 */
export function MarketCheck({ tokens, swap }: { tokens: Tok[]; swap?: { inId: string; outId: string; rate: number } }) {
  const [items, setItems] = useState<Warning[] | null>(null);
  const key = tokens.map((t) => t.id).join(',') + (swap ? `:${swap.rate}` : '');

  useEffect(() => {
    if (!marketEnabled) return;
    let live = true;
    (async () => {
      const out: Warning[] = [];
      let noData = false;
      const mints = tokens.map((t) => mainnetMint(t.id));
      const [infos, prices] = await Promise.all([Promise.all(mints.map((m) => (m ? marketToken(m) : Promise.resolve(null)))), marketPrices(mints.filter((m): m is string => !!m))]);
      tokens.forEach((t, i) => {
        const m = mints[i];
        if (!m) out.push({ level: 'warn', text: `${t.symbol}: devnet test token with no market data. Check you meant this token.` });
        else if (!infos[i]) noData = true;
        else for (const w of tokenWarnings(infos[i], { known: true })) out.push({ ...w, text: `${t.symbol}: ${w.text}` });
      });
      if (swap) {
        const pin = prices[mainnetMint(swap.inId) ?? '']?.usd;
        const pout = prices[mainnetMint(swap.outId) ?? '']?.usd;
        if (pin && pout) {
          const market = pin / pout;
          const diff = ((swap.rate - market) / market) * 100;
          const a = Math.abs(diff).toFixed(1);
          if (diff <= -2) out.unshift({ level: 'warn', text: `This rate is ${a}% worse than the ${MARKET_SOURCE} market price. You’d get more elsewhere.` });
          else out.unshift({ level: 'info', text: diff < 0 ? `Rate within ${a}% of the ${MARKET_SOURCE} market price.` : `Rate at or above the ${MARKET_SOURCE} market price.` });
        }
      }
      // No answer from the market service: say so, never "passed".
      if (noData) out.push({ level: 'warn', text: `${MARKET_SOURCE} data is unavailable right now, so these tokens weren’t checked.` });
      if (live) setItems(out);
    })().catch(() => live && setItems([{ level: 'warn', text: `${MARKET_SOURCE} data is unavailable right now, so nothing was checked.` }]));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (!marketEnabled) return null;
  const warn = items?.some((i) => i.level === 'warn');
  return (
    <Animated.View entering={FadeIn.duration(300)} style={{ padding: 14, borderRadius: 18, gap: 8, backgroundColor: warn ? 'rgba(242,169,59,0.14)' : 'rgba(255,255,255,0.06)' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Icon name={warn ? 'alert' : 'shield'} size={16} color={warn ? colors.amber : colors.green} />
        <T v="bodyMedium" style={{ flex: 1 }}>
          {items === null ? 'Checking the market…' : warn ? 'Check before you tap' : 'Market check passed'}
        </T>
      </View>
      {items?.map((it, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 8 }}>
          <T v="caption" color={it.level === 'warn' ? '#FFD49A' : colors.w64}>
            •
          </T>
          <T v="caption" color={it.level === 'warn' ? '#FFD49A' : colors.w64} style={{ flex: 1 }}>
            {it.text}
          </T>
        </View>
      ))}
      {items !== null && !items.length && (
        <T v="caption" color={colors.w64}>
          No warnings for {tokens.map((t) => t.symbol).join(' and ')}.
        </T>
      )}
      <T v="caption" color={colors.w40}>
        Data by {MARKET_SOURCE} API
      </T>
    </Animated.View>
  );
}
