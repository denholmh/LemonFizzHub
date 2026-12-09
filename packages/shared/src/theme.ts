/**
 * Brand tokens, carried over from the SwiftUI mockup (design/swiftui-mockup/.../Shared/Theme.swift).
 * These are PLACEHOLDER colours until the real Lemon Fizz palette is supplied.
 */
export const colors = {
  /** Primary brand fill (buttons, highlights) */
  lemon: '#FFD84D',
  /** Deeper yellow for accents on the lemon fill */
  zest: '#F5A800',
  /** Interactive text, links, positive states */
  leaf: '#1F7A4D',
  /** Secondary pop colour */
  fizz: '#FF7FA5',
  /** Text */
  ink: '#23262B',
  /** App background */
  cream: '#FFF9E6',
  /** Warnings, roster gaps */
  alert: '#D64545',
  white: '#FFFFFF',
  muted: '#6B6F76',
} as const;

export const radii = {
  button: 14,
  card: 18,
  bubble: 18,
  pill: 999,
} as const;

export type ColorToken = keyof typeof colors;
