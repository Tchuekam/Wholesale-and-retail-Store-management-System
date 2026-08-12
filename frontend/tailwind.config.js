/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      screens: {
        // Small phones (iPhone SE and similar) hide secondary labels below this.
        xs: '400px',
      },
      colors: {
        // Royal blue is the single brand hue. 600 is the action colour (5.1:1 on
        // white); 500 is the brand anchor and is NOT used for small text.
        royal: {
          50: '#EFF4FF',
          100: '#DCE6FF',
          200: '#BFD1FF',
          300: '#93B0FF',
          400: '#6486FB',
          500: '#4169E1',
          600: '#3055CC',
          700: '#2743A3',
          800: '#1F3480',
          900: '#1B2C66',
        },
        ink: {
          DEFAULT: '#12172B',
          900: '#12172B',
          700: '#333C5C',
          500: '#5B658A',
          400: '#7C87AC',
          300: '#A6AFCB',
        },
        paper: '#FFFFFF',
        // Page background behind the glass. Very slightly blue so white cards read.
        canvas: '#F4F7FE',
        success: { DEFAULT: '#12855A', soft: '#E6F5EE' },
        warning: { DEFAULT: '#B7791F', soft: '#FDF3E2' },
        danger: { DEFAULT: '#D0342C', soft: '#FDECEB' },
        info: { DEFAULT: '#2563EB', soft: '#E7EFFE' },
      },
      fontFamily: {
        display: ['"Manrope"', 'system-ui', 'sans-serif'],
        sans: ['"Inter"', 'system-ui', 'sans-serif'],
        mono: ['"IBM Plex Mono"', 'ui-monospace', 'monospace'],
      },
      borderRadius: {
        xl: '0.875rem',
        '2xl': '1.125rem',
        '3xl': '1.5rem',
        '4xl': '2rem',
      },
      boxShadow: {
        // A quiet elevation ladder. Glass surfaces add their own inset highlight.
        card: '0 1px 2px rgba(18,23,43,0.04), 0 2px 8px rgba(18,23,43,0.04)',
        lift: '0 4px 12px rgba(18,23,43,0.06), 0 1px 3px rgba(18,23,43,0.05)',
        float: '0 12px 32px rgba(18,23,43,0.10), 0 2px 8px rgba(18,23,43,0.05)',
        glass: '0 8px 32px rgba(31,53,128,0.10), inset 0 1px 0 rgba(255,255,255,0.65)',
        'royal-glow': '0 6px 20px rgba(48,85,204,0.28)',
      },
      keyframes: {
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'sheet-in': {
          from: { transform: 'translateY(12px)', opacity: '0' },
          to: { transform: 'translateY(0)', opacity: '1' },
        },
        'toast-in': {
          from: { transform: 'translateY(8px) scale(0.97)', opacity: '0' },
          to: { transform: 'translateY(0) scale(1)', opacity: '1' },
        },
        'pop-in': {
          '0%': { transform: 'scale(0.94)', opacity: '0' },
          '60%': { transform: 'scale(1.02)' },
          '100%': { transform: 'scale(1)', opacity: '1' },
        },
        shimmer: {
          from: { backgroundPosition: '200% 0' },
          to: { backgroundPosition: '-200% 0' },
        },
        drift: {
          '0%, 100%': { transform: 'translate3d(0,0,0) scale(1)' },
          '50%': { transform: 'translate3d(0,-18px,0) scale(1.04)' },
        },
      },
      animation: {
        'fade-in': 'fade-in 140ms ease-out',
        'sheet-in': 'sheet-in 200ms cubic-bezier(0.22, 1, 0.36, 1)',
        'toast-in': 'toast-in 180ms cubic-bezier(0.22, 1, 0.36, 1)',
        'pop-in': 'pop-in 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        shimmer: 'shimmer 1.4s linear infinite',
        drift: 'drift 18s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};
