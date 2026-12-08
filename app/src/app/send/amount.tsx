import React, { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import Animated, { FadeIn } from 'react-native-reanimated';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { Avatar, Chip, Coin, TopBar } from '@/components/Bits';
import { Press } from '@/components/Press';
import { Icon } from '@/components/Icon';
import { Keypad, applyKey } from '@/components/Keypad';
import { RollingNumber } from '@/components/RollingNumber';
import { useShake } from '@/components/SlideToSend';
import { useWallet } from '@/lib/store';
import { colors, compact } from '@/lib/theme';
import { num, shortAddr, token, usd } from '@/lib/format';
import { haptic } from '@/lib/haptics';
import { rise, pop } from '@/lib/motion';

/** Exact decimal string for a balance (Max), trimmed of trailing zeros. */
const exact = (raw: bigint, decimals: number) => {
  const s = raw.toString().padStart(decimals + 1, '0');
  const w = s.slice(0, s.length - decimals) || '0';
  const f = s.slice(s.length - decimals).replace(/0+$/, '');
  return f ? `${w}.${f}` : w;
};

/** Send — amount. Amounts are kept as typed strings and converted to base units exactly (no float rounding). */
export default function Amount() {
  const w = useWallet();
  const d = w.draft;
  const [raw, setRaw] = useState(d && d.amountText !== '0' ? d.amountText : '0');
  const [tokenId, setTokenId] = useState(d?.tokenId ?? w.tokens[0]?.id);
  const { style: shakeSt, shake } = useShake();
  const t = w.tokens.find((x) => x.id === tokenId) ?? w.tokens[0];
  if (!d || !t) return null;
  const c = w.contact(d.contactId);
  const maxDec = Math.min(t.decimals, t.symbol === 'USDC' ? 2 : 6);
  const amt = parseFloat(raw) || 0;
  const over = amt > t.amount + 1e-12;
  const display = raw.includes('.') ? raw : num(amt);
  const holding = w.tokens;

  const onKey = (k: string) => {
    const { next, ok } = applyKey(raw, k, maxDec);
    if (!ok) {
      shake();
      haptic.error();
      return;
    }
    setRaw(next);
    if ((parseFloat(next) || 0) > t.amount) haptic.warning();
  };
  const cycleToken = () => {
    if (holding.length < 2) return;
    const i = holding.findIndex((x) => x.id === t.id);
    setTokenId(holding[(i + 1) % holding.length].id);
    setRaw('0');
  };
  const setMax = () => {
    const s = exact(t.raw, t.decimals);
    const [wh, f = ''] = s.split('.');
    setRaw(f.length > maxDec ? `${wh}.${f.slice(0, maxDec)}` : s);
  };
  const review = () => {
    if (!amt || over) {
      shake();
      haptic.error();
      return;
    }
    if (t.id === 'SOL' && amt < 0.001 && amt > 0) {
      shake();
      haptic.error();
      return;
    }
    w.setDraft({ ...d, amount: amt, amountText: raw.replace(/\.$/, ''), tokenId: t.id, symbol: t.symbol });
    router.push('/send/review');
  };

  const quick = t.symbol === 'SOL' ? ['0.01', '0.1', '0.5'] : ['5', '10', '50'];
  return (
    <Screen gradient="send" locations={[0, 0.28, 0.46, 0.6, 1]} glows={[{ x: 40, y: 80, size: 420, color: '#E5262E', opacity: 0.55 }]}>
      <TopBar title="Send money" />

      <Animated.View entering={pop(0)} style={{ paddingHorizontal: 20, marginTop: 4 }}>
        <Press onPress={() => router.back()} scaleTo={0.98} hapticKind="select">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10, paddingRight: 16, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.08)' }}>
            <Avatar c={c} size={44} radius={14} />
            <View style={{ flex: 1, gap: 1 }}>
              <T v="title17" numberOfLines={1}>
                {c.name}
              </T>
              <T v="caption" color={colors.w64} numberOfLines={1}>
                {c.saved ? `Saved · ${shortAddr(c.address)}` : shortAddr(c.address)}
              </T>
            </View>
            <T v="caption" color={colors.w55}>
              Change
            </T>
          </View>
        </Press>
      </Animated.View>

      <Animated.View entering={rise(120)} style={[{ alignItems: 'center', justifyContent: 'center', gap: 10, paddingVertical: compact ? 10 : 22 }, shakeSt]}>
        <T v="label" color={colors.w55}>
          You send
        </T>
        <RollingNumber key={t.id} value={`${display} ${t.symbol}`} v="amount" startFromZero={false} stagger={0} color={over ? '#FFB3A8' : colors.white} />
        <Press onPress={cycleToken} hapticKind="select">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 6, paddingRight: 12, paddingVertical: 5, borderRadius: 99, backgroundColor: 'rgba(0,0,0,0.28)' }}>
            <Coin t={t} size={20} />
            <T v="caption" color={colors.w80}>
              {t.hasPrice ? `≈ ${usd(amt * t.price)}${t.priceSource ? ` · ${t.priceSource}` : ''}` : t.name}
            </T>
            {holding.length > 1 && <Icon name="chevronDown" size={14} color={colors.w55} />}
          </View>
        </Press>
        <Animated.View key={String(over) + (t.id === 'SOL' && amt > 0 && amt < 0.001)} entering={FadeIn}>
          {over ? (
            <T v="caption" color="#FFB3A8">
              More than your {token(t.amount, t.symbol)}
            </T>
          ) : t.id === 'SOL' && amt > 0 && amt < 0.001 ? (
            <T v="caption" color="#FFB3A8">
              Send at least 0.001 SOL
            </T>
          ) : (
            <T v="caption" color={colors.w64}>
              You have {token(t.amount, t.symbol)} · arrives in seconds
            </T>
          )}
        </Animated.View>
      </Animated.View>

      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 8, marginBottom: 14 }}>
        {quick.map((v, i) => (
          <Animated.View key={v + t.id} entering={rise(180 + i * 40)}>
            <Chip label={`${v} ${t.symbol}`} onPress={() => setRaw(v)} active={raw === v} />
          </Animated.View>
        ))}
        <Animated.View entering={rise(300)}>
          <Chip label="Max" onPress={setMax} />
        </Animated.View>
      </View>

      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Keypad onKey={onKey} />
      </View>
      <View style={{ paddingHorizontal: 20, paddingTop: 14 }}>
        <Button label="Review" kind="accent" onPress={review} disabled={!amt || over || w.frozen} />
      </View>
    </Screen>
  );
}
