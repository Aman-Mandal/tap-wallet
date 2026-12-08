import React, { useState } from 'react';
import { View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import Animated from 'react-native-reanimated';
import type { Keypair } from '@solana/web3.js';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Body, Chip, TopBar } from '@/components/Bits';
import { Icon } from '@/components/Icon';
import { PhraseEntry } from '@/components/PhraseEntry';
import { useWallet } from '@/lib/store';
import { humanError } from '@/chain/rpc';
import { colors } from '@/lib/theme';
import { rise, pop } from '@/lib/motion';

type Purpose = 'remove-card' | 'unfreeze';
const COPY: Record<Purpose, { title: string; sub: string; done: string; doneSub: string }> = {
  'remove-card': {
    title: 'Remove a lost card',
    sub: 'This phone + your recovery phrase remove the card right away. Then add a new card.',
    done: 'Card removed',
    doneSub: 'It can no longer approve anything. Next, add your new card.',
  },
  unfreeze: { title: 'Unfreeze', sub: 'This phone + your recovery phrase unfreeze the wallet.', done: 'Wallet unfrozen', doneSub: 'Sends work again.' },
};

/** Second factor = recovery phrase (typed, used for one transaction, never stored). */
export default function UsePhrase() {
  const { purpose = 'remove-card', id } = useLocalSearchParams<{ purpose?: Purpose; id?: string }>();
  const p = (COPY[purpose as Purpose] ? purpose : 'remove-card') as Purpose;
  const w = useWallet();
  const [stage, setStage] = useState<'enter' | 'sending' | 'done' | 'failed'>('enter');
  const [err, setErr] = useState<string | null>(null);
  const target = w.cards.find((c) => c.id === id);

  const run = async (k: Keypair) => {
    setStage('sending');
    try {
      if (p === 'remove-card' && id) await w.revokeCard(id, { recovery: k });
      else if (p === 'unfreeze') await w.unfreeze({ recovery: k });
      setStage('done');
    } catch (e) {
      setErr(humanError(e));
      setStage('failed');
    }
  };

  if (stage === 'done' || stage === 'failed')
    return (
      <Screen gradient={stage === 'done' ? 'send' : 'dark'}>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 18, paddingHorizontal: 20 }}>
          <Animated.View entering={pop()} style={{ width: 110, height: 110, borderRadius: 55, backgroundColor: stage === 'done' ? colors.coral : 'rgba(255,138,115,0.16)', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={stage === 'done' ? 'check' : 'close'} size={52} strokeWidth={2.4} color={stage === 'done' ? '#fff' : '#FF8A73'} />
          </Animated.View>
          <T v="h1" center>
            {stage === 'done' ? COPY[p].done : 'That didn’t work'}
          </T>
          <T v="body" color={stage === 'done' ? colors.w64 : '#FFB3A8'} center>
            {stage === 'done' ? COPY[p].doneSub : err}
          </T>
        </View>
        <View style={{ paddingHorizontal: 20, gap: 10 }}>
          {stage === 'done' && p === 'remove-card' && <Button label="Add my new card" kind="accent" icon="card" onPress={() => router.replace('/card/add')} />}
          {stage === 'failed' && <Button label="Try again" icon="refresh" onPress={() => setStage('enter')} />}
          <Button label={stage === 'done' ? 'Done' : 'Close'} kind={stage === 'done' ? 'dark' : 'ghost'} showIcon={false} onPress={() => router.back()} />
        </View>
      </Screen>
    );

  return (
    <Screen gradient="night">
      <TopBar title={COPY[p].title} />
      <Body>
        <View style={{ gap: 10, marginTop: 10 }}>
          {target && (
            <Animated.View entering={rise(0)}>
              <Chip label={`Removing ${target.nickname} · ${target.last4}`} icon="card" tone="amber" />
            </Animated.View>
          )}
          <T v="body" color={colors.w64}>
            {COPY[p].sub}
          </T>
        </View>
        <View style={{ marginTop: 20 }}>
          <PhraseEntry expected={w.recoveryKey} busy={stage === 'sending'} cta={p === 'remove-card' ? 'Remove card' : 'Unfreeze'} onKey={run} />
        </View>
      </Body>
    </Screen>
  );
}
