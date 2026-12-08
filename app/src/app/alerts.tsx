import React, { useEffect } from 'react';
import { ScrollView, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { TopBar } from '@/components/Bits';
import { Icon } from '@/components/Icon';
import { useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { timeAgo } from '@/lib/format';
import { rise } from '@/lib/motion';

/** Alerts: every pending action / scheduled send / card approval. Delays are worthless without alerts. */
export default function Alerts() {
  const w = useWallet();
  const items = w.alerts;
  useEffect(() => {
    const t = setTimeout(w.markAlertsRead, 1200);
    return () => clearTimeout(t);
  }, []);
  return (
    <Screen gradient="dark" glows={[{ x: 340, y: 60, size: 380, color: '#C4161C', opacity: 0.4 }]}>
      <TopBar title="Alerts" />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 20, gap: 10, paddingBottom: 40 }}>
        {!items.length && (
          <T v="body" color={colors.w55} center style={{ marginTop: 40 }}>
            No alerts yet. Payments and security changes show up here.
          </T>
        )}
        {items.map((a, i) => (
          <Animated.View key={a.id} entering={rise(i * 80)} style={{ flexDirection: 'row', gap: 12, padding: 14, borderRadius: 20, backgroundColor: a.read ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.08)' }}>
            <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: a.kind === 'security' ? 'rgba(255,107,87,0.25)' : a.kind === 'money' ? 'rgba(242,169,59,0.25)' : 'rgba(155,216,255,0.2)', alignItems: 'center', justifyContent: 'center' }}>
              <Icon name={a.kind === 'security' ? 'shield' : a.kind === 'money' ? 'clock' : 'info'} size={20} color={a.kind === 'security' ? colors.coralSoft : a.kind === 'money' ? colors.amber : '#9BD8FF'} />
            </View>
            <View style={{ flex: 1, gap: 3 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <T v="bodyMedium">{a.title}</T>
                <T v="caption" color={colors.w40}>
                  {timeAgo(a.ts)}
                </T>
              </View>
              <T v="caption" color={colors.w64}>
                {a.body}
              </T>
            </View>
            {!a.read && <View style={{ position: 'absolute', top: 12, right: 12, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.coral }} />}
          </Animated.View>
        ))}
      </ScrollView>
    </Screen>
  );
}
