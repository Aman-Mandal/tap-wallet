import React from 'react';
import { Linking, RefreshControl, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import Animated from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Coin, Row, TopBar } from '@/components/Bits';
import { RollingNumber } from '@/components/RollingNumber';
import { TxRow } from '@/components/LightRow';
import { useNow } from '@/components/Effects';
import { useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { shortAddr, token, usd } from '@/lib/format';
import { explorerAddr } from '@/chain/config';
import { rise, pop } from '@/lib/motion';

const pct = (n: number) => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(2)}%`;

/** One token: balance from devnet, price + 24 h change from Jupiter (mainnet twin), and its payments. */
export default function TokenDetail() {
  const { symbol } = useLocalSearchParams<{ symbol: string }>();
  const w = useWallet();
  const now = useNow();
  const t = w.tokens.find((x) => x.id === symbol) ?? w.tokens.find((x) => x.symbol === symbol);
  if (!t) return null;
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
            {t.hasPrice ? 'Price from Jupiter (mainnet). Your balance is test money on Solana devnet.' : 'Balance on Solana devnet.'}
          </T>
        </View>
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
