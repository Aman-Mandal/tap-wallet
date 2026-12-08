import React, { useState } from 'react';
import { ScrollView, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import Animated, { FadeOut, LinearTransition } from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Avatar, Chip, Row, Section, TopBar } from '@/components/Bits';
import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { toast } from '@/components/Toast';
import { isAddress, useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { shortAddr } from '@/lib/format';
import { haptic } from '@/lib/haptics';
import { rise } from '@/lib/motion';

/**
 * Saved contacts: names for addresses, kept on this phone. (The on-chain address book of card-vault only matters when
 * big-payment protection is on, which is not available yet — so saving here changes no on-chain rule.)
 */
export default function AddressBook() {
  const { address: pre } = useLocalSearchParams<{ address?: string }>();
  const w = useWallet();
  const [adding, setAdding] = useState(!!pre);
  const [name, setName] = useState('');
  const [addr, setAddr] = useState(pre ?? '');
  const saved = w.contacts.filter((c) => c.saved);
  const others = w.contacts.filter((c) => !c.saved && c.address);
  const a = addr.trim();
  const valid = isAddress(a) && a !== w.walletAddress;

  const submit = () => {
    if (!valid) {
      toast.error(a === w.walletAddress ? 'That’s your own wallet address.' : 'That isn’t a valid Solana address.');
      return;
    }
    w.addContact(name.trim(), a, true);
    setAdding(false);
    setName('');
    setAddr('');
    haptic.success();
    toast.success('Contact saved');
  };

  return (
    <Screen gradient="dark" glows={[{ x: 340, y: 80, size: 380, color: '#C4161C', opacity: 0.4 }]}>
      <TopBar title="Saved contacts" />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40, gap: 22 }} keyboardShouldPersistTaps="handled">
        <View style={{ padding: 14, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.06)', flexDirection: 'row', gap: 10 }}>
          <Icon name="book" size={18} color={colors.coralSoft} />
          <T v="caption" color={colors.w80} style={{ flex: 1 }}>
            Names for the addresses you pay, kept on this phone only. Every payment still needs a tap of your card.
          </T>
        </View>
        <Section title={`Saved · ${saved.length}`}>
          <View style={{ gap: 8 }}>
            {!saved.length && (
              <T v="caption" color={colors.w55}>
                No saved contacts yet.
              </T>
            )}
            {saved.map((c) => (
              <Animated.View key={c.id} layout={LinearTransition.duration(320)} exiting={FadeOut}>
                <Row
                  leading={<Avatar c={c} size={40} radius={12} />}
                  title={c.name}
                  subtitle={shortAddr(c.address)}
                  chevron={false}
                  right={
                    <Press
                      onPress={() => {
                        w.saveContact(c.id, false);
                        haptic.warning();
                      }}
                      hapticKind="none"
                    >
                      <Icon name="trash" size={18} color={colors.w55} />
                    </Press>
                  }
                />
              </Animated.View>
            ))}
          </View>
        </Section>
        {others.length > 0 && (
          <Section title="Recent, not saved">
            <View style={{ gap: 8 }}>
              {others.slice(0, 8).map((c) => (
                <Animated.View key={c.id} layout={LinearTransition.duration(320)}>
                  <Row
                    leading={<Avatar c={c} size={40} radius={12} />}
                    title={c.name}
                    subtitle={shortAddr(c.address)}
                    chevron={false}
                    right={
                      <Chip
                        label="Save"
                        icon="plus"
                        onPress={() => {
                          setAddr(c.address);
                          setAdding(true);
                        }}
                      />
                    }
                  />
                </Animated.View>
              ))}
            </View>
          </Section>
        )}
        {adding ? (
          <Animated.View entering={rise()} style={{ gap: 10 }}>
            <View style={{ height: 52, borderRadius: 18, paddingHorizontal: 16, backgroundColor: 'rgba(255,255,255,0.06)', justifyContent: 'center' }}>
              <TextInput value={name} onChangeText={setName} placeholder="Name" placeholderTextColor={colors.w40} autoCapitalize="words" maxLength={32} style={{ color: '#fff', fontFamily: 'Onest_400Regular', fontSize: 15 }} />
            </View>
            <View style={{ height: 52, borderRadius: 18, paddingHorizontal: 16, backgroundColor: 'rgba(255,255,255,0.06)', justifyContent: 'center' }}>
              <TextInput value={addr} onChangeText={setAddr} placeholder="Solana address" placeholderTextColor={colors.w40} autoCapitalize="none" autoCorrect={false} style={{ color: '#fff', fontFamily: 'Onest_400Regular', fontSize: 15 }} />
            </View>
            {!!a && !valid && (
              <T v="caption" color="#FFB3A8">
                {a === w.walletAddress ? 'That’s your own wallet address.' : 'That isn’t a valid Solana address.'}
              </T>
            )}
            <Button label="Save contact" kind="accent" icon="check" disabled={!name.trim() || !valid} onPress={submit} />
          </Animated.View>
        ) : (
          <Button label="Add a contact" kind="ghost" icon="plus" onPress={() => setAdding(true)} />
        )}
      </ScrollView>
    </Screen>
  );
}
