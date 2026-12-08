import PostHog from 'posthog-react-native';
import { setErrorReporter } from '@/chain/rpc';
import Constants from 'expo-constants';
import { scrubValue } from './scrub';

/**
 * Failure logs + a few funnel events for testers, via PostHog (free tier). Off unless EXPO_PUBLIC_POSTHOG_KEY is set.
 *
 * Privacy (docs/security.md: privacy + recovery phrase rules): never send card data (PAN, certificates, track 2, raw
 * signatures, APDUs), keys, or the recovery phrase. We send: event names, screen route templates, error kinds and short
 * messages, card-step diagnostics (step, status word, network RID), Solana program errors, device model / OS (PostHog
 * defaults), and the devnet wallet address. No session replay, no touch autocapture, no console capture. Every event
 * goes through `scrub` (long hex / base64 runs and runs of BIP-39 words are removed) before it leaves the phone.
 */

const KEY = process.env.EXPO_PUBLIC_POSTHOG_KEY;
const HOST = process.env.EXPO_PUBLIC_POSTHOG_HOST || 'https://us.i.posthog.com';

export const posthog: PostHog | null = KEY
  ? new PostHog(KEY, {
      host: HOST,
      captureAppLifecycleEvents: true,
      enableSessionReplay: false,
      disableGeoip: false,
      flushAt: 10,
      flushInterval: 10_000,
      errorTracking: { autocapture: { uncaughtExceptions: true, unhandledRejections: true, console: false } },
      before_send: (event) => (event ? ({ ...event, properties: scrubValue('', event.properties) } as typeof event) : null),
    })
  : null;

if (posthog) {
  posthog.register({ network: 'devnet', app_version: Constants.expoConfig?.version ?? '?', test_cards_enabled: process.env.EXPO_PUBLIC_TEST_CARDS === '1' });
}

export const telemetryOn = !!posthog;
/** Short id the tester can read out from Settings so we can find their logs. */
export const supportId = () => posthog?.getDistinctId() ?? null;

let screen = '';
export function setScreen(route: string) {
  if (route === screen) return;
  screen = route;
  posthog?.screen(route);
}

export function track(event: string, props: Record<string, unknown> = {}) {
  posthog?.capture(event, { screen, ...props } as never);
}

/** Links logs to the devnet wallet so a failed tx can be found on the explorer. */
export function setWallet(wallet: string | null, phoneKey?: string | null) {
  if (!posthog || !wallet) return;
  posthog.register({ wallet, ...(phoneKey ? { phone_key: phoneKey } : {}) });
}

const reported = new WeakSet<object>();
const lastSent = new Map<string, number>();
/**
 * Report a failure the user saw. `shown` = the sentence we showed; `where` = what the app was doing.
 * The same error object is reported once (humanError is sometimes called twice for one failure).
 */
export function reportFailure(e: unknown, shown: string, where?: string, extra: Record<string, unknown> = {}) {
  if (!posthog) return;
  if (e && typeof e === 'object') {
    if (reported.has(e)) return;
    reported.add(e);
  }
  // Background refreshes can fail the same way every 20 s (offline): one report per message per minute.
  const now = Date.now();
  const k = `${where ?? screen}|${shown}`;
  if ((lastSent.get(k) ?? 0) > now - 60_000) return;
  lastSent.set(k, now);
  const err = e as { name?: string; message?: string; kind?: string; diag?: unknown; logs?: string[]; code?: string; status?: number; signature?: string };
  posthog.capture('app_failure', {
    screen,
    where: where ?? screen,
    shown,
    error_name: err?.name,
    error_kind: err?.kind,
    error_code: err?.code,
    http_status: err?.status,
    error_message: String(err?.message ?? e ?? '').slice(0, 600),
    card: err?.diag,
    tx_logs: Array.isArray(err?.logs) ? err.logs.slice(-25) : undefined,
    signature: err?.signature,
    ...extra,
  } as never);
}

// Every error the user is shown goes through humanError() (src/chain/rpc.ts) → report it from there.
setErrorReporter((e, shown) => reportFailure(e, shown));
