import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

// Haptic map: keypad ticks, slider tension + lock click, card detected (double beat),
// success pattern, errors (sharp buzz). Android uses native haptic constants (no Vibrator API).
const android = Platform.OS === 'android';
const safe = (p: Promise<unknown>) => {
  p.catch(() => {});
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const haptic = {
  tick: () =>
    safe(android ? Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Keyboard_Tap) : Haptics.selectionAsync()),
  select: () =>
    safe(android ? Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Segment_Tick) : Haptics.selectionAsync()),
  tap: () => safe(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  press: () =>
    safe(android ? Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Virtual_Key) : Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)),
  heavy: () => safe(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy)),
  lock: () =>
    safe(android ? Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Confirm) : Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid)),
  toggle: (on: boolean) =>
    safe(
      android
        ? Haptics.performAndroidHapticsAsync(on ? Haptics.AndroidHaptics.Toggle_On : Haptics.AndroidHaptics.Toggle_Off)
        : Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft),
    ),
  /** Card detected: double beat. */
  cardDetected: async () => {
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    await wait(90);
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
  },
  success: async () => {
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    await wait(140);
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft).catch(() => {});
  },
  warning: () => safe(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)),
  error: () =>
    safe(android ? Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Reject) : Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
};
