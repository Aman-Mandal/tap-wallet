import { useEffect } from 'react';
import { DeviceMotion } from 'expo-sensors';
import { makeMutable, withSpring } from 'react-native-reanimated';

/**
 * Phone tilt in [-1, 1] on both axes, shared by every "live" card (one sensor subscription, ref-counted).
 * Drives the moving highlight / iridescence on BankCard so the metal reacts to how you hold the phone.
 */
export const tiltX = makeMutable(0);
export const tiltY = makeMutable(0);

let users = 0;
let sub: { remove: () => void } | null = null;
const clamp = (v: number, a: number) => Math.max(-a, Math.min(a, v));
const SPRING = { damping: 22, stiffness: 90, mass: 0.8 };
// Natural reading posture is ~40° pitched back; treat that as neutral.
const NEUTRAL_BETA = 0.7;

function start() {
  DeviceMotion.isAvailableAsync()
    .then((ok) => {
      if (!ok || users === 0 || sub) return;
      DeviceMotion.setUpdateInterval(50);
      sub = DeviceMotion.addListener(({ rotation }) => {
        if (!rotation) return;
        tiltX.set(withSpring(clamp(rotation.gamma, 0.55) / 0.55, SPRING));
        tiltY.set(withSpring(clamp(rotation.beta - NEUTRAL_BETA, 0.55) / 0.55, SPRING));
      });
    })
    .catch(() => {});
}

export function useTilt(enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    users += 1;
    if (users === 1) start();
    return () => {
      users -= 1;
      if (users === 0) {
        sub?.remove();
        sub = null;
        tiltX.set(withSpring(0, SPRING));
        tiltY.set(withSpring(0, SPRING));
      }
    };
  }, [enabled]);
}
