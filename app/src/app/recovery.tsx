import React from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import Animated from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Body, TopBar } from '@/components/Bits';
import { Icon, type IconName } from '@/components/Icon';
import { useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { rise } from '@/lib/motion';

/** What happens if you lose something (card-vault v5): all paths here work in the app. */
export default function Recovery() {
  const w = useWallet();
  const rows: [IconName, string, string][] = [
    ['card', 'Lost a card', `Open it in Cards and remove it with another card or your recovery phrase, then add a new card (active after ${w.waits.card}).`],
    ['phone', 'Lost this phone', `On your new phone choose “I already have a wallet”: your recovery phrase + one of your cards move the wallet there after ${w.waits.recovery}. This phone is then removed.`],
    ['lock', 'Found phone', 'This phone alone can never add a card or move the wallet, so a found phone is useless without your card.'],
    ['snow', 'Someone else is moving it', 'You’ll see a warning here. Any of your cards stops it, and freezing blocks payments right away.'],
  ];
  return (
    <Screen gradient="dark" glows={[{ x: 200, y: 180, size: 420, color: '#C4161C', opacity: 0.35 }]}>
      <TopBar title="Recovery" />
      <Body
        footer={
          w.recovery === 'none' ? <Button label="Make a recovery phrase" kind="accent" icon="key" onPress={() => router.push({ pathname: '/recovery-phrase', params: { mode: 'new' } })} /> : undefined
        }
      >
        <Animated.View entering={rise(0)} style={{ marginTop: 10 }}>
          <T v="h1">If you lose something</T>
        </Animated.View>
        <View style={{ gap: 18, marginTop: 22 }}>
          {rows.map(([icon, title, line], i) => (
            <Animated.View key={title} entering={rise(80 + i * 60)} style={{ flexDirection: 'row', gap: 14, alignItems: 'flex-start' }}>
              <Icon name={icon} size={20} color={colors.coral} />
              <View style={{ flex: 1, gap: 4 }}>
                <T v="bodyMedium">{title}</T>
                <T v="body" color={colors.w64}>
                  {line}
                </T>
              </View>
            </Animated.View>
          ))}
        </View>
        {w.recovery === 'none' && (
          <T v="caption" color="#FFD49A" style={{ marginTop: 22 }}>
            You don’t have a recovery phrase yet. Without it, a lost phone can’t be replaced.
          </T>
        )}
      </Body>
    </Screen>
  );
}
