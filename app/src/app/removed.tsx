import React from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import Animated from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Body } from '@/components/Bits';
import { Icon } from '@/components/Icon';
import { useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { pop, rise } from '@/lib/motion';

/**
 * The wallet was moved to another phone (card + recovery phrase, after the wait): this phone's key is no longer a
 * member and can do nothing. Shown on the old phone if it is ever opened again.
 */
export default function Removed() {
  const w = useWallet();
  return (
    <Screen gradient="dark" glows={[{ x: 200, y: 220, size: 420, color: '#C4161C', opacity: 0.3 }]}>
      <Body
        footer={
          <Button
            label="Reset this app"
            kind="accent"
            icon="refresh"
            onPress={async () => {
              await w.resetPhone();
              router.replace('/welcome');
            }}
          />
        }
      >
        <View style={{ alignItems: 'center', marginTop: 60, gap: 18 }}>
          <Animated.View entering={pop()} style={{ width: 110, height: 110, borderRadius: 55, backgroundColor: 'rgba(255,255,255,0.08)', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="phone" size={48} strokeWidth={1.6} />
          </Animated.View>
          <Animated.View entering={rise(120)} style={{ alignItems: 'center', gap: 10 }}>
            <T v="h1" center>
              This phone was removed
            </T>
            <T v="body" color={colors.w64} center>
              Your wallet was moved to another phone with a card and the recovery phrase. This phone can no longer see or move
              its money. Reset the app to start fresh.
            </T>
          </Animated.View>
        </View>
      </Body>
    </Screen>
  );
}
