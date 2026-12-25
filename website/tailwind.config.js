/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // MAGIDA Primary Brand System — MAGIDA Red & Sun Orange
        magida: {
          red: '#D91E2A',
          'red-deep': '#9E111B',
          'red-ember': '#F0323E',
          orange: '#FF7A1A',
          'orange-glow': '#FF9E3D',
          'orange-deep': '#D95B00',
        },
        obsidian: {
          950: '#070606',
          900: '#090807',
          850: '#100E0C',
          800: '#171412',
          700: '#24201C',
          600: '#38322C',
        },
        alabaster: {
          50: '#FFFFFF',
          100: '#FAF8F5',
          150: '#F4F0EA',
          200: '#EAE4DB',
          300: '#D9D0C3',
        },
        ink: {
          950: '#14110F',
          800: '#2A2521',
          600: '#5E564F',
          400: '#948A80',
        },
      },
      fontFamily: {
        display: ['"Bricolage Grotesque"', '"Plus Jakarta Sans"', 'system-ui', 'sans-serif'],
        sans: ['"Inter"', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'monospace'],
      },
      borderRadius: {
        '4xl': '2rem',
        '5xl': '2.5rem',
      },
      boxShadow: {
        'ember-glow': '0 0 60px -12px rgba(217, 30, 42, 0.42), 0 0 40px -10px rgba(255, 122, 26, 0.35)',
        'sun-glow': '0 16px 48px -12px rgba(255, 122, 26, 0.32)',
        'editorial-card': '0 1px 2px rgba(20, 17, 15, 0.04), 0 20px 50px -18px rgba(20, 17, 15, 0.09)',
        'dark-card': '0 24px 64px -20px rgba(0, 0, 0, 0.72), inset 0 1px 0 rgba(255, 245, 238, 0.08)',
      },
    },
  },
  plugins: [],
};
