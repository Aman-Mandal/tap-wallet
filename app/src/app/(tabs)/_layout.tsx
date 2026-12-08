import React from 'react';
import { Redirect, Tabs } from 'expo-router';
import { useWallet } from '@/lib/store';
import { TabBar } from '@/components/TabBar';
import { colors } from '@/lib/theme';

export default function TabsLayout() {
  const w = useWallet();
  // The wallet was moved to another phone (lost-phone recovery): nothing here works any more.
  if (w.status === 'removed') return <Redirect href="/removed" />;
  return (
    <Tabs tabBar={(p) => <TabBar {...p} />} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.bgBase }, animation: 'shift' }}>
      <Tabs.Screen name="index" />
      <Tabs.Screen name="cards" />
      <Tabs.Screen name="activity" />
      <Tabs.Screen name="security" />
    </Tabs>
  );
}
