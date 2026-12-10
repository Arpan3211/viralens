import type { Config } from 'tailwindcss';

export default {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          950: '#0b0b0c',
          900: '#121214',
          850: '#17171a',
          800: '#1d1d21',
          700: '#2a2a30',
          600: '#3a3a42',
          500: '#55555f',
          400: '#7c7c88',
          300: '#a3a3ae',
          200: '#c9c9d1',
          100: '#e6e6ea',
        },
        paper: { DEFAULT: '#f6f4ef', dim: '#e9e6dd' },
        amber: { DEFAULT: '#d9a35a', soft: '#3a2c17', pale: '#f8edd9', ink: '#8a5a1e' },
        sage: { DEFAULT: '#8fb69a', soft: '#182a1d' },
        ember: { DEFAULT: '#b8563f', soft: '#331714', pale: '#f7e3de' },
      },
      fontFamily: {
        sans: ['ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'sans-serif'],
        serif: ['ui-serif', 'Iowan Old Style', 'Palatino', 'Georgia', 'Times New Roman', 'serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      keyframes: {
        'fade-up': { from: { opacity: '0', transform: 'translateY(4px)' }, to: { opacity: '1', transform: 'none' } },
        pulseSoft: { '0%,100%': { opacity: '1' }, '50%': { opacity: '0.45' } },
      },
      animation: {
        'fade-up': 'fade-up 180ms ease-out both',
        'pulse-soft': 'pulseSoft 1.4s ease-in-out infinite',
      },
    },
  },
  plugins: [],
} satisfies Config;
