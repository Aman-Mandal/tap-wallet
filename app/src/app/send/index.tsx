import React, { useMemo, useState } from 'react';
import { ScrollView, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import Animated, { FadeInDown, FadeInRight } from 'react-native-reanimated';
import * as Clipboard from 'expo-clipboard';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Avatar, Chip, Row, Section, TopBar } from '@/components/Bits';
import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { isAddress, useWallet } from '@/lib/store';
import { toast } from '@/components/Toast';
import { colors } from '@/lib/theme';
import { shortAddr } from '@/lib/format';
import { haptic } from '@/lib/haptics';
import { rise, slideIn } from '@/lib/motion';

/** Recipient picker: Instant (address book) first, then recents, then paste / scan / .sol. */
export default function PickRecipient() {
  const w = useWallet();
  const [q, setQ] = useState('');
  const saved = w.contacts.filter((c) => c.saved);
  const others = w.contacts.filter((c) => !c.saved);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? w.contacts.filter((c) => c.name.toLowerCase().includes(s) || c.address.toLowerCase().startsWith(s)) : [];
  }, [q, w.contacts]);
  const typed = q.trim();
  const looksLikeAddress = isAddress(typed);
  const isSelf = typed === w.walletAddress;

  const pick = (id: string) => {
    const t = w.tokens.find((x) => x.amount > 0) ?? w.tokens[0];
    if (!t) {
      toast.error('Still loading your balance. Try again in a second.');
      return;
    }
    w.setDraft({ contactId: id, amount: 0, amountText: '0', tokenId: t.id, symbol: t.symbol });
    router.push('/send/amount');
  };
  const sendToAddress = (addr: string) => {
    if (addr === w.walletAddress) {
      toast.error('That’s your own wallet address.');
      return;
    }
    pick(w.addContact('', addr));
  };

  return (
    <Screen gradient="dark" glows={[{ x: 60, y: 40, size: 380, color: '#C4161C', opacity: 0.45 }]}>
      <TopBar title="Send to" />
      <View style={{ paddingHorizontal: 20, marginTop: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, height: 52, borderRadius: 18, paddingHorizontal: 16, backgroundColor: 'rgba(255,255,255,0.07)' }}>
          <Icon name="search" size={18} color={colors.w55} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder="Name or Solana address"
            placeholderTextColor={colors.w40}
            autoCapitalize="none"
            autoCorrect={false}
            style={{ flex: 1, color: '#fff', fontFamily: 'Onest_400Regular', fontSize: 15 }}
          />
          {!!q && (
            <Press onPress={() => setQ('')} hapticKind="select">
              <Icon name="close" size={16} color={colors.w55} />
            </Press>
          )}
        </View>
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
          <Chip
            label="Paste"
            icon="copy"
            onPress={async () => {
              const t = await Clipboard.getStringAsync().catch(() => '');
              if (t) setQ(t.trim());
              else haptic.warning();
            }}
          />
          <Chip label="Scan QR" icon="qr" onPress={() => router.push('/scan')} />
          <Chip label="Address book" icon="book" onPress={() => router.push('/address-book')} />
        </View>
      </View>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 20, gap: 24, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
        {q ? (
          <View style={{ gap: 8 }}>
            {list.map((c) => (
              <Row key={c.id} leading={<Avatar c={c} size={40} radius={12} />} title={c.name} subtitle={(w.isSaved(c) ? 'Saved · ' : '') + shortAddr(c.address)} onPress={() => pick(c.id)} />
            ))}
            {looksLikeAddress && !list.some((c) => c.address === typed) && (
              <Animated.View entering={rise()}>
                <Row icon="wallet" tone="amber" title={shortAddr(typed)} subtitle={isSelf ? 'This is your own wallet' : 'New address'} onPress={() => sendToAddress(typed)} />
              </Animated.View>
            )}
            {!list.length && !looksLikeAddress && (
              <T v="caption" color={colors.w55} center style={{ marginTop: 20 }}>
                {typed.length >= 32 ? 'That isn’t a valid Solana address.' : 'No match. Paste a full Solana wallet address.'}
              </T>
            )}
          </View>
        ) : (
          <>
            {!saved.length && !others.length && (
              <Animated.View entering={rise()} style={{ alignItems: 'center', gap: 8, marginTop: 30 }}>
                <Icon name="user" size={28} color={colors.w40} />
                <T v="body" color={colors.w64} center>
                  Paste or scan a Solana address to send.{'\n'}People you pay show up here.
                </T>
              </Animated.View>
            )}
            {saved.length > 0 && <Section title="Saved">
              <ScrollView showsVerticalScrollIndicator={false} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 14, paddingRight: 24 }} style={{ marginHorizontal: -4 }}>
                {saved.map((c, i) => (
                  <Animated.View key={c.id} entering={slideIn(i * 70)}>
                    <Press onPress={() => pick(c.id)} style={{ alignItems: 'center', gap: 8, width: 76 }}>
                      <View>
                        <Avatar c={c} size={64} radius={22} />
                      </View>
                      <T v="caption" numberOfLines={1}>
                        {c.name.split(' ')[0]}
                      </T>
                    </Press>
                  </Animated.View>
                ))}
              </ScrollView>
            </Section>}
            {others.length > 0 && <Section title="Recent">
              <View style={{ gap: 8 }}>
                {others.map((c, i) => (
                  <Animated.View key={c.id} entering={rise(200 + i * 60)}>
                    <Row leading={<Avatar c={c} size={40} radius={12} />} title={c.name} subtitle={shortAddr(c.address)} onPress={() => pick(c.id)} />
                  </Animated.View>
                ))}
              </View>
            </Section>}
          </>
        )}
      </ScrollView>
    </Screen>
  );
}
