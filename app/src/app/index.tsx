import { View } from 'react-native';
import { Redirect } from 'expo-router';
import { useWallet } from '@/lib/store';
import { colors } from '@/lib/theme';

/** Entry: first run → onboarding; returning user → biometric unlock (once per session) → home. */
export default function Index() {
  const w = useWallet();
  if (w.status === 'booting') return <View style={{ flex: 1, backgroundColor: colors.bgBase }} />;
  if (w.status === 'restoring') return <Redirect href="/restore/wait" />;
  if (w.status === 'removed') return <Redirect href="/removed" />;
  if (!w.onboarded) return <Redirect href="/welcome" />;
  if (!w.unlocked) return <Redirect href="/unlock" />;
  return <Redirect href="/(tabs)" />;
}
