import React, { useEffect, useState } from 'react';
import { BackHandler, View } from 'react-native';
import { router } from 'expo-router';
import Animated, { FadeOut } from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Body, Chip, TopBar } from '@/components/Bits';
import { TapScene } from '@/components/TapScene';
import { BankCard } from '@/components/BankCard';
import { Burst } from '@/components/Effects';
import { Press } from '@/components/Press';
import { Icon } from '@/components/Icon';
import { useReadCard, type ReadInfo } from '@/lib/useCardTap';
import { useWallet } from '@/lib/store';
import { humanError } from '@/chain/rpc';
import { toast } from '@/components/Toast';
import { TEST_CARDS } from '@/chain/config';
import { hex, sha256, type Buffer } from '@/chain/bytes';
import type { CardKind } from '@/chain/card';
import { colors, compact, screen } from '@/lib/theme';
import { rise, pop } from '@/lib/motion';
import type { Card } from '@/lib/mock';

const NAMES = ['Daily card', 'Salary card', 'Main card', 'Spending'];

/** First card: read its public key (NFC) or create a devnet test card, then ONE tx creates the wallet with it. */
export default function EnrollCard() {
  const w = useWallet();
  const [stage, setStage] = useState<'tap' | 'creating' | 'failed' | 'added'>('tap');
  const [key, setKey] = useState<{ modulus: Buffer; kind: CardKind; info?: ReadInfo } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [nick, setNick] = useState(NAMES[0]);

  const create = async (k: { modulus: Buffer; kind: CardKind; info?: ReadInfo }) => {
    setKey(k);
    setStage('creating');
    setErr(null);
    try {
      const r = await w.createWallet(k.modulus, { kind: k.kind, nickname: k.kind === 'test' ? 'Test card' : NAMES[0], theme: k.kind === 'test' ? 'graphite' : 'crimson', ...k.info });
      if (r.existing) {
        toast.info('This phone already has a wallet. Opening it.');
        router.replace('/onboarding/backup');
        return;
      }
      setNick(k.kind === 'test' ? 'Test card' : NAMES[0]);
      setStage('added');
    } catch (e) {
      setErr(humanError(e));
      setStage('failed');
    }
  };
  const tap = useReadCard({ onKey: create });
  // While the wallet is being created or exists, Android back must not lead into onboarding again.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => stage === 'creating' || stage === 'added');
    return () => sub.remove();
  }, [stage]);
  // Came back here although this phone already has a wallet: continue where onboarding left off.
  useEffect(() => {
    if (w.hasWallet && stage === 'tap') router.replace('/onboarding/backup');
  }, [w.hasWallet, stage]);
  const kind = key?.kind ?? (tap.nfc === 'ready' ? 'nfc' : 'test');
  const card: Card = {
    id: 'new',
    kind,
    bank: kind === 'test' ? 'Test card' : 'Bank card',
    nickname: nick,
    last4: key ? hex(sha256(key.modulus)).slice(0, 4).toUpperCase() : '••••',
    theme: kind === 'test' ? 'graphite' : 'crimson',
    status: 'active',
    approvals: 0,
    addedAt: 0,
  };

  if (stage !== 'tap')
    return (
      <Screen gradient="send" locations={[0, 0.3, 0.55, 0.75, 1]} glows={[{ x: 200, y: 260, size: 460, color: '#FF6B57', opacity: 0.45 }]}>
        {stage === 'added' && <Burst originY={280} />}
        <TopBar left={null} />
        <Body
          footer={
            stage === 'added' ? (
              <Button
                label="Continue"
                onPress={() => {
                  const id = key ? hex(sha256(key.modulus)) : '';
                  if (id) w.renameCard(id, nick);
                  router.push('/onboarding/backup');
                }}
              />
            ) : stage === 'failed' ? (
              <>
                <Button label="Try again" icon="refresh" onPress={() => key && create(key)} />
                <Button label="Use a different card" kind="ghost" showIcon={false} onPress={() => setStage('tap')} />
              </>
            ) : (
              <Button label="Creating your wallet…" loading onPress={() => {}} />
            )
          }
        >
          <View style={{ alignItems: 'center', marginTop: compact ? 4 : 20 }}>
            <Animated.View entering={pop(0, 700)} style={{ opacity: stage === 'creating' ? 0.85 : 1 }}>
              <BankCard card={card} width={screen.w - 56} />
            </Animated.View>
          </View>
          <View style={{ marginTop: compact ? 22 : 34, gap: 8 }}>
            <Animated.View key={stage} entering={rise(150)}>
              {stage === 'added' ? <Chip label="Wallet created · card added" icon="check" tone="green" /> : stage === 'failed' ? <Chip label="Not created" icon="info" tone="amber" /> : <Chip label="Creating on Solana devnet…" icon="clock" tone="amber" />}
            </Animated.View>
            <Animated.View entering={rise(250)}>
              <T v="h1">{stage === 'failed' ? 'That didn’t work' : stage === 'added' ? 'Your wallet is ready' : 'Almost done'}</T>
            </Animated.View>
            <Animated.View entering={rise(320)}>
              <T v="body" color={stage === 'failed' ? '#FFB3A8' : colors.w64}>
                {stage === 'failed'
                  ? err
                  : kind === 'test'
                    ? 'This is a test card: a key on this phone that signs like a bank card. Good for trying the app on devnet — not a real second factor.'
                    : 'Only your card’s public key is used. Your card number never leaves this phone.'}
              </T>
            </Animated.View>
            {stage === 'added' && (
              <Animated.View entering={rise(400)} style={{ marginTop: 14, gap: 10 }}>
                <T v="label" color={colors.w55}>
                  Name this card
                </T>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {(kind === 'test' ? ['Test card', ...NAMES] : NAMES).map((n) => (
                    <Chip key={n} label={n} onPress={() => setNick(n)} active={n === nick} />
                  ))}
                </View>
              </Animated.View>
            )}
          </View>
        </Body>
      </Screen>
    );

  // noNfc = test-card mode (dev builds only); cantRead = a tester's phone without NFC (no test cards offered).
  const noNfc = tap.nfc === 'unavailable' && TEST_CARDS;
  const cantRead = tap.nfc === 'unavailable' && !TEST_CARDS;
  return (
    <Screen gradient="night" glows={[{ x: 200, y: 360, size: 360, color: '#C4161C', opacity: 0.45 }]}>
      <TopBar title="Add your bank card" />
      <Press onPress={noNfc ? tap.useTestCard : undefined} hapticKind="none" scaleTo={1} style={{ alignItems: 'center', marginTop: 4 }}>
        <TapScene card={card} phase={tap.phase} />
      </Press>
      <View style={{ paddingHorizontal: 20, alignItems: 'center', gap: 8 }}>
        <Animated.View key={tap.phase + tap.nfc} entering={rise()} exiting={FadeOut.duration(120)} style={{ alignItems: 'center', gap: 8 }}>
          <T v="title22" center style={{ fontSize: 26, lineHeight: 32 }}>
            {tap.phase === 'error' ? 'Card not read' : tap.phase === 'reading' ? (noNfc ? 'Creating test card…' : 'Reading your card…') : tap.phase === 'read' ? 'Card read' : cantRead ? 'This phone can’t\nread cards' : noNfc ? 'Use a test card' : 'Hold your card to the\nback of your phone'}
          </T>
          <T v="body" color={tap.phase === 'error' ? '#FFB3A8' : colors.w64} center>
            {tap.phase === 'error'
              ? tap.error
              : tap.phase === 'reading'
                ? 'Keep it still for a second'
                : cantRead
                  ? 'This app needs an Android phone with NFC to read your bank card.'
                  : noNfc
                  ? 'This phone can’t read bank cards in this app (iPhone or Expo Go). Tap the phone to create a devnet test card.'
                  : tap.nfc === 'off'
                    ? 'Turn on NFC in your phone settings first.'
                    : 'Most contactless Visa debit cards work'}
          </T>
        </Animated.View>
      </View>
      <View style={{ flex: 1 }} />
      <View style={{ paddingHorizontal: 20, gap: 10 }}>
        {tap.phase === 'error' && !noNfc && <Button label="Try again" icon="refresh" onPress={tap.retry} />}
        {noNfc ? (
          <Button label="Create test card" kind="accent" icon="card" onPress={tap.useTestCard} disabled={tap.phase === 'reading'} />
        ) : !TEST_CARDS ? null : (
          <Press onPress={tap.useTestCard} hapticKind="select" style={{ alignSelf: 'center', padding: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Icon name="code" size={14} color={colors.w55} />
              <T v="caption" color={colors.w55}>
                Use a devnet test card instead
              </T>
            </View>
          </Press>
        )}
      </View>
    </Screen>
  );
}
