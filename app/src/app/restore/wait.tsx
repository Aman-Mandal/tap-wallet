import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, View } from 'react-native';
import { router } from 'expo-router';
import Animated from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Body, Chip } from '@/components/Bits';
import { Icon } from '@/components/Icon';
import { useNow } from '@/components/Effects';
import { useWallet, type RestoreState } from '@/lib/store';
import { humanError } from '@/chain/rpc';
import { colors } from '@/lib/theme';
import { countdown } from '@/lib/format';
import { pop, rise } from '@/lib/motion';

/**
 * This new phone is waiting for its lost-phone recovery. Solana has no timers: when the wait is over, this screen
 * finishes the move itself (ExecuteAction). If one of the user's cards stopped it, it says so.
 */
export default function RestoreWait() {
  const w = useWallet();
  const now = useNow(1000);
  const [st, setSt] = useState<RestoreState | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const busy = useRef(false);

  const check = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      setSt(await w.restoreCheck());
      setErr(null);
    } catch (e) {
      setErr(humanError(e));
    } finally {
      busy.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const first = setTimeout(check, 0);
    const id = setInterval(() => AppState.currentState === 'active' && check(), 20_000);
    const sub = AppState.addEventListener('change', (s) => s === 'active' && check());
    return () => {
      clearTimeout(first);
      clearInterval(id);
      sub.remove();
    };
  }, [check]);

  // The moment the wait ends, finish without waiting for the next poll.
  const left = st ? st.readyAt * 1000 - now : 0;
  useEffect(() => {
    if (st?.phase !== 'waiting' || left > 0) return;
    const t = setTimeout(check, 0);
    return () => clearTimeout(t);
  }, [st?.phase, left <= 0, check]); // eslint-disable-line react-hooks/exhaustive-deps

  const done = st?.phase === 'done';
  const stopped = st?.phase === 'stopped';
  const cd = countdown(Math.max(0, left));

  return (
    <Screen gradient={done ? 'send' : 'night'} glows={[{ x: 200, y: 260, size: 420, color: done ? '#FF6B57' : '#C4161C', opacity: 0.4 }]}>
      <Body
        footer={
          done ? (
            <>
              <Button
                label="Make a new recovery phrase"
                kind="accent"
                icon="key"
                onPress={() => {
                  w.enterRestored();
                  router.replace('/(tabs)');
                  setTimeout(() => router.push({ pathname: '/recovery-phrase', params: { mode: 'new' } }), 400);
                }}
              />
              <Button
                label="Later"
                kind="ghost"
                showIcon={false}
                onPress={() => {
                  w.enterRestored();
                  router.replace('/(tabs)');
                }}
              />
            </>
          ) : stopped ? (
            <Button
              label="Start over"
              kind="ghost"
              icon="refresh"
              onPress={async () => {
                await w.resetPhone();
                router.replace('/welcome');
              }}
            />
          ) : undefined
        }
      >
        <View style={{ alignItems: 'center', marginTop: 40, gap: 18 }}>
          <Animated.View entering={pop()} style={{ width: 110, height: 110, borderRadius: 55, backgroundColor: done ? colors.coral : stopped ? 'rgba(255,138,115,0.16)' : 'rgba(255,255,255,0.08)', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={done ? 'check' : stopped ? 'close' : 'clock'} size={50} strokeWidth={2} color={stopped ? '#FF8A73' : '#fff'} />
          </Animated.View>
          <Animated.View entering={rise(120)} style={{ alignItems: 'center', gap: 10 }}>
            <T v="h1" center>
              {done ? 'Your wallet is on this phone' : stopped ? 'The move was stopped' : st?.phase === 'finishing' || (st && left <= 0) ? 'Finishing…' : 'Moving your wallet here'}
            </T>
            <T v="body" color={colors.w64} center>
              {done
                ? 'Your old phone was removed from the wallet. Your recovery phrase was used up: make a new one and write it down.'
                : stopped
                  ? 'One of your cards stopped it, or it expired. If that wasn’t you, start again with your phrase and a card.'
                  : 'For your safety it completes after a wait. Keep this app installed; it finishes on its own when you open it.'}
            </T>
          </Animated.View>
          {!st ? (
            <ActivityIndicator color="#fff" />
          ) : st.phase === 'waiting' && left > 0 ? (
            <Animated.View entering={rise(200)} style={{ alignItems: 'center', gap: 8 }}>
              <T v="amount" style={{ fontVariant: ['tabular-nums'] }}>
                {cd.text}
              </T>
              <Chip label="Any of your cards can stop it" icon="card" />
            </Animated.View>
          ) : st.phase === 'finishing' || (st.phase === 'waiting' && left <= 0) ? (
            <ActivityIndicator color="#fff" />
          ) : null}
          {err && (
            <T v="caption" color="#FFB3A8" center>
              {err}
            </T>
          )}
        </View>
      </Body>
    </Screen>
  );
}
