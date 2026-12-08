import React from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import Animated from 'react-native-reanimated';
import { Screen } from './Screen';
import { T } from './Text';
import { Button } from './Button';
import { Body, Chip, TopBar } from './Bits';
import { Icon, type IconName } from './Icon';
import { colors } from '@/lib/theme';
import { pop, rise } from '@/lib/motion';

/** Honest placeholder for features without a working on-chain path yet (nothing on these screens pretends to work). */
export function ComingSoon({ title, icon, lines, why }: { title: string; icon: IconName; lines: string[]; why: string }) {
  return (
    <Screen gradient="dark" glows={[{ x: 200, y: 180, size: 420, color: '#C4161C', opacity: 0.35 }]}>
      <TopBar title={title} />
      <Body footer={<Button label="Back" kind="ghost" showIcon={false} onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />}>
        <View style={{ alignItems: 'center', marginTop: 30 }}>
          <Animated.View entering={pop()} style={{ width: 96, height: 96, borderRadius: 48, backgroundColor: 'rgba(255,255,255,0.08)', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={icon} size={42} strokeWidth={1.5} />
          </Animated.View>
        </View>
        <Animated.View entering={rise(120)} style={{ gap: 10, marginTop: 26 }}>
          <Chip label="Coming soon" icon="clock" tone="amber" />
          <T v="h1">{title}</T>
          {lines.map((l) => (
            <T key={l} v="body" color={colors.w64}>
              {l}
            </T>
          ))}
        </Animated.View>
        <Animated.View entering={rise(220)} style={{ marginTop: 24, padding: 14, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.05)', flexDirection: 'row', gap: 10 }}>
          <Icon name="info" size={16} color={colors.w55} />
          <T v="caption" color={colors.w55} style={{ flex: 1 }}>
            {why}
          </T>
        </Animated.View>
      </Body>
    </Screen>
  );
}
