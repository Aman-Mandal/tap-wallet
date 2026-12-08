import React, { useState } from 'react';
import { Alert, Linking, View } from 'react-native';
import { router } from 'expo-router';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Body, Row, Section, TopBar } from '@/components/Bits';
import { Toggle } from '@/components/Toggle';
import { Icon } from '@/components/Icon';
import { toast } from '@/components/Toast';
import { useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { num } from '@/lib/format';
import { humanError } from '@/chain/rpc';
import { RPC_IS_PUBLIC, explorerAddr } from '@/chain/config';
import * as Clipboard from 'expo-clipboard';
import { supportId, telemetryOn } from '@/lib/telemetry';

/**
 * Settings. No internal addresses (phone key, programs, multisig) are shown: the only address a user sees is the
 * wallet address (Receive / explorer link here).
 */
export default function Settings() {
  const w = useWallet();
  const [topping, setTopping] = useState(false);
  const topUp = async () => {
    setTopping(true);
    try {
      await w.topUpFees();
    } catch (e) {
      toast.error(humanError(e));
    } finally {
      setTopping(false);
    }
  };
  const remove = () =>
    Alert.alert(
      'Remove wallet from this phone?',
      'This deletes this phone’s key and test cards. Recovery isn’t available yet, so you will lose access to this wallet and its test money for good.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            await w.resetPhone();
            router.dismissAll();
            router.replace('/welcome');
          },
        },
      ],
    );

  return (
    <Screen gradient="dark" glows={[{ x: 60, y: 60, size: 360, color: '#C4161C', opacity: 0.35 }]}>
      <TopBar title="Settings" />
      <Body
        footer={
          <>
            <Button
              label="Lock now"
              kind="ghost"
              icon="lock"
              onPress={() => {
                w.lock();
                router.dismissAll();
                router.replace('/unlock');
              }}
            />
            <Button label="Remove wallet from this phone" kind="danger" showIcon={false} onPress={remove} />
          </>
        }
      >
        <View style={{ gap: 22 }}>
          <Section title="Network">
            <View style={{ gap: 8 }}>
              <Row icon="link" title="Solana devnet" subtitle={RPC_IS_PUBLIC ? 'Test money only · public RPC' : 'Test money only · private RPC'} chevron={false} />
              <Row
                icon="activity"
                title="Network fees"
                subtitle={w.feeSol === null ? 'Checking…' : `${num(w.feeSol)} test SOL on this phone${w.lowFees ? ' · low' : ''}`}
                chevron={false}
                right={<Button label="Top up" small kind={w.lowFees ? 'accent' : 'ghost'} showIcon={false} loading={topping} onPress={topUp} />}
              />
              <Row icon="wallet" title="Wallet on Solana Explorer" subtitle="Your wallet address and its history" onPress={() => Linking.openURL(explorerAddr(w.walletAddress))} />
            </View>
          </Section>
          <Section title="Safety">
            <View style={{ gap: 8 }}>
              <Row icon="shield" title="Security" subtitle="Cards, freeze" onPress={() => router.push('/(tabs)/security')} />
              <Row
                icon="key"
                title="Phone key"
                subtitle={w.phoneHolder?.kind === 'wallet' ? `Held by ${w.phoneHolder.label ?? 'your wallet app'} (Mobile Wallet Adapter)` : 'Kept by tap in this phone’s secure storage'}
                chevron={false}
              />
              <Row icon="fingerprint" title="Ask on every send" subtitle="Otherwise one unlock per session" chevron={false} right={<Toggle value={w.askEverySend} onChange={w.setAskEverySend} />} />
              <Row icon="refresh" title="Recovery" subtitle="If you lose this phone or a card" onPress={() => router.push('/recovery')} />
            </View>
          </Section>
          {telemetryOn && (
            <Section title="Help">
              <Row
                icon="copy"
                title="Support ID"
                subtitle={`${supportId()?.slice(0, 13) ?? '—'}… · send this if something fails`}
                chevron={false}
                onPress={async () => {
                  await Clipboard.setStringAsync(supportId() ?? '');
                  toast.success('Support ID copied');
                }}
              />
            </Section>
          )}
          <View style={{ flexDirection: 'row', gap: 8, padding: 14, borderRadius: 18, backgroundColor: 'rgba(242,169,59,0.12)' }}>
            <Icon name="info" size={16} color={colors.amber} />
            <T v="caption" color={colors.w80} style={{ flex: 1 }}>
              Preview on Solana devnet. The wallet program is not audited yet — never use it with real money.
            </T>
          </View>
          <T v="caption" color={colors.w40} center>
            tap. · version 0.2 (devnet preview)
          </T>
        </View>
      </Body>
    </Screen>
  );
}
