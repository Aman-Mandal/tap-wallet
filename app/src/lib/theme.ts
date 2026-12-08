import { Dimensions } from 'react-native';

// Design tokens — mirror the Figma file "Card wallet — UI v0" (variables `Color`, `Radius`, Onest text styles).
export const colors = {
  bgBase: '#0B0506',
  bgDeep: '#3A0A0E',
  bgGlow: '#C4161C',
  crimson: '#E5262E',
  coral: '#FF6B57',
  coralSoft: '#FF8A73',
  blush: '#FFD2C4',
  amber: '#F2A93B',
  green: '#3FBF7F',
  surface1: '#121214',
  surface2: '#1C1C1F',
  sheet: '#F6F4F2',
  row: '#FFFFFF',
  navy: '#0F1B2D',
  ink: '#151518',
  inkMuted: '#8A8A93',
  white: '#FFFFFF',
  w80: 'rgba(255,255,255,0.8)',
  w64: 'rgba(255,255,255,0.64)',
  w55: 'rgba(255,255,255,0.55)',
  w40: 'rgba(255,255,255,0.4)',
  w16: 'rgba(255,255,255,0.16)',
  w12: 'rgba(255,255,255,0.12)',
  w08: 'rgba(255,255,255,0.08)',
  w06: 'rgba(255,255,255,0.06)',
} as const;

const { width: SW, height: SH } = Dimensions.get('window');
/** Short phones (iPhone SE / mini, small Androids): tighter layouts. */
export const compact = SH < 740;
export const screen = { w: SW, h: SH };
/** One page-heading size everywhere: 40 on wide phones, scales down so two-line headings never wrap badly. */
const H1 = Math.min(40, Math.floor((SW - 48) / 9.2));

export const radius = { sheet: 28, button: 28, row: 16, card: 22, tile: 12 } as const;
export const space = { gutter: 24 } as const;

export const fonts = {
  regular: 'Onest_400Regular',
  medium: 'Onest_500Medium',
  semibold: 'Onest_600SemiBold',
} as const;

export const type = {
  display: { fontFamily: fonts.medium, fontSize: 52, lineHeight: 54, letterSpacing: -2 },
  h1: { fontFamily: fonts.medium, fontSize: H1, lineHeight: Math.round(H1 * 1.14), letterSpacing: -H1 * 0.035 },
  amount: { fontFamily: fonts.medium, fontSize: 56, lineHeight: 62, letterSpacing: -2.2 },
  balance: { fontFamily: fonts.medium, fontSize: 48, lineHeight: 54, letterSpacing: -1.9 },
  title22: { fontFamily: fonts.medium, fontSize: 22, lineHeight: 28, letterSpacing: -0.4 },
  title17: { fontFamily: fonts.medium, fontSize: 17, lineHeight: 22, letterSpacing: -0.2 },
  body: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 21 },
  bodyMedium: { fontFamily: fonts.medium, fontSize: 15, lineHeight: 21 },
  caption: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 18 },
  label: { fontFamily: fonts.medium, fontSize: 11, lineHeight: 14, letterSpacing: 0.9, textTransform: 'uppercase' as const },
} as const;

/** Screen background gradients (top → bottom), one per mood. */
export const gradients = {
  welcome: ['#2A0508', '#8E0F16', '#D8303A', '#F2735F'],
  home: ['#3A0709', '#8E0F16', '#2A0508', '#0B0506', '#0B0506'],
  send: ['#7A0C12', '#C4161C', '#3A0709', '#0B0506', '#0B0506'],
  dark: ['#1A0507', '#0B0506', '#0B0506'],
  night: ['#120405', '#070203', '#0B0506'],
  hero: ['#FF8A73', '#F0453E', '#C4161C'],
  scheduled: ['#FFC58A', '#F08A3E', '#C4561C'],
  accent: ['#FF8A73', '#D9161F'],
  ice: ['#9BD8FF', '#3D7BD9', '#1A2E5A'],
} as const;

export const cardThemes = {
  crimson: ['#FF7A6B', '#D71F2A', '#7C0A12', '#2A0407'],
  teal: ['#5BB8AD', '#16585C', '#0A2C30', '#041315'],
  graphite: ['#74747C', '#34343A', '#18181C', '#0A0A0C'],
} as const;
export type CardTheme = keyof typeof cardThemes;
