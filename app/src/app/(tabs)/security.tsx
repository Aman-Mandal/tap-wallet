import React, { useEffect, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import Animated, { FadeIn, FadeInDown, useAnimatedProps, useSharedValue, withTiming, Easing } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle } from 'react-native-svg';
import { Backdrop } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Row, Section, Skeleton } from '@/components/Bits';
import { Toggle } from '@/components/Toggle';
import { toast } from '@/components/Toast';
import { humanError } from '@/chain/rpc';
import { Icon, type IconName } from '@/components/Icon';
import { HoldButton, useNow } from '@/components/Effects';
import { useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';
import { countdown, token } from '@/lib/format';
import { rise } from '@/lib/motion';

const ACircle = Animated.createAnimatedComponent(Circle);

function Score({ score }: { score: number }) {
  const p = useSharedValue(0);
  useEffect(() => {
    p.value = withTiming(score, { duration: 1400, easing: Easing.out(Easing.cubic) });
  }, [score]);
  const R = 52;
  const C = 2 * Math.PI * R;
  const props = useAnimatedProps(() => ({ strokeDashoffset: C * (1 - p.value) }));
  return (
    <View style={{ width: 124, height: 124, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={124} height={124} style={{ position: 'absolute', transform: [{ rotate: '-90deg' }] }}>
        <Circle cx={62} cy={62} r={R} stroke="rgba(255,255,255,0.1)" strokeWidth={8} fill="none" />
        <ACircle cx={62} cy={62} r={R} stroke={colors.coralSoft} strokeWidth={8} strokeLinecap="round" fill="none" strokeDasharray={`${C}`} animatedProps={props} />
      </Svg>
      <Icon name="shield" size={44} color="#fff" strokeWidth={1.4} />
    </View>
  );
}

function Factor({ icon, label, ok, i }: { icon: IconName; label: string; ok: boolean; i: number }) {
  return (
    <Animated.View entering={rise(300 + i * 70)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <View style={{ width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: ok ? colors.coral : 'rgba(255,255,255,0.12)' }}>
        <Icon name={ok ? 'check' : icon} size={12} strokeWidth={2.6} />
      </View>
      <T v="caption" color={ok ? colors.white : colors.w55}>
        {label}
      </T>
    </Animated.View>
  );
}

export default function Security() {
  const w = useWallet();
  const ins = useSafeAreaInsets();
  const now = useNow();
  const cards = w.activeCards.length;
  // Protected = phone + a card + a backup (second card or recovery phrase).
  const hasBackup = cards > 1 || w.recovery === 'active';
  const score = (1 + Math.min(cards, 1) + (hasBackup ? 1 : 0)) / 3;
  const pendingCards = w.cards.filter((c) => c.status !== 'active');
  const sched = w.txs.filter((t) => t.status === 'scheduled');
  const [freezing, setFreezing] = useState(false);
  const [stopping, setStopping] = useState<string | null>(null);
  const doFreeze = async () => {
    setFreezing(true);
    try {
      await w.freeze();
      toast.success('Wallet frozen');
    } catch (e) {
      toast.error(humanError(e));
    } finally {
      setFreezing(false);
    }
  };
  const stop = async (c: (typeof pendingCards)[number]) => {
    if (!c.action) return;
    // A pending AddCard can be stopped by this phone; a phone-alone removal only by a card (a stolen phone must not block it).
    if (c.status === 'removing') {
      router.push({ pathname: '/confirm-tap', params: { purpose: 'cancel-removal', id: c.id } });
      return;
    }
    setStopping(c.id);
    try {
      await w.cancelAction(c.action);
      toast.success('Stopped. The card was not added.');
    } catch (e) {
      toast.error(humanError(e));
    } finally {
      setStopping(null);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bgBase }}>
      <Backdrop gradient={w.frozen ? ['#1A2E5A', '#0B1426', '#06080F'] : 'dark'} glows={[{ x: 340, y: 120, size: 420, color: w.frozen ? '#3D7BD9' : '#C4161C', opacity: 0.45 }]} />
      <ScrollView showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={w.refreshing} onRefresh={() => w.refresh()} tintColor="#fff" />} contentContainerStyle={{ paddingTop: ins.top + 16, paddingHorizontal: 20, paddingBottom: 150, gap: 26 }}>
        <Animated.View entering={rise()}>
          <T v="h1">
            Security
          </T>
        </Animated.View>

        <Animated.View entering={FadeIn.delay(100)} style={{ flexDirection: 'row', alignItems: 'center', gap: 18, padding: 18, borderRadius: 28, backgroundColor: 'rgba(255,255,255,0.06)' }}>
          <Score score={score} />
          <View style={{ flex: 1, gap: 8 }}>
            <T v="title17">{score >= 1 ? 'Well protected' : cards ? 'Add a backup' : 'Add a card'}</T>
            <Factor i={0} icon="phone" label="This phone" ok />
            <Factor i={1} icon="card" label={`${cards} card${cards === 1 ? '' : 's'}`} ok={cards > 0} />
            <Factor i={2} icon="card" label={cards > 1 ? 'Backup card' : 'No backup card yet'} ok={cards > 1} />
            <Factor i={3} icon="key" label={w.recovery === 'active' ? 'Recovery phrase' : w.recovery === 'pending' ? 'Recovery phrase (waiting)' : 'No recovery phrase'} ok={w.recovery === 'active'} />
          </View>
        </Animated.View>

        <Animated.View entering={rise(200)} style={{ alignItems: 'center', gap: 12 }}>
          {!w.loaded.chain ? (
            <Skeleton w={168} h={168} r={84} />
          ) : freezing ? (
            <View style={{ width: 168, height: 168, alignItems: 'center', justifyContent: 'center', gap: 10 }}>
              <ActivityIndicator color="#9BD8FF" />
              <T v="caption" color={colors.w64}>
                Freezing…
              </T>
            </View>
          ) : w.frozen ? (
            <HoldButton label="Frozen" sub="Hold to unfreeze" icon="lock" onComplete={() => router.push({ pathname: '/confirm-tap', params: { purpose: 'unfreeze' } })} />
          ) : (
            <HoldButton label="Hold to freeze" sub="Stops all sends instantly" onComplete={doFreeze} />
          )}
          <T v="caption" color={colors.w55} center>
            {w.frozen ? 'Unfreezing needs this phone + one of your cards.' : 'Freezing needs only this phone. Unfreezing needs a card too.'}
          </T>
        </Animated.View>

        {(pendingCards.length > 0 || sched.length > 0 || !!w.movingAway) && (
          <Section title="Pending — you can stop these">
            <View style={{ gap: 8 }}>
              {w.movingAway && (
                <Row
                  icon="phone"
                  tone="amber"
                  title="Move wallet to another phone"
                  subtitle={w.movingAway.readyAt > now ? `Happens in ${countdown(w.movingAway.readyAt - now).short} · this phone gets removed` : 'Finishing now…'}
                  chevron={false}
                  right={<Button label="Stop" kind="danger" small showIcon={false} onPress={() => router.push({ pathname: '/confirm-tap', params: { purpose: 'cancel-move', id: w.movingAway!.action } })} />}
                />
              )}
              {pendingCards.map((c) => (
                <Row
                  key={c.id}
                  icon="card"
                  tone="amber"
                  title={c.status === 'pending' ? `Add ${c.nickname}` : `Remove ${c.nickname}`}
                  subtitle={(c.readyAt ?? now) > now ? `Happens in ${countdown((c.readyAt ?? now) - now).short}` : 'Finishing now…'}
                  chevron={false}
                  right={<Button label="Stop" kind="danger" small showIcon={false} loading={stopping === c.id} onPress={() => stop(c)} />}
                />
              ))}
              {sched.map((t) => (
                <Row key={t.id} icon="clock" tone="amber" title={`${token(t.amount, t.symbol, 0)} to ${w.contact(t.contactId).name}`} subtitle={`Arrives in ${countdown((t.readyAt ?? now) - now).short}`} onPress={() => router.push({ pathname: '/tx/[id]', params: { id: t.id } })} />
              ))}
            </View>
          </Section>
        )}

        <Section title="Rules">
          <View style={{ gap: 8 }}>
            <Row icon="book" title="Saved contacts" subtitle={`${w.contacts.filter((c) => c.saved).length} saved`} onPress={() => router.push('/address-book')} />
          </View>
        </Section>

        <Section title="This phone">
          <View style={{ gap: 8 }}>
            <Row icon="fingerprint" title="Ask on every send" subtitle="Otherwise one unlock per session" chevron={false} right={<Toggle value={w.askEverySend} onChange={w.setAskEverySend} />} />
            <Row icon="bell" title="Alerts" subtitle="Payments and security changes" onPress={() => router.push('/alerts')} />
            <Row
              icon="key"
              title="Recovery phrase"
              subtitle={w.recovery === 'active' ? 'Set · make a new one if it was seen or used' : w.recovery === 'pending' ? `New phrase active within ${w.waits.recovery}` : 'Not set · 12 words to get back in'}
              value={w.recovery === 'active' ? undefined : w.recovery === 'pending' ? 'Waiting' : 'Add'}
              onPress={w.recovery === 'pending' ? undefined : () => router.push({ pathname: '/recovery-phrase', params: { mode: 'new' } })}
            />
            <Row icon="refresh" title="Recovery" subtitle="What happens if you lose this phone or card" onPress={() => router.push('/recovery')} />
            <Row icon="settings" title="Settings" subtitle="Network, fees, lock" onPress={() => router.push('/advanced')} />
          </View>
        </Section>
      </ScrollView>
    </View>
  );
}
