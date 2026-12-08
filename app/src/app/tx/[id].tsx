import React, { useEffect } from 'react';
import { Linking, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import * as Clipboard from 'expo-clipboard';
import { Screen } from '@/components/Screen';
import { T, Amount } from '@/components/Text';
import { Button } from '@/components/Button';
import { Avatar, Chip, Row, TopBar } from '@/components/Bits';
import { Icon } from '@/components/Icon';
import { toast } from '@/components/Toast';
import { useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { num, shortAddr, usd } from '@/lib/format';
import { explorerTx } from '@/chain/config';
import { rise, pop } from '@/lib/motion';

function Step({ i, label, sub, done, last }: { i: number; label: string; sub?: string; done: boolean; last?: boolean }) {
  const h = useSharedValue(0);
  useEffect(() => {
    h.value = withDelay(300 + i * 220, withTiming(done ? 1 : 0, { duration: 400 }));
  }, [done, h, i]);
  const line = useAnimatedStyle(() => ({ height: `${h.value * 100}%` }));
  return (
    <View style={{ flexDirection: 'row', gap: 14, minHeight: last ? 0 : 56 }}>
      <View style={{ alignItems: 'center', width: 24 }}>
        <Animated.View entering={pop(200 + i * 220)} style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: done ? colors.coral : 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center' }}>
          {done ? <Icon name="check" size={13} strokeWidth={2.8} /> : <Icon name="close" size={12} color="#FF8A73" />}
        </Animated.View>
        {!last && (
          <View style={{ flex: 1, width: 2, backgroundColor: 'rgba(255,255,255,0.12)', marginVertical: 2 }}>
            <Animated.View style={[{ width: 2, backgroundColor: colors.coral }, line]} />
          </View>
        )}
      </View>
      <View style={{ flex: 1, paddingBottom: 16 }}>
        <T v="bodyMedium" color={done ? colors.white : colors.w64}>
          {label}
        </T>
        {!!sub && (
          <T v="caption" color={colors.w55}>
            {sub}
          </T>
        )}
      </View>
    </View>
  );
}

/** One payment, from chain data (signature, balances) plus what this phone remembers (note, which card approved). */
export default function TxDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const w = useWallet();
  const tx = w.txs.find((t) => t.id === id);
  if (!tx)
    return (
      <Screen gradient="dark">
        <TopBar title="Payment" />
        <View style={{ padding: 20 }}>
          <T v="body" color={colors.w64}>
            {w.loaded.history ? 'This payment isn’t in your recent history.' : 'Loading…'}
          </T>
        </View>
      </Screen>
    );
  const c = w.contact(tx.contactId);
  const card = w.card(tx.cardId);
  const inc = tx.kind === 'receive';
  const failed = tx.status === 'failed';
  const price = w.priceOf(tx.tokenId);
  const when = new Date(tx.ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <Screen gradient="dark" glows={[{ x: 200, y: 160, size: 420, color: '#C4161C', opacity: 0.35 }]}>
      <TopBar title={failed ? 'Failed' : tx.swap ? 'Swap' : inc ? 'Received' : 'Sent'} />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40, gap: 22 }}>
        <View style={{ alignItems: 'center', gap: 10, marginTop: 6 }}>
          <Avatar c={c} size={72} radius={22} border={2} />
          <T v="body" color={colors.w64}>
            {tx.swap ? (inc ? 'You got from a swap' : 'You paid in a swap') : `${inc ? 'From' : 'To'} ${c.name}`}
          </T>
          <Amount value={(inc ? '+' : '') + `${num(tx.amount)} ${tx.symbol}`} v="amount" />
          {price > 0 && (
            <T v="caption" color={colors.w55}>
              ≈ {usd(tx.amount * price)} today
            </T>
          )}
          {tx.note && <Chip label={tx.note} />}
        </View>

        <Animated.View entering={rise(150)} style={{ padding: 18, borderRadius: 24, backgroundColor: 'rgba(255,255,255,0.05)' }}>
          {inc && !tx.swap ? (
            <>
              <Step i={0} label="Received" sub={when} done />
              <Step i={1} label="Available to spend" done last />
            </>
          ) : (
            <>
              <Step i={0} label={card ? `Approved with ${card.nickname}` : 'Approved with your card'} sub={when} done={!failed} />
              <Step i={1} label={failed ? 'Failed — nothing was sent' : 'Delivered'} done={!failed} last />
            </>
          )}
        </Animated.View>

        <View style={{ gap: 8 }}>
          {!tx.swap && (
            <Row
              icon="user"
              title={c.name}
              subtitle={c.address ? shortAddr(c.address) : 'Unknown'}
              chevron={false}
              right={c.saved ? <Chip label="Saved" icon="check" /> : undefined}
              onPress={
                c.address
                  ? async () => {
                      await Clipboard.setStringAsync(c.address);
                      toast.success('Address copied');
                    }
                  : undefined
              }
            />
          )}
          <Row icon="link" title="View on Solana Explorer" subtitle={shortAddr(tx.sig)} onPress={() => Linking.openURL(explorerTx(tx.sig))} />
        </View>

        {!tx.swap && !c.saved && !!c.address && (
          <Button label={inc ? 'Save this sender' : 'Save this contact'} kind="ghost" icon="book" onPress={() => router.push({ pathname: '/address-book', params: { address: c.address } })} />
        )}
      </ScrollView>
    </Screen>
  );
}
