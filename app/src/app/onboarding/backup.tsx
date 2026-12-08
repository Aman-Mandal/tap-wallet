import React from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import Animated from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Body, Chip, Row, TopBar } from '@/components/Bits';
import { IllBackup } from '@/components/Illustrations';
import { WordReveal } from '@/components/Reveal';
import { useWallet } from '@/lib/store';
import { colors, compact } from '@/lib/theme';
import { rise } from '@/lib/motion';

/**
 * Last onboarding step: a backup. Recommended = a second bank card (one tap, nothing to write down). The recovery phrase
 * (if the user made one before the first card) is already on chain. v5: nothing can be recovered with the phone alone.
 */
export default function Backup() {
  const w = useWallet();
  const pendingCard = w.cards.some((c) => c.status === 'pending');
  const hasSecond = w.activeCards.length > 1 || pendingCard;
  const phrase = w.recovery === 'active';
  const finish = () => {
    w.finishOnboarding();
    router.dismissAll();
    router.replace('/(tabs)');
  };
  return (
    <Screen gradient="send" locations={[0, 0.3, 0.55, 0.75, 1]} glows={[{ x: 320, y: 140, size: 380, color: '#E5262E', opacity: 0.5 }]}>
      <TopBar left={null} />
      <Body
        footer={
          <>
            {!hasSecond && <Button label="Add a second card" kind="accent" icon="card" onPress={() => router.push('/card/add')} />}
            <Button label={hasSecond ? 'Go to my wallet' : phrase ? 'Later — my recovery phrase is enough for now' : 'Later'} kind={hasSecond ? 'accent' : 'ghost'} showIcon={false} onPress={finish} />
          </>
        }
      >
        <View style={{ alignItems: 'center' }}>
          <IllBackup size={compact ? 140 : 180} />
        </View>
        <View style={{ gap: 8, marginTop: 4 }}>
          <WordReveal text="Add a backup card" />
          <T v="body" color={colors.w64}>
            If you lose your card, any other card you added gets you back in at once. Most people have two bank cards. This
            phone alone can never change your wallet.
          </T>
        </View>
        <View style={{ gap: 10, marginTop: 22 }}>
          <Animated.View entering={rise(250)}>
            <Row
              icon="card"
              title="Second bank card"
              subtitle={pendingCard ? `On its way · active in ${w.waits.card}` : hasSecond ? 'Added' : 'Recommended · one tap, nothing to write down'}
              chevron={false}
              right={<Chip label={hasSecond ? 'Done' : 'Recommended'} tone={hasSecond ? 'green' : 'amber'} />}
            />
          </Animated.View>
          <Animated.View entering={rise(330)}>
            <Row
              icon="key"
              title="Recovery phrase"
              subtitle={phrase ? 'Set · keep the paper safe' : 'Not set · you can add one later in Security'}
              chevron={false}
              right={<Chip label={phrase ? 'Done' : 'Optional'} tone={phrase ? 'green' : 'glass'} />}
            />
          </Animated.View>
        </View>
      </Body>
    </Screen>
  );
}
