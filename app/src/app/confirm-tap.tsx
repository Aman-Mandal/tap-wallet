import React, { useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { PublicKey } from '@solana/web3.js';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { TopBar } from '@/components/Bits';
import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { TapScene } from '@/components/TapScene';
import { useSignTap } from '@/lib/useCardTap';
import { useActionTap } from '@/lib/useActionTap';
import { useWallet } from '@/lib/store';
import { humanError } from '@/chain/rpc';
import * as V from '@/chain/vault';
import { colors } from '@/lib/theme';
import { rise, pop } from '@/lib/motion';
import type { Tap } from '@/chain/card';

type Purpose = 'unfreeze' | 'remove-card' | 'cancel-removal' | 'set-recovery' | 'cancel-move';

const COPY: Record<Purpose, { title: string; sub: string; done: string; doneSub: string }> = {
  unfreeze: { title: 'Unfreeze needs two factors', sub: 'This phone + one of your cards', done: 'Wallet unfrozen', doneSub: 'Sends work again.' },
  'remove-card': { title: 'Remove card now', sub: 'Tap any of your cards to confirm', done: 'Card removed', doneSub: 'It can no longer approve payments.' },
  'cancel-removal': { title: 'Keep this card', sub: 'Tap any of your cards to stop the removal', done: 'Removal stopped', doneSub: 'Your card stays active.' },
  'cancel-move': { title: 'Stop the move', sub: 'Tap any of your cards to keep the wallet on this phone', done: 'Move stopped', doneSub: 'Your wallet stays on this phone. If you didn’t start it, someone has your recovery phrase: make a new one in Security.' },
  'set-recovery': { title: 'Confirm your new phrase', sub: 'Tap any of your cards to approve it', done: 'Recovery phrase on its way', doneSub: 'It becomes active after the wait shown in Security. Keep the paper safe.' },
};

/** "Prove a second factor with a card tap" — card-vault action taps (domain emvprobe:card-action:v2), sent on chain. */
export default function ConfirmTap() {
  const { purpose = 'unfreeze', id, key } = useLocalSearchParams<{ purpose: Purpose; id?: string; key?: string }>();
  const w = useWallet();
  const p = (COPY[purpose as Purpose] ? purpose : 'unfreeze') as Purpose;
  const copy = COPY[p];
  const [stage, setStage] = useState<'tap' | 'sending' | 'done' | 'failed'>('tap');
  const [err, setErr] = useState<string | null>(null);
  const target = w.cards.find((c) => c.id === id);
  const targetAction = target?.action;
  const shown = target ?? w.activeCards[0];

  // The challenge depends only on chain state (generation counters / action address), not on which card is tapped.
  const v = w.keys;
  const freezeGen = w.chain?.config.freezeGen;
  const controlGen = w.chain?.config.controlGen;
  const nonce = w.chain?.config.actionNonce;
  const action = useMemo(() => (v && nonce !== undefined ? V.nextActionPda(v, nonce) : null), [v, nonce]);
  const tapPurpose = useMemo(() => {
    if (!v || freezeGen === undefined || controlGen === undefined) return null;
    if (p === 'unfreeze') return V.purpose.unfreeze(freezeGen);
    if (p === 'remove-card' && id) return V.purpose.revoke(v, id, controlGen);
    if (p === 'cancel-removal' && targetAction) return V.purpose.cancel(new PublicKey(targetAction));
    if (p === 'cancel-move' && id) return V.purpose.cancel(new PublicKey(id));
    if (p === 'set-recovery' && key && action) return V.purpose.start(action, V.KIND.SET_BACKUP, new PublicKey(key).toBuffer());
    return null;
  }, [v, freezeGen, controlGen, p, id, targetAction, key, action]);
  // Plain cards: the challenge at once. Cards that sign only amount 0: the action is locked on-chain first.
  const at = useActionTap(tapPurpose);
  const challenge = at.challenge;

  const submit = async (r: { keyHash: string; tap: Tap }) => {
    setStage('sending');
    setErr(null);
    try {
      if (p === 'unfreeze') await w.unfreeze(r);
      else if (p === 'remove-card' && id) await w.revokeCard(id, r);
      else if (p === 'cancel-removal' && target?.action) await w.cancelActionWithCard(target.action, r);
      else if (p === 'cancel-move' && id) await w.cancelActionWithCard(id, r);
      else if (p === 'set-recovery' && key && action) await w.startSetRecovery(new PublicKey(key), r, action);
      setStage('done');
    } catch (e) {
      setErr(humanError(e));
      setStage('failed');
    }
  };
  const tap = useSignTap({ challenge, cards: w.tapCards, onTap: submit, locked: at.locked, country: w.tapPlan.country });

  if (stage === 'done' || stage === 'failed')
    return (
      <Screen gradient={stage === 'done' ? 'send' : 'dark'} locations={stage === 'done' ? [0, 0.3, 0.55, 0.75, 1] : undefined} glows={[{ x: 200, y: 300, size: 420, color: '#FF6B57', opacity: stage === 'done' ? 0.4 : 0.2 }]}>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 18, paddingHorizontal: 20 }}>
          <Animated.View entering={pop()} style={{ width: 110, height: 110, borderRadius: 55, backgroundColor: stage === 'done' ? colors.coral : 'rgba(255,138,115,0.16)', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={stage === 'done' ? 'check' : 'close'} size={52} strokeWidth={2.4} color={stage === 'done' ? '#fff' : '#FF8A73'} />
          </Animated.View>
          <Animated.View entering={rise(150)}>
            <T v="h1" center>
              {stage === 'done' ? copy.done : 'That didn’t work'}
            </T>
          </Animated.View>
          <Animated.View entering={rise(220)}>
            <T v="body" color={stage === 'done' ? colors.w64 : '#FFB3A8'} center>
              {stage === 'done' ? (p === 'set-recovery' ? `It becomes active in ${w.waits.recovery}. Keep the paper safe.` : copy.doneSub) : err}
            </T>
          </Animated.View>
        </View>
        <Animated.View entering={FadeIn.delay(300)} style={{ paddingHorizontal: 20, gap: 10 }}>
          {stage === 'failed' && (
            <Button
              label="Try again"
              icon="refresh"
              onPress={() => {
                setStage('tap');
                if (at.locked) at.relock(); // a locked code is single-use and expires: lock again
                else tap.retry();
              }}
            />
          )}
          <Button label={stage === 'done' ? 'Done' : 'Close'} kind={stage === 'done' ? 'dark' : 'ghost'} showIcon={false} onPress={() => router.back()} />
        </Animated.View>
      </Screen>
    );

  const phase = tap.phase;
  return (
    <Screen gradient="night" glows={[{ x: 200, y: 360, size: 360, color: '#C4161C', opacity: 0.45 }]}>
      <TopBar title={copy.title} />
      <Press onPress={tap.method === 'test' && stage === 'tap' ? tap.tapTest : undefined} hapticKind="none" scaleTo={1} style={{ alignItems: 'center' }}>
        {shown && <TapScene card={shown} phase={stage === 'sending' ? 'read' : phase} />}
      </Press>
      <Animated.View key={phase + stage} entering={rise()} exiting={FadeOut.duration(100)} style={{ alignItems: 'center', gap: 8, paddingHorizontal: 20 }}>
        <T v="title22" center>
          {stage === 'sending' ? 'Confirming on Solana…' : tap.method === 'none' ? 'This card needs NFC' : phase === 'error' ? 'Card not read' : phase === 'read' ? 'Card read' : copy.sub}
        </T>
        {stage === 'sending' ? (
          <ActivityIndicator color="#fff" style={{ marginTop: 6 }} />
        ) : (
          <T v="body" color={phase === 'error' ? '#FFB3A8' : colors.w64} center>
            {tap.method === 'none'
              ? 'Real bank cards can only be read by the Android app with NFC.'
              : phase === 'error'
                ? tap.error
                : phase === 'reading'
                  ? 'Keep it still…'
                  : at.error
                    ? at.error
                    : !challenge
                    ? at.preparing
                      ? 'Getting ready…'
                      : 'Loading your wallet…'
                    : tap.method === 'test'
                      ? 'Test card (devnet) · tap the phone'
                      : 'Hold it to the back of your phone'}
          </T>
        )}
      </Animated.View>
      <View style={{ flex: 1 }} />
      <View style={{ paddingHorizontal: 20, gap: 10 }}>
        {phase === 'error' ? (
          <Button label="Try again" icon="refresh" onPress={tap.retry} />
        ) : tap.method === 'test' && stage === 'tap' && challenge ? (
          <Button label="Confirm with test card" kind="accent" icon="card" onPress={tap.tapTest} disabled={phase !== 'waiting'} />
        ) : null}
        {stage === 'tap' && <Button label="Cancel" kind="ghost" showIcon={false} onPress={() => router.back()} />}
      </View>
    </Screen>
  );
}
