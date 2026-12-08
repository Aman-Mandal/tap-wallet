import React from 'react';
import { View } from 'react-native';
import { T } from './Text';
import { Avatar, Coin } from './Bits';
import { Press } from './Press';
import { Icon } from './Icon';
import { colors } from '@/lib/theme';
import { countdown, num as fmtNum, timeAgo, token, usd } from '@/lib/format';
import type { Contact, Token, Tx } from '@/lib/mock';

/**
 * Transaction row (Figma ListRow). Light on the Home sheet, dark in Activity. One-line subtitle, amount with the token
 * symbol beneath it, and an amber countdown pill for scheduled sends.
 */
export function TxRow({ tx, c, now, onPress, dark }: { tx: Tx; c: Contact; now: number; onPress?: () => void; dark?: boolean }) {
  const sched = tx.status === 'scheduled';
  const cancelled = tx.status === 'cancelled' || tx.status === 'failed';
  const inc = tx.kind === 'receive';
  const sub = sched ? 'Scheduled · new address' : tx.status === 'failed' ? 'Failed' : cancelled ? 'Cancelled' : `${tx.swap ? (inc ? 'Swap · got' : 'Swap · paid') : inc ? 'Received' : 'Sent'} · ${timeAgo(tx.ts)}`;
  const amountText = (inc ? '+' : '−') + fmtNum(tx.amount);
  const fg = dark ? colors.white : colors.ink;
  const muted = dark ? colors.w55 : colors.inkMuted;
  return (
    <Press onPress={onPress} scaleTo={0.98} hapticKind="select">
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingVertical: 12,
          paddingHorizontal: 12,
          borderRadius: 18,
          backgroundColor: sched ? (dark ? 'rgba(242,169,59,0.10)' : '#FFF4E3') : dark ? 'rgba(255,255,255,0.05)' : colors.row,
          opacity: cancelled ? 0.55 : 1,
        }}
      >
        <View>
          <Avatar c={inc && !dark ? { ...c, hue: ['#3A3A40', '#1C1C1F'] } : c} size={44} radius={14} />
          <View
            style={{
              position: 'absolute',
              right: -3,
              bottom: -3,
              width: 18,
              height: 18,
              borderRadius: 9,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: sched ? colors.amber : inc ? colors.green : dark ? '#2A2A2E' : '#fff',
              borderWidth: 2,
              borderColor: dark ? '#141012' : sched ? '#FFF4E3' : '#fff',
            }}
          >
            <Icon name={sched ? 'clock' : tx.swap ? 'swap' : inc ? 'receive' : 'send'} size={9} color={sched ? '#3A1A00' : inc ? '#fff' : dark ? '#fff' : colors.ink} strokeWidth={2.6} />
          </View>
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <T v="bodyMedium" color={fg} numberOfLines={1}>
            {c.name}
          </T>
          <T v="caption" color={sched ? (dark ? '#F2C17A' : '#B8741A') : muted} numberOfLines={1}>
            {sub}
          </T>
        </View>
        <View style={{ alignItems: 'flex-end', gap: 3 }}>
          <T v="bodyMedium" color={inc ? colors.green : fg} style={[{ fontVariant: ['tabular-nums'] }, cancelled ? { textDecorationLine: 'line-through' } : null]}>
            {amountText}
          </T>
          {sched ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 99, backgroundColor: 'rgba(242,169,59,0.22)' }}>
              <Icon name="clock" size={10} color={dark ? colors.amber : '#B8741A'} strokeWidth={2.2} />
              <T v="caption" color={dark ? '#FFD49A' : '#9A5E0E'} style={{ fontSize: 11, lineHeight: 14, fontVariant: ['tabular-nums'] }}>
                {countdown((tx.readyAt ?? now) - now).short}
              </T>
            </View>
          ) : (
            <T v="caption" color={muted} style={{ fontSize: 11, lineHeight: 14, letterSpacing: 0.4 }}>
              {tx.symbol}
            </T>
          )}
        </View>
      </View>
    </Press>
  );
}

export function TokenLightRow({ t, onPress }: { t: Token; onPress?: () => void }) {
  return (
    <Press onPress={onPress} scaleTo={0.98} hapticKind="select">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 16, backgroundColor: colors.row }}>
        <Coin t={t} size={44} />
        <View style={{ flex: 1, gap: 2 }}>
          <T v="bodyMedium" color={colors.ink}>
            {t.symbol}
          </T>
          <T v="caption" color={colors.inkMuted}>
            {t.name}
          </T>
        </View>
        <View style={{ alignItems: 'flex-end', gap: 2 }}>
          <T v="bodyMedium" color={colors.ink}>
            {t.hasPrice ? usd(t.amount * t.price) : token(t.amount, t.symbol)}
          </T>
          <T v="caption" color={colors.inkMuted}>
            {t.hasPrice ? token(t.amount, t.symbol) : 'No price'}
          </T>
        </View>
      </View>
    </Press>
  );
}
