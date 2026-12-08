import React, { useEffect, useState } from 'react';
import { Linking, RefreshControl, ScrollView, View, useWindowDimensions } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import Animated from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Chip, Coin, Row, TopBar } from '@/components/Bits';
import { RollingNumber } from '@/components/RollingNumber';
import { TxRow } from '@/components/LightRow';
import { useNow } from '@/components/Effects';
import { useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { shortAddr, token, usd } from '@/lib/format';
import { explorerAddr } from '@/chain/config';
import { rise, pop } from '@/lib/motion';
import { PriceChart } from '@/components/PriceChart';
import { marketChart, marketEnabled, marketPrices, marketToken, MARKET_SOURCE, type ChartRange, type Price, type TokenInfo } from '@/chain/market';
import { mainnetMint } from '@/chain/tokens';

const pct = (n: number) => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(2)}%`;
const big = (n: number | null | undefined) =>
  n == null ? '—' : n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : usd(n);
const count = (n: number | null | undefined) => (n == null ? '—' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));
const RANGES: [ChartRange, string][] = [['1d', '1D'], ['7d', '7D'], ['30d', '30D']];

/** CoinGecko market data for a token's mainnet twin: chart, market cap, volume, liquidity, holders, trust score. */
function useMarket(mint: string | undefined, range: ChartRange) {
  const [chart, setChart] = useState<{ key: string; points: [number, number][] } | null>(null);
  const [info, setInfo] = useState<TokenInfo | null>(null);
  const [price, setPrice] = useState<Price | null>(null);
  useEffect(() => {
    if (!mint || !marketEnabled) return;
    let live = true;
    marketToken(mint).then((v) => live && setInfo(v));
    marketPrices([mint]).then((p) => live && setPrice(p[mint] ?? null));
    return () => {
      live = false;
    };
  }, [mint]);
  useEffect(() => {
    if (!mint || !marketEnabled) return;
    let live = true;
    marketChart(mint, range).then((v) => live && setChart({ key: mint + range, points: v }));
    return () => {
      live = false;
    };
  }, [mint, range]);
  // null while the selected range is loading
  const points = chart && mint && chart.key === mint + range ? chart.points : null;
  return { points, info, price };
}

/** One token: balance from devnet; price, chart and market facts from CoinGecko (mainnet twin); its payments. */
export default function TokenDetail() {
  const { symbol } = useLocalSearchParams<{ symbol: string }>();
  const w = useWallet();
  const now = useNow();
  const { width } = useWindowDimensions();
  const [range, setRange] = useState<ChartRange>('1d');
  const t = w.tokens.find((x) => x.id === symbol) ?? w.tokens.find((x) => x.symbol === symbol);
  const mint = t ? mainnetMint(t.id) : undefined;
  const m = useMarket(mint, range);
  if (!t) return null;
  const facts: [string, string][] = m.info || m.price
    ? [
        ['Market cap', big(m.price?.marketCap)],
        ['24 h volume', big(m.price?.volume24h)],
        ['Liquidity', big(m.info?.liquidityUsd)],
        ['Holders', count(m.info?.holders.count)],
        ['Top 10 hold', m.info?.holders.top10Pct != null ? `${Math.round(m.info.holders.top10Pct)}%` : '—'],
        ['Trust score', m.info?.gtScore != null ? `${Math.round(m.info.gtScore)}/100` : '—'],
      ]
    : [];
  const txs = w.txs.filter((x) => x.tokenId === t.id);
  const stats: [string, string][] = [
    ['Price', t.hasPrice ? usd(t.price, t.price < 1.5 ? 4 : 2) : '—'],
    ['24 h', t.hasPrice && t.change24h ? pct(t.change24h) : '—'],
    ['Balance', token(t.amount, t.symbol)],
  ];
  return (
    <Screen gradient="dark" glows={[{ x: 200, y: 140, size: 420, color: '#C4161C', opacity: 0.45 }]}>
      <TopBar title={t.name} />
      <ScrollView showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={w.refreshing} onRefresh={() => w.refresh()} tintColor="#fff" />} contentContainerStyle={{ paddingBottom: 40 }}>
        <View style={{ alignItems: 'center', gap: 8, marginTop: 8 }}>
          <Animated.View entering={pop()}>
            <Coin t={t} size={64} />
          </Animated.View>
          <RollingNumber value={t.hasPrice ? usd(t.amount * t.price) : token(t.amount, t.symbol)} v="balance" />
          <T v="caption" color={colors.w64}>
            {t.hasPrice ? token(t.amount, t.symbol) : 'No market price for this devnet token'}
          </T>
        </View>
        <Animated.View entering={rise(150)} style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 20, marginTop: 24 }}>
          {stats.map(([k, v]) => (
            <View key={k} style={{ flex: 1, padding: 14, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.06)', gap: 2 }}>
              <T v="title17" numberOfLines={1} adjustsFontSizeToFit color={k === '24 h' && t.change24h ? (t.change24h >= 0 ? colors.green : '#FF8A73') : colors.white}>
                {v}
              </T>
              <T v="caption" color={colors.w55}>
                {k}
              </T>
            </View>
          ))}
        </Animated.View>
        <View style={{ paddingHorizontal: 20, marginTop: 10 }}>
          <T v="caption" color={colors.w40}>
            {t.hasPrice ? `Price from ${t.priceSource ?? MARKET_SOURCE} (mainnet). Your balance is test money on Solana devnet.` : 'Balance on Solana devnet.'}
          </T>
        </View>
        {marketEnabled && mint && (
          <Animated.View entering={rise(220)} style={{ marginTop: 22, gap: 12 }}>
            <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 20 }}>
              {RANGES.map(([r, label]) => (
                <Chip key={r} label={label} active={range === r} onPress={() => setRange(r)} />
              ))}
            </View>
            <View style={{ height: 150, justifyContent: 'center' }}>
              {m.points === null ? null : m.points.length < 2 ? (
                <T v="caption" color={colors.w40} center>
                  No chart for this range
                </T>
              ) : (
                <PriceChart points={m.points} width={width} />
              )}
            </View>
            {!!facts.length && (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 20 }}>
                {facts.map(([k, v]) => (
                  <View key={k} style={{ width: (width - 40 - 20) / 3, padding: 12, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.06)', gap: 2 }}>
                    <T v="bodyMedium" numberOfLines={1} adjustsFontSizeToFit>
                      {v}
                    </T>
                    <T v="caption" color={colors.w55}>
                      {k}
                    </T>
                  </View>
                ))}
              </View>
            )}
            <View style={{ paddingHorizontal: 20 }}>
              <T v="caption" color={colors.w40}>
                Data by {MARKET_SOURCE} API
              </T>
            </View>
          </Animated.View>
        )}
        <View style={{ flexDirection: 'row', gap: 12, paddingHorizontal: 20, marginTop: 22 }}>
          <Button style={{ flex: 1 }} label="Send" icon="send" onPress={() => router.push('/send')} disabled={t.amount <= 0 || w.frozen} />
          <Button style={{ flex: 1 }} label="Receive" kind="ghost" icon="receive" onPress={() => router.push('/receive')} />
        </View>
        {t.id !== 'SOL' && (
          <View style={{ paddingHorizontal: 20, marginTop: 16 }}>
            <Row icon="link" title="Token on Solana Explorer" subtitle={shortAddr(t.id)} onPress={() => Linking.openURL(explorerAddr(t.id))} />
          </View>
        )}
        <View style={{ paddingHorizontal: 20, marginTop: 26, gap: 8 }}>
          <T v="label" color={colors.w55}>
            History
          </T>
          {!txs.length && (
            <T v="caption" color={colors.w55}>
              No payments with {t.symbol} yet.
            </T>
          )}
          {txs.map((x, i) => (
            <Animated.View key={x.id} entering={rise(300 + i * 60)}>
              <TxRow tx={x} c={w.contact(x.contactId)} now={now} dark onPress={() => router.push({ pathname: '/tx/[id]', params: { id: x.id } })} />
            </Animated.View>
          ))}
        </View>
      </ScrollView>
    </Screen>
  );
}
