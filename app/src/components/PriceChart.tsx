import React, { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import { colors } from '@/lib/theme';

/** A calm price line with a soft fill. `points` = [timestamp ms, price]; color follows the range's direction. */
export function PriceChart({ points, width, height = 150 }: { points: [number, number][]; width: number; height?: number }) {
  const { line, area, up } = useMemo(() => {
    if (points.length < 2) return { line: '', area: '', up: true };
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const lo = Math.min(...ys);
    const hi = Math.max(...ys);
    const pad = (hi - lo) * 0.12 || hi * 0.01 || 1;
    const X = (x: number) => ((x - x0) / (x1 - x0 || 1)) * width;
    const Y = (y: number) => height - 6 - ((y - (lo - pad)) / (hi + pad - (lo - pad))) * (height - 12);
    const l = points.map(([x, y], i) => `${i ? 'L' : 'M'}${X(x).toFixed(1)},${Y(y).toFixed(1)}`).join(' ');
    return { line: l, area: `${l} L${width},${height} L0,${height} Z`, up: ys[ys.length - 1] >= ys[0] };
  }, [points, width, height]);
  const c = up ? colors.green : colors.coralSoft;
  if (!line) return <View style={{ width, height }} />;
  return (
    <Svg width={width} height={height}>
      <Defs>
        <LinearGradient id="fill" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={c} stopOpacity={0.28} />
          <Stop offset="1" stopColor={c} stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <Path d={area} fill="url(#fill)" />
      <Path d={line} stroke={c} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
    </Svg>
  );
}
