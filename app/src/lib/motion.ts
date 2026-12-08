import { Easing, FadeIn, FadeInDown, FadeInRight, Keyframe } from 'react-native-reanimated';

// One motion language for the whole app (no bouncy springs on entrances).
// "Expo out" curve: fast start, long soft settle, no overshoot.
export const EASE = Easing.bezier(0.16, 1, 0.3, 1);
export const DUR = 560;

/** Fade + rise 18 px. */
export const rise = (delay = 0, duration = DUR) => FadeInDown.delay(delay).duration(duration).easing(EASE).withInitialValues({ opacity: 0, transform: [{ translateY: 18 }] });

/** Fade + slide in from the right (horizontal lists). */
export const slideIn = (delay = 0) => FadeInRight.delay(delay).duration(DUR).easing(EASE);

export const fade = (delay = 0, duration = 420) => FadeIn.delay(delay).duration(duration).easing(EASE);

/** Gentle pop for hero objects (cards, QR, avatars): 0.94 → 1 with a small rise. Never overshoots. */
export const pop = (delay = 0, duration = 620) =>
  new Keyframe({
    0: { opacity: 0, transform: [{ translateY: 14 }, { scale: 0.94 }] },
    100: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }], easing: EASE },
  })
    .delay(delay)
    .duration(duration);

/** Small badges / check marks: 0.6 → 1, still no overshoot. */
export const popSmall = (delay = 0) =>
  new Keyframe({
    0: { opacity: 0, transform: [{ scale: 0.6 }] },
    100: { opacity: 1, transform: [{ scale: 1 }], easing: EASE },
  })
    .delay(delay)
    .duration(420);

/** Critically-damped spring for gestures (snap without wobble). */
export const SNAP = { damping: 26, stiffness: 220, mass: 1 } as const;
