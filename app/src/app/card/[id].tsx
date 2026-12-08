import React, { useState } from 'react';
import { Dimensions, ScrollView, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import Animated, { FadeInDown, interpolate, useAnimatedStyle, useSharedValue, withSpring, ZoomIn } from 'react-native-reanimated';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Row, Section, TopBar } from '@/components/Bits';
import { BankCard } from '@/components/BankCard';
import { useNow } from '@/components/Effects';
import { useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { countdown } from '@/lib/format';
import { haptic } from '@/lib/haptics';
import { toast } from '@/components/Toast';
import { humanError } from '@/chain/rpc';
import { rise, pop } from '@/lib/motion';

const { width: SW } = Dimensions.get('window');

/** Card detail: the card tilts in 3D under your finger and springs back. Rename, lost card, removal rules. */
export default function CardDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const w = useWallet();
  const now = useNow();
  const card = w.cards.find((c) => c.id === id);
  const [name, setName] = useState(card?.nickname ?? '');
  const rx = useSharedValue(0);
  const ry = useSharedValue(0);
  const pan = usePanGesture({
    onUpdate: (e) => {
      ry.value = Math.max(-1, Math.min(1, e.translationX / 160));
      rx.value = Math.max(-1, Math.min(1, -e.translationY / 160));
    },
    onDeactivate: () => {
      rx.value = withSpring(0, { damping: 18, stiffness: 140 });
      ry.value = withSpring(0, { damping: 18, stiffness: 140 });
    },
  });
  const tilt = useAnimatedStyle(() => ({
    transform: [{ perspective: 900 }, { rotateX: `${rx.value * 18}deg` }, { rotateY: `${ry.value * 22}deg` }, { scale: 1 + Math.abs(rx.value + ry.value) * 0.02 }],
  }));
  const shine = useAnimatedStyle(() => ({ opacity: interpolate(Math.abs(rx.value) + Math.abs(ry.value), [0, 1.4], [0, 0.35]), transform: [{ translateX: ry.value * 120 }, { translateY: -rx.value * 60 }] }));
  const [busy, setBusy] = useState(false);
  if (!card) return null;
  const only = w.activeCards.length <= 1;
  const run = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
    } catch (e) {
      toast.error(humanError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen gradient="dark" glows={[{ x: SW / 2, y: 200, size: 460, color: card.theme === 'teal' ? '#2F8F8A' : '#C4161C', opacity: 0.45 }]}>
      <TopBar title={card.nickname} />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <View style={{ alignItems: 'center', marginTop: 12 }}>
          <GestureDetector gesture={pan}>
            <Animated.View entering={pop()} style={tilt}>
              <BankCard card={{ ...card, nickname: name || card.nickname }} width={SW - 40} live />
              <Animated.View pointerEvents="none" style={[{ position: 'absolute', top: 0, left: 40, width: 160, height: 220, borderRadius: 120, backgroundColor: '#fff' }, shine]} />
            </Animated.View>
          </GestureDetector>
          <T v="caption" color={colors.w40} style={{ marginTop: 14 }}>
            Drag the card to tilt it
          </T>
        </View>
        <View style={{ paddingHorizontal: 20, gap: 22, marginTop: 20 }}>
          <Animated.View entering={rise(100)} style={{ flexDirection: 'row', gap: 10 }}>
            {[
              [card.last4, 'key fingerprint'],
              [card.kind === 'test' ? 'Test' : 'Bank', 'card type'],
              [card.status === 'active' ? 'Active' : countdown((card.readyAt ?? now) - now).short, card.status === 'active' ? 'status' : card.status === 'pending' ? 'until active' : 'until removed'],
            ].map(([a, b]) => (
              <View key={b} style={{ flex: 1, padding: 14, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.06)', gap: 2 }}>
                <T v="title17">{a}</T>
                <T v="caption" color={colors.w55}>
                  {b}
                </T>
              </View>
            ))}
          </Animated.View>
          <Section title="Nickname">
            <View style={{ height: 52, borderRadius: 18, paddingHorizontal: 16, backgroundColor: 'rgba(255,255,255,0.06)', justifyContent: 'center' }}>
              <TextInput
                value={name}
                onChangeText={setName}
                onEndEditing={() => {
                  if (name.trim()) {
                    w.renameCard(card.id, name.trim());
                    haptic.select();
                  }
                }}
                style={{ color: '#fff', fontFamily: 'Onest_500Medium', fontSize: 15 }}
                maxLength={20}
              />
            </View>
            <T v="caption" color={colors.w40}>
              {card.kind === 'test'
                ? 'A devnet test card: a key on this phone that signs like a bank card. Not a real second factor.'
                : 'The nickname is stored on this phone only. Your card number is never read or stored.'}
            </T>
          </Section>
          {card.status === 'active' ? (
            <Section title="Lost this card?">
              <View style={{ gap: 8 }}>
                <Row
                  icon="card"
                  title="Remove now"
                  subtitle={only ? 'This phone + a card tap · instant · then add a new card' : 'This phone + a tap of any of your cards · instant'}
                  onPress={() => router.push({ pathname: '/confirm-tap', params: { purpose: 'remove-card', id: card.id } })}
                />
                <Row
                  icon="key"
                  tone="amber"
                  title="Remove with recovery phrase"
                  subtitle={w.recovery === 'active' ? 'Card lost and no other card at hand · this phone + your 12 words · instant' : 'No recovery phrase set on this wallet'}
                  onPress={
                    w.recovery === 'active'
                      ? () => {
                          haptic.warning();
                          router.push({ pathname: '/use-phrase', params: { purpose: 'remove-card', id: card.id } });
                        }
                      : undefined
                  }
                />
              </View>
            </Section>
          ) : (
            <Button
              label={card.status === 'pending' ? 'Cancel adding this card' : 'Keep this card'}
              kind="danger"
              showIcon={false}
              loading={busy}
              onPress={() =>
                card.status === 'pending' && card.action
                  ? run(async () => {
                      await w.cancelAction(card.action!);
                      router.back();
                    }, 'Stopped. The card was not added.')
                  : router.push({ pathname: '/confirm-tap', params: { purpose: 'cancel-removal', id: card.id } })
              }
            />
          )}
        </View>
      </ScrollView>
    </Screen>
  );
}
