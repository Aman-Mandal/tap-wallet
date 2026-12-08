import React, { useCallback, useState } from 'react';
import { TextInput, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import * as LocalAuthentication from 'expo-local-authentication';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T, Amount } from '@/components/Text';
import { Avatar, TopBar } from '@/components/Bits';
import { Glass } from '@/components/Glass';
import { Icon } from '@/components/Icon';
import { BankCard } from '@/components/BankCard';
import { SlideToSend } from '@/components/SlideToSend';
import { useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { shortAddr, token, usd } from '@/lib/format';
import { rise } from '@/lib/motion';
import { MarketCheck } from '@/components/MarketCheck';

function Line({ k, v, sub, i }: { k: string; v: React.ReactNode; sub?: string; i: number }) {
  return (
    <Animated.View entering={rise(150 + i * 60)} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12, borderTopWidth: i ? 1 : 0, borderTopColor: 'rgba(255,255,255,0.08)' }}>
      <T v="body" color={colors.w55}>
        {k}
      </T>
      <View style={{ alignItems: 'flex-end' }}>
        {typeof v === 'string' ? <T v="bodyMedium">{v}</T> : v}
        {!!sub && (
          <T v="caption" color={colors.w55}>
            {sub}
          </T>
        )}
      </View>
    </Animated.View>
  );
}

/** Figma 04 · Review + slide to send. The phone screen is the only trusted display, so show everything here. */
export default function Review() {
  const w = useWallet();
  const d = w.draft;
  const [note, setNote] = useState(d?.note ?? '');
  const [slideKey, setSlideKey] = useState(0);
  useFocusEffect(useCallback(() => setSlideKey((k) => k + 1), []));
  if (!d) return null;
  const c = w.contact(d.contactId);
  const t = w.tokens.find((x) => x.id === d.tokenId);
  const card = w.activeCards.find((k) => k.status === 'active');
  if (!t) return null;
  const left = Math.max(0, t.amount - d.amount);
  const saved = w.isSaved(c);
  const wait = w.delayFor(c.id, d.amount * t.price);
  const blocked = w.frozen ? 'Your wallet is frozen. Unfreeze it in Security to send.' : !card ? 'Add a card first — a card tap approves every payment.' : w.lowFees ? 'This phone needs test SOL for network fees. Top it up in Settings.' : null;

  const go = async () => {
    if (w.askEverySend) {
      const r = await LocalAuthentication.authenticateAsync({ promptMessage: 'Confirm send' }).catch(() => ({ success: false }));
      if (!r.success) return;
    }
    w.setDraft({ ...d, note });
    router.push('/send/tap');
  };

  return (
    <Screen gradient="send" locations={[0, 0.25, 0.45, 0.6, 1]} glows={[{ x: 320, y: 60, size: 420, color: '#E5262E', opacity: 0.5 }]}>
      <TopBar title="Review" />
      <View style={{ paddingHorizontal: 20, gap: 14, flex: 1 }}>
        <Animated.View entering={rise()}>
          <Glass radius={28} fill={0.08} style={{ padding: 18 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 6 }}>
              <Avatar c={c} size={48} radius={16} />
              <View style={{ flex: 1 }}>
                <T v="title17">{c.name}</T>
                <T v="caption" color={wait ? '#FFD49A' : colors.w64}>
                  {(saved ? 'Saved · ' : '') + shortAddr(c.address)}
                </T>
              </View>
            </View>
            <Line i={0} k="Amount" v={<Amount value={`${d.amountText} ${d.symbol}`} v="title17" />} sub={t.hasPrice ? `≈ ${usd(d.amount * t.price)}` : undefined} />
            <Line i={1} k="You'll have left" v={token(left, d.symbol)} />
            <Line i={2} k="Arrives" v={wait ? `In ${wait} h · cancellable` : 'In seconds'} />
            <Line i={3} k="Network fee" v="≈ 0.005 SOL" sub="test SOL, paid by this phone" />
            <Line
              i={4}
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
        <Animated.View entering={rise(450)} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, height: 52, borderRadius: 18, paddingHorizontal: 16, backgroundColor: 'rgba(255,255,255,0.06)' }}>
          <Icon name="edit" size={18} color={colors.w55} />
          <TextInput value={note} onChangeText={setNote} placeholder="Add a note" placeholderTextColor={colors.w40} style={{ flex: 1, color: '#fff', fontFamily: 'Onest_400Regular', fontSize: 15 }} maxLength={60} />
        </Animated.View>
        <MarketCheck tokens={[{ id: t.id, symbol: t.symbol }]} />
        {blocked && (
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', padding: 12, borderRadius: 14, backgroundColor: w.frozen ? 'rgba(61,123,217,0.22)' : 'rgba(242,169,59,0.18)' }}>
            <Icon name={w.frozen ? 'snow' : 'info'} size={16} color={w.frozen ? '#9BD8FF' : colors.amber} />
            <T v="caption" style={{ flex: 1 }}>
              {blocked}
            </T>
          </View>
        )}
        <View style={{ flex: 1 }} />
        <Animated.View entering={rise(550)} style={{ gap: 10 }}>
          <SlideToSend key={slideKey} label={`Slide to send ${d.amountText} ${d.symbol}`} onComplete={go} disabled={!!blocked} />
          <T v="caption" color={colors.w55} center>
            You’ll tap your card next
          </T>
        </Animated.View>
      </View>
    </Screen>
  );
}
