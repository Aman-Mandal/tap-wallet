import React, { useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { router } from 'expo-router';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Body, Chip, TopBar } from '@/components/Bits';
import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { TapScene } from '@/components/TapScene';
import { BankCard } from '@/components/BankCard';
import { HourglassHero } from '@/components/Heroes';
import { useReadCard, useSignTap, type ReadInfo } from '@/lib/useCardTap';
import { useActionTap } from '@/lib/useActionTap';
import { PhraseEntry } from '@/components/PhraseEntry';
import type { Keypair } from '@solana/web3.js';
import { useWallet } from '@/lib/store';
import { humanError } from '@/chain/rpc';
import { deleteTestCard, type CardKind } from '@/chain/card';
import { TEST_CARDS } from '@/chain/config';
import { Buffer, hex, sha256 } from '@/chain/bytes';
import * as V from '@/chain/vault';
import { colors } from '@/lib/theme';
import { rise, pop } from '@/lib/motion';
import type { Card } from '@/lib/mock';

/**
 * Adding a later card (security finding C1): (1) read the new card's key, (2) tap one of your existing cards to approve.
 * card-vault then holds it for enroll_delay (24 h for new wallets); any of your cards or this phone can stop it. After that this phone
 * activates it automatically on the next refresh.
 */
export default function AddCard() {
  const w = useWallet();
  const [stage, setStage] = useState<'read' | 'approve' | 'sending' | 'pending' | 'failed'>('read');
  const [key, setKey] = useState<{ modulus: Buffer; kind: CardKind; keyHash: string; info?: ReadInfo } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [withPhrase, setWithPhrase] = useState(false);
  const full = w.cards.filter((c) => c.status !== 'pending').length >= 4;

  const read = useReadCard({
    onKey: async ({ modulus, kind, info }) => {
      const keyHash = hex(sha256(modulus));
      if (w.cards.some((c) => c.id === keyHash)) {
        read.setError(w.cards.find((c) => c.id === keyHash)?.status === 'pending' ? 'This card is already waiting to be added.' : 'This card is already on your wallet.');
        read.setPhase('error');
        return;
      }
      setKey({ modulus, kind, keyHash, info });
      setTimeout(() => setStage('approve'), 500);
    },
  });

  const v = w.keys;
  const nonce = w.chain?.config.actionNonce;
  const action = useMemo(() => (v && nonce !== undefined ? V.nextActionPda(v, nonce) : null), [v, nonce]);
  // Only once the new card is read: plain cards get the challenge at once, amount-0 cards lock the action on-chain first.
  const purpose = useMemo(() => (action && key && stage === 'approve' ? V.purpose.start(action, V.KIND.ADD_CARD, Buffer.from(key.keyHash, 'hex')) : null), [action, key, stage]);
  const at = useActionTap(purpose);
  const challenge = at.challenge;
  const approve = useSignTap({
    challenge: stage === 'approve' ? challenge : null,
    cards: w.tapCards,
    locked: at.locked,
    country: w.tapPlan.country,
    onTap: async (r) => {
      if (!key || !action) return;
      setStage('sending');
      try {
        await w.startAddCard(key.modulus, { kind: key.kind, nickname: key.kind === 'test' ? 'Test card' : 'New card', theme: key.kind === 'test' ? 'graphite' : 'teal', ...key.info }, r, action);
        setStage('pending');
      } catch (e) {
        setErr(humanError(e));
        setStage('failed');
      }
    },
  });

  const preview: Card = {
    id: 'new',
    kind: key?.kind ?? (read.nfc === 'ready' ? 'nfc' : 'test'),
    bank: (key?.kind ?? (read.nfc === 'ready' ? 'nfc' : 'test')) === 'test' ? 'Test card' : 'Bank card',
    nickname: key?.kind === 'test' ? 'Test card' : 'New card',
    last4: key ? key.keyHash.slice(0, 4).toUpperCase() : '••••',
    theme: key?.kind === 'test' ? 'graphite' : 'teal',
    status: 'pending',
    approvals: 0,
    addedAt: 0,
  };
  const approver = w.activeCards.find((c) => c.status === 'active') ?? w.activeCards[0];

  // Lost every card (or none at hand): approve the new card with this phone + the recovery phrase instead of a tap.
  const approveWithPhrase = async (k: Keypair) => {
    if (!key || !action) return;
    setStage('sending');
    try {
      await w.startAddCard(key.modulus, { kind: key.kind, nickname: key.kind === 'test' ? 'Test card' : 'New card', theme: key.kind === 'test' ? 'graphite' : 'teal', ...key.info }, { recovery: k }, action);
      setStage('pending');
    } catch (e) {
      setErr(humanError(e));
      setStage('failed');
    }
  };
  if (withPhrase && (stage === 'approve' || stage === 'sending'))
    return (
      <Screen gradient="night">
        <TopBar title="Approve with recovery phrase" onBack={() => setWithPhrase(false)} />
        <Body>
          <T v="body" color={colors.w64} style={{ marginTop: 10 }}>
            No card at hand? This phone + your 12 words approve the new card. It becomes active in {w.waits.card}, and the phrase is
            then retired, so you’ll make a new one.
          </T>
          <View style={{ marginTop: 20 }}>
            <PhraseEntry expected={w.recoveryKey} busy={stage === 'sending'} cta="Approve new card" onKey={approveWithPhrase} />
          </View>
        </Body>
      </Screen>
    );

  if (full && stage === 'read')
    return (
      <Screen gradient="dark">
        <TopBar title="Add a card" />
        <Body footer={<Button label="Back" kind="ghost" showIcon={false} onPress={() => router.back()} />}>
          <View style={{ gap: 10, marginTop: 30 }}>
            <T v="h1">You have 4 cards</T>
            <T v="body" color={colors.w64}>
              That’s the most a wallet can have. Remove one first to add another.
            </T>
          </View>
        </Body>
      </Screen>
    );

  if (stage === 'pending' || stage === 'failed')
    return (
      <Screen gradient={stage === 'pending' ? ['#7A3A0C', '#3A1A06', '#1A0B03'] : 'dark'} glows={[{ x: 200, y: 220, size: 420, color: '#F2A93B', opacity: stage === 'pending' ? 0.35 : 0.1 }]}>
        <TopBar left={null} />
        <Body
          pad={0}
          footerPad={0}
          footer={
            <Animated.View entering={FadeIn.delay(400)} style={{ paddingHorizontal: 20, gap: 10 }}>
              {stage === 'failed' && (
                <Button
                  label="Try again"
                  icon="refresh"
                  onPress={() => {
                    setStage('approve');
                    if (at.locked) at.relock(); // a locked code is single-use and expires: lock again
                    else approve.retry();
                  }}
                />
              )}
              <Button
                label={stage === 'pending' ? 'Done' : 'Close'}
                kind={stage === 'pending' ? 'dark' : 'ghost'}
                showIcon={false}
                onPress={() => {
                  if (stage === 'failed' && key?.kind === 'test') deleteTestCard(key.keyHash);
                  router.back();
                }}
              />
            </Animated.View>
          }
        >
          <View style={{ alignItems: 'center', marginTop: 10 }}>{stage === 'pending' ? <HourglassHero size={110} /> : <Icon name="close" size={64} color="#FF8A73" />}</View>
          <View style={{ alignItems: 'center', marginTop: stage === 'pending' ? -20 : 10 }}>
            <Animated.View entering={pop(200)}>
              <BankCard card={preview} width={260} />
            </Animated.View>
          </View>
          <View style={{ paddingHorizontal: 20, marginTop: 26, gap: 10 }}>
            <Animated.View entering={rise(300)}>{stage === 'pending' ? <Chip label={`Active in ${w.waits.card}`} icon="clock" tone="amber" /> : <Chip label="Not added" icon="info" tone="amber" />}</Animated.View>
            <Animated.View entering={rise(360)}>
              <T v="h1">{stage === 'pending' ? 'Your new card is on its way' : 'That didn’t work'}</T>
            </Animated.View>
            <Animated.View entering={rise(420)}>
              <T v="body" color={stage === 'pending' ? colors.w64 : '#FFB3A8'}>
                {stage === 'pending'
                  ? `New cards wait ${w.waits.card} so someone holding your phone can’t quietly add their own card. You can stop it from Security any time before then.`
                  : err}
              </T>
            </Animated.View>
          </View>
        </Body>
      </Screen>
    );

  const step2 = stage === 'approve' || stage === 'sending';
  const phase = step2 ? (stage === 'sending' ? 'read' : approve.phase) : read.phase;
  // noNfc = test-card mode (dev builds only); cantRead = a tester's phone without NFC (no test cards offered).
  const noNfc = read.nfc === 'unavailable' && TEST_CARDS;
  const cantRead = read.nfc === 'unavailable' && !TEST_CARDS;
  const title = step2
    ? stage === 'sending'
      ? 'Confirming on Solana…'
      : approve.method === 'none'
        ? 'Your card needs NFC'
        : phase === 'error'
          ? 'Card not read'
          : phase === 'read'
            ? 'Approved'
            : approve.method === 'test'
              ? 'Approve with your\ntest card'
              : 'Now tap one of your\ncurrent cards'
    : phase === 'error'
      ? 'Card not read'
      : phase === 'reading'
        ? noNfc
          ? 'Creating test card…'
          : 'Reading…'
        : phase === 'read'
          ? 'Card read'
          : cantRead
            ? 'This phone can’t\nread cards'
            : noNfc
            ? 'Add a test card'
            : 'Hold the new card to the\nback of your phone';
  const sub = step2
    ? phase === 'error'
      ? approve.error
      : approve.method === 'test'
        ? 'Test card (devnet) · tap the phone'
        : `${approver?.nickname ?? 'Any card'} approves adding the new one`
    : phase === 'error'
      ? read.error
      : cantRead
        ? 'Adding a card needs an Android phone with NFC.'
        : noNfc
          ? 'This phone can’t read bank cards in this app. Create a devnet test card.'
          : read.nfc === 'off'
            ? 'Turn on NFC in your phone settings, then come back.'
            : `It becomes active after ${w.waits.card}`;

  return (
    <Screen gradient="night" glows={[{ x: 200, y: 360, size: 360, color: '#C4161C', opacity: 0.45 }]}>
      <TopBar title={step2 ? 'Approve new card' : 'Add a card'} />
      <Press onPress={step2 ? (approve.method === 'test' ? approve.tapTest : undefined) : noNfc ? read.useTestCard : undefined} hapticKind="none" scaleTo={1} style={{ alignItems: 'center' }}>
        <TapScene card={step2 && approver ? approver : preview} phase={phase} />
      </Press>
      <Animated.View key={title} entering={rise()} exiting={FadeOut.duration(100)} style={{ alignItems: 'center', gap: 8, paddingHorizontal: 20 }}>
        <T v="title22" center style={{ fontSize: 26, lineHeight: 32 }}>
          {title}
        </T>
        {stage === 'sending' ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', paddingHorizontal: 10 }}>
            {!step2 && phase !== 'error' && <Icon name="info" size={14} color={colors.amber} />}
            <T v="caption" color={phase === 'error' ? '#FFB3A8' : step2 ? colors.w64 : '#FFD49A'} center>
              {sub}
            </T>
          </View>
        )}
      </Animated.View>
      <View style={{ flex: 1 }} />
      <View style={{ paddingHorizontal: 20, gap: 10 }}>
        {phase === 'error' ? (
          <Button label="Try again" icon="refresh" onPress={step2 ? (at.locked ? at.relock : approve.retry) : noNfc ? read.useTestCard : read.retry} />
        ) : step2 ? (
          <>
            {approve.method === 'test' && stage === 'approve' ? <Button label="Approve with test card" kind="accent" icon="card" onPress={approve.tapTest} disabled={approve.phase !== 'waiting' || !challenge} /> : null}
            {stage === 'approve' && w.recovery === 'active' && (
              <Press onPress={() => setWithPhrase(true)} hapticKind="select" style={{ alignSelf: 'center', padding: 8 }}>
                <T v="caption" color={colors.w55}>
                  Lost your card? Use your recovery phrase instead
                </T>
              </Press>
            )}
          </>
        ) : noNfc ? (
          <Button label="Create test card" kind="accent" icon="card" onPress={read.useTestCard} disabled={read.phase === 'reading'} />
        ) : TEST_CARDS ? (
          <Press onPress={read.useTestCard} hapticKind="select" style={{ alignSelf: 'center', padding: 8 }}>
            <T v="caption" color={colors.w55}>
              Use a devnet test card instead
            </T>
          </Press>
        ) : null}
        {stage !== 'sending' && (
          <Button
            label="Cancel"
            kind="ghost"
            showIcon={false}
            onPress={() => {
              if (key?.kind === 'test') deleteTestCard(key.keyHash);
              router.back();
            }}
          />
        )}
      </View>
    </Screen>
  );
}
