import React from 'react';
import { Platform, StyleSheet, View, type ViewProps } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { BlurView } from 'expo-blur';

/**
 * Glass surface (Figma: 8% white fill + 1 px top-lit border + background blur).
 * Android: BlurView needs a BlurTargetView, so we use a translucent fill there (same look on our dark gradients).
 */
export function Glass({ style, children, radius = 28, fill = 0.08, blur = false, ...p }: ViewProps & { radius?: number; fill?: number; blur?: boolean }) {
  return (
    <View {...p} style={[{ borderRadius: radius, overflow: 'hidden' }, style]}>
      {blur && Platform.OS === 'ios' ? <BlurView intensity={30} tint="dark" style={StyleSheet.absoluteFill} /> : null}
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: `rgba(255,255,255,${fill})` }]} />
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(255,255,255,0.10)', 'rgba(255,255,255,0)']}
        style={[StyleSheet.absoluteFill, { bottom: '55%' }]}
      />
      {children}
    </View>
  );
}
