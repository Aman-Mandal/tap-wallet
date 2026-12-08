import React, { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { router } from 'expo-router';
import Animated, { FadeOut } from 'react-native-reanimated';
import type { Keypair } from '@solana/web3.js';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Body, Chip, TopBar } from '@/components/Bits';
import { Icon } from '@/components/Icon';
import { PhraseEntry } from '@/components/PhraseEntry';
import { TapScene } from '@/components/TapScene';
import { useReadCard, useSignTap, type TapCard } from '@/lib/useCardTap';
import { useWallet } from '@/lib/store';
import { humanError } from '@/chain/rpc';
import { hex, sha256, type Buffer } from '@/chain/bytes';
import { colors } from '@/lib/theme';
import { rise } from '@/lib/motion';
import type { Card } from '@/lib/mock';

type Step = 'intro' | 'phrase' | 'finding' | 'read' | 'sign' | 'sending';
const cardShown = (id = 'new'): Card => ({ id, kind: 'nfc', bank: 'Bank card', nickname: 'Your card', last4: id === 'new' ? '••••' : id.slice(0, 4).toUpperCase(), theme: 'teal', status: 'active', approvals: 0, addedAt: 0 });

/**
 * Lost phone → this NEW phone. Recovery phrase (typed, memory only) finds the wallet, one of its cards + the phrase
 * start "move the wallet to this phone" (card-vault ReplaceOwner). After the wallet's wait (24 h for new wallets) this
 * phone finishes it: the old phone key is removed and the phrase is used up. Any of the user's cards can stop it.
 */
export default function Restore() {
  const w = useWallet();
  const [step, setStep] = useState<Step>('intro');
  const [err, setErr] = useState<string | null>(null);
  const [wait, setWait] = useState('24 h');
  const [sign, setSign] = useState<{ challenge: Buffer; locked: boolean; card: TapCard; country: string } | null>(null);

  const back = () => {
    w.restoreCancel();
    if (router.canGoBack()) router.back();
    else router.replace('/welcome');
  };

  const onPhrase = async (k: Keypair) => {
    setErr(null);
    setStep('finding');
    try {
      const r = await w.restoreFind(k);
      setWait(r.waits);
      setStep('read');
    } catch (e) {
      setErr(humanError(e));
      setStep('phrase');
    }
  };

  if (step === 'intro')
    return (
      <Screen gradient="night" glows={[{ x: 200, y: 200, size: 400, color: '#C4161C', opacity: 0.4 }]}>
        <TopBar onBack={back} />
        <Body footer={<Button label="I have both" kind="accent" icon="key" onPress={() => setStep('phrase')} />}>
          <View style={{ gap: 10, marginTop: 16 }}>
            <Animated.View entering={rise(0)}>
              <Chip label="Lost or new phone" icon="phone" tone="amber" />
            </Animated.View>
            <Animated.View entering={rise(80)}>
              <T v="h1">Move your wallet to this phone</T>
            </Animated.View>
            <Animated.View entering={rise(150)}>
              <T v="body" color={colors.w64}>
                You need your 12-word recovery phrase and one of your bank cards.
              </T>
            </Animated.View>
          </View>
          <View style={{ gap: 12, marginTop: 26 }}>
            {[
              ['key', 'Type your recovery phrase. It stays on this phone and is never stored.'],
              ['card', 'Tap one of your cards to confirm it’s you.'],
              ['clock', 'Your wallet moves here after a safety wait (24 h for new wallets). Any of your cards can stop it.'],
              ['lock', 'Your old phone is then removed from the wallet, and you make a new recovery phrase.'],
            ].map(([icon, line], i) => (
              <Animated.View key={i} entering={rise(220 + i * 60)} style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
                <Icon name={icon as 'key'} size={18} color={colors.coral} />
                <T v="body" color={colors.w64} style={{ flex: 1 }}>
                  {line}
                </T>
              </Animated.View>
            ))}
          </View>
        </Body>
      </Screen>
    );

  if (step === 'phrase' || step === 'finding')
    return (
      <Screen gradient="night">
        <TopBar title="Your recovery phrase" onBack={() => setStep('intro')} />
        <Body>
          <T v="body" color={colors.w64} style={{ marginTop: 6 }}>
            Type the 12 words from your paper, in order, separated by spaces.
          </T>
          <View style={{ marginTop: 18 }}>
            <PhraseEntry expected={null} anyWallet busy={step === 'finding'} cta={step === 'finding' ? 'Finding your wallet…' : 'Find my wallet'} onKey={onPhrase} />
          </View>
          {err && (
            <T v="caption" color="#FFB3A8" style={{ marginTop: 14 }}>
              {err}
            </T>
          )}
        </Body>
      </Screen>
    );

  if (step === 'read')
    return (
      <ReadStep
        wait={wait}
        onBack={back}
        onRead={async (modulus, info) => {
          const r = await w.restoreChallenge(modulus, info);
          setSign({ challenge: r.challenge, locked: r.locked, card: { keyHash: r.card.keyHash, modulus: r.card.modulus, lastAtc: r.card.lastAtc, kind: 'nfc', nickname: 'Your card' }, country: info.country });
          setStep('sign');
        }}
      />
    );

  return (
    <SignStep
      sign={sign!}
      wait={wait}
      onBack={back}
      onSigned={async (r) => {
        await w.restoreStart(r);
        router.replace('/restore/wait');
      }}
    />
  );
}

/** First tap: which of the wallet's cards this is, and how it signs (read on this phone, never sent). */
function ReadStep({ wait, onBack, onRead }: { wait: string; onBack: () => void; onRead: (modulus: Buffer, info: { sig: 'fdda' | 'zero' | 'ia'; country: string; currency: string }) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const read = useReadCard({
    onKey: async ({ modulus, info }) => {
      if (!info) return;
      setBusy(true);
      try {
        await onRead(modulus, info);
      } catch (e) {
        read.setError(humanError(e));
        read.setPhase('error');
      } finally {
        setBusy(false);
      }
    },
  });
  const noNfc = read.nfc === 'unavailable';
  return (
    <Screen gradient="night" glows={[{ x: 200, y: 360, size: 360, color: '#C4161C', opacity: 0.45 }]}>
      <TopBar title="Found your wallet" onBack={onBack} />
      <View style={{ alignItems: 'center' }}>
        <TapScene card={cardShown()} phase={busy ? 'read' : read.phase} />
      </View>
      <Animated.View key={read.phase + String(busy)} entering={rise()} exiting={FadeOut.duration(100)} style={{ alignItems: 'center', gap: 8, paddingHorizontal: 20 }}>
        <T v="title22" center>
          {busy ? 'Getting ready…' : noNfc ? 'This phone can’t read cards' : read.phase === 'error' ? 'Card not read' : read.phase === 'reading' ? 'Reading…' : 'Tap one of your cards'}
        </T>
        <T v="body" color={read.phase === 'error' ? '#FFB3A8' : colors.w64} center>
          {busy
            ? 'Preparing the move to this phone'
            : noNfc
              ? 'Recovery needs an Android phone with NFC.'
              : read.phase === 'error'
                ? read.error
                : read.nfc === 'off'
                  ? 'Turn on NFC in your phone settings.'
                  : `Hold it to the back of your phone. Your wallet moves here after ${wait}.`}
        </T>
        {busy && <ActivityIndicator color="#fff" style={{ marginTop: 6 }} />}
      </Animated.View>
      <View style={{ flex: 1 }} />
      <View style={{ paddingHorizontal: 20 }}>{read.phase === 'error' && <Button label="Try again" icon="refresh" onPress={read.retry} />}</View>
    </Screen>
  );
}

/** Second tap: the card signs "move this wallet to this phone"; the phrase co-signs on chain. */
function SignStep({ sign, wait, onBack, onSigned }: { sign: { challenge: Buffer; locked: boolean; card: TapCard; country: string }; wait: string; onBack: () => void; onSigned: (r: { keyHash: string; tap: import('@/chain/card').Tap }) => Promise<void> }) {
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const tap = useSignTap({
    challenge: sign.challenge,
    cards: [sign.card],
    locked: sign.locked,
    country: sign.country,
    onTap: async (r) => {
      setSending(true);
      setErr(null);
      try {
        await onSigned(r);
      } catch (e) {
        setErr(humanError(e));
        setSending(false);
      }
    },
  });
  const phase = tap.phase;
  return (
    <Screen gradient="night" glows={[{ x: 200, y: 360, size: 360, color: '#C4161C', opacity: 0.45 }]}>
      <TopBar title="Confirm it’s you" onBack={onBack} />
      <View style={{ alignItems: 'center' }}>
        <TapScene card={cardShown(hex(sha256(sign.card.modulus)))} phase={sending ? 'read' : phase} />
      </View>
      <Animated.View key={phase + String(sending) + String(!!err)} entering={rise()} exiting={FadeOut.duration(100)} style={{ alignItems: 'center', gap: 8, paddingHorizontal: 20 }}>
        <T v="title22" center>
          {err ? 'That didn’t work' : sending ? 'Starting the move…' : phase === 'error' ? 'Card not read' : phase === 'read' ? 'Card read' : 'Tap the same card again'}
        </T>
        <T v="body" color={err || phase === 'error' ? '#FFB3A8' : colors.w64} center>
          {err ?? (sending ? 'Confirming on Solana' : phase === 'error' ? tap.error : `This approves moving your wallet to this phone. It happens after ${wait}.`)}
        </T>
        {sending && <ActivityIndicator color="#fff" style={{ marginTop: 6 }} />}
      </Animated.View>
      <View style={{ flex: 1 }} />
      <View style={{ paddingHorizontal: 20, gap: 10 }}>
        {(phase === 'error' || err) && (
          <Button
            label="Try again"
            icon="refresh"
            onPress={() => {
              setErr(null);
              tap.retry();
            }}
          />
        )}
      </View>
    </Screen>
  );
}
