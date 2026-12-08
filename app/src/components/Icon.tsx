import React from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

// Same 1.6-stroke icon set as the Figma foundations page.
const P = (d: string) => <Path d={d} />;
const icons = {
  send: [P('M22 2 11 13'), P('M22 2 15 22 11 13 2 9 22 2z')],
  receive: [P('M17 7 7 17'), P('M17 17H7V7')],
  swap: [P('M7 4v16'), P('m3 8 4-4 4 4'), P('M17 20V4'), P('m21 16-4 4-4-4')],
  scan: [P('M3 7V5a2 2 0 0 1 2-2h2'), P('M17 3h2a2 2 0 0 1 2 2v2'), P('M21 17v2a2 2 0 0 1-2 2h-2'), P('M7 21H5a2 2 0 0 1-2-2v-2'), P('M7 12h10')],
  more: [<Circle key="a" cx={5} cy={12} r={1.2} />, <Circle key="b" cx={12} cy={12} r={1.2} />, <Circle key="c" cx={19} cy={12} r={1.2} />],
  bell: [P('M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9'), P('M10.3 21a1.94 1.94 0 0 0 3.4 0')],
  back: [P('M19 12H5'), P('M12 19l-7-7 7-7')],
  arrow: [P('M5 12h14'), P('M12 5l7 7-7 7')],
  shield: [P('M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'), P('m9 12 2 2 4-4')],
  bolt: [P('M13 2 3 14h9l-1 8 10-12h-9l1-8z')],
  home: [P('m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'), P('M9 22V12h6v10')],
  card: [<Rect key="r" x={2} y={5} width={20} height={14} rx={2} />, P('M2 10h20')],
  activity: [P('M22 12h-4l-3 9L9 3l-3 9H2')],
  lock: [<Rect key="r" x={3} y={11} width={18} height={11} rx={2} />, P('M7 11V7a5 5 0 0 1 10 0v4')],
  contactless: [P('M8.5 8.5a5 5 0 0 1 0 7'), P('M12 6a8.5 8.5 0 0 1 0 12'), P('M15.5 3.5a12 12 0 0 1 0 17')],
  clock: [<Circle key="c" cx={12} cy={12} r={10} />, P('M12 6v6l4 2')],
  backspace: [P('M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z'), P('m18 9-6 6'), P('m12 9 6 6')],
  check: [P('M20 6 9 17l-5-5')],
  close: [P('M18 6 6 18'), P('M6 6l12 12')],
  info: [<Circle key="c" cx={12} cy={12} r={10} />, P('M12 16v-4'), P('M12 8h.01')],
  sparkle: [P('M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z')],
  chevron: [P('m9 18 6-6-6-6')],
  chevronDown: [P('m6 9 6 6 6-6')],
  qr: [<Rect key="a" x={3} y={3} width={7} height={7} rx={1.5} />, <Rect key="b" x={14} y={3} width={7} height={7} rx={1.5} />, <Rect key="c" x={3} y={14} width={7} height={7} rx={1.5} />, P('M14 14h3v3M21 14v.01M17 21h4v-4M14 21v-3')],
  copy: [<Rect key="r" x={9} y={9} width={12} height={12} rx={2} />, P('M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1')],
  share: [P('M12 3v13'), P('m7 8 5-5 5 5'), P('M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5')],
  fingerprint: [P('M12 11c0 3 .5 6-1 9'), P('M8.5 7.5A5 5 0 0 1 17 11c0 2.5-.2 4.6-.8 6.5'), P('M7 11c0 2.4-.6 4.3-1.6 5.7'), P('M5.2 6.3A9 9 0 0 1 21 11c0 1.4-.1 2.8-.3 4'), P('M3 11a9 9 0 0 1 .7-3.5'), P('M15 13.5c0 2.6-.5 5-1.6 7')],
  snow: [P('M12 2v20M4.9 4.9l14.2 14.2M2 12h20M4.9 19.1 19.1 4.9'), P('m9 4 3 2 3-2M9 20l3-2 3 2M4 9l2 3-2 3M20 9l-2 3 2 3')],
  book: [P('M4 19.5V5a2 2 0 0 1 2-2h13v16H6.5A2.5 2.5 0 0 0 4 21.5'), P('M8 7h7M8 11h5')],
  key: [<Circle key="c" cx={7.5} cy={15.5} r={4.5} />, P('m10.7 12.3 9.8-9.8M17 6l3 3M14.5 8.5l2 2')],
  phone: [<Rect key="r" x={6} y={2} width={12} height={20} rx={3} />, P('M11 18h2')],
  alert: [P('M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z'), P('M12 9v4M12 17h.01')],
  plus: [P('M12 5v14M5 12h14')],
  settings: [<Circle key="c" cx={12} cy={12} r={3} />, P('M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1')],
  refresh: [P('M21 12a9 9 0 1 1-3-6.7L21 8'), P('M21 3v5h-5')],
  search: [<Circle key="c" cx={11} cy={11} r={7} />, P('m20 20-3.5-3.5')],
  trash: [P('M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14')],
  edit: [P('M12 20h9'), P('M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z')],
  wallet: [P('M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3'), P('M21 9h-6a3 3 0 0 0 0 6h6z')],
  user: [<Circle key="c" cx={12} cy={8} r={4} />, P('M4 21a8 8 0 0 1 16 0')],
  link: [P('M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7'), P('M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7')],
  eye: [P('M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z'), <Circle key="c" cx={12} cy={12} r={3} />],
  code: [P('m16 18 6-6-6-6'), P('m8 6-6 6 6 6')],
} as const;

export type IconName = keyof typeof icons;

export function Icon({ name, size = 22, color = '#fff', strokeWidth = 1.6 }: { name: IconName; size?: number; color?: string; strokeWidth?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      {icons[name].map((el, i) => React.cloneElement(el as React.ReactElement, { key: i }))}
    </Svg>
  );
}
