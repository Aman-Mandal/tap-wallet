import React, { useState } from 'react';
import { Platform, TextInput, View } from 'react-native';
import { usePreventScreenCapture } from 'expo-screen-capture';
import type { Keypair, PublicKey } from '@solana/web3.js';
import { T } from '@/components/Text';
import { Button } from '@/components/Button';
import { isValidPhrase, keyFromWords, normalizeWords, WORDS } from '@/chain/recovery';
import { colors } from '@/lib/theme';
import { haptic } from '@/lib/haptics';

const WORDSET = new Set(WORDS);

/**
 * Type the 12-word recovery phrase. No suggestions / autocorrect / autofill (the keyboard must not learn the words),
 * screenshots blocked while this is on screen, nothing stored. The derived key is handed to `onKey` for ONE transaction
 * and must not be kept. `expected` = this wallet's recovery key on chain; a different phrase is rejected here.
 */
export function PhraseEntry({ expected, busy, cta = 'Continue', onKey, anyWallet }: { expected: PublicKey | null; busy?: boolean; cta?: string; onKey: (k: Keypair) => void; anyWallet?: boolean }) {
  usePreventScreenCapture('phrase-entry');
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const words = normalizeWords(text);
  const unknown = words.filter((x) => !WORDSET.has(x)).length;

  const submit = () => {
    setErr(null);
    if (!expected && !anyWallet) return setErr('This wallet has no recovery phrase on record.');
    if (!isValidPhrase(words)) return setErr(words.length !== 12 ? `Enter all 12 words (${words.length} so far).` : unknown ? `${unknown} word${unknown > 1 ? 's are' : ' is'} not on the recovery word list.` : 'Those words aren’t a valid phrase. Check the order.');
    setChecking(true);
    // Deriving the key takes a moment in JS; let the spinner render first.
    setTimeout(() => {
      try {
        const k = keyFromWords(words);
        if (expected && !k.publicKey.equals(expected)) {
          setErr('That phrase belongs to a different wallet, or an older phrase that was replaced.');
          haptic.error();
          return;
        }
        setText('');
        onKey(k);
      } catch (e) {
        setErr((e as Error).message);
      } finally {
        setChecking(false);
      }
    }, 50);
  };

  return (
    <View style={{ gap: 12 }}>
      <View style={{ borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.06)', padding: 14, minHeight: 130 }}>
        <TextInput
          value={text}
          onChangeText={(t) => {
            setText(t);
            setErr(null);
          }}
          placeholder="word1 word2 word3 …"
          placeholderTextColor={colors.w40}
          multiline
          autoCorrect={false}
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          importantForAutofill="no"
          textContentType="none"
          // Android: a password-style keyboard turns off suggestions and learning.
          keyboardType={Platform.OS === 'android' ? 'visible-password' : 'default'}
          style={{ color: '#fff', fontFamily: 'Onest_500Medium', fontSize: 16, lineHeight: 24, textAlignVertical: 'top', minHeight: 100 }}
        />
      </View>
      <T v="caption" color={err ? '#FFB3A8' : colors.w55}>
        {err ?? `${words.length}/12 words${unknown ? ` · ${unknown} not recognised` : ''}. Typed only on this phone, never stored or sent.`}
      </T>
      <Button label={checking ? 'Checking…' : cta} kind="accent" loading={checking || busy} disabled={words.length !== 12} onPress={submit} />
    </View>
  );
}
