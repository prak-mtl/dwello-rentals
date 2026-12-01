import type { Config } from 'tailwindcss';
import animate from 'tailwindcss-animate';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        serif: ['Fraunces', 'Georgia', 'serif'],
      },
      fontSize: {
        'display': ['28px', { lineHeight: '36px', fontWeight: '600' }],
        'h2': ['22px', { lineHeight: '30px', fontWeight: '600' }],
        'h3': ['18px', { lineHeight: '26px', fontWeight: '600' }],
        'body': ['16px', { lineHeight: '24px' }],
        'sm': ['14px', { lineHeight: '20px' }],
        'xs': ['12px', { lineHeight: '16px' }],
      },
      colors: {
        primary: { DEFAULT: '#2354B0', hover: '#1C4592', soft: '#E9F1FF', fg: '#FFFFFF' },
        surface: { DEFAULT: '#FFFFFF', muted: '#F4F8FC', band: '#F3F3F3' },
        ink: { DEFAULT: '#1A1A1A', muted: '#6B7280' },
        line: '#E5E7EB',
        danger: { DEFAULT: '#D92D20', soft: '#FEF3F2' },
        success: { DEFAULT: '#067647', soft: '#ECFDF3' },
        info: { DEFAULT: '#175CD3', soft: '#EFF8FF' },
        neutral: { DEFAULT: '#475467', soft: '#F2F4F7' },
        warn: { DEFAULT: '#B54708', soft: '#FFFAEB' },
        teal: { bg: '#E8F7F4', line: '#7CCFC0', fg: '#1F7A6A' },
      },
      spacing: { rail: '75px' },
      borderRadius: { card: '12px', input: '10px', modal: '16px', img: '12px' },
      boxShadow: {
        card: '0 1px 2px rgba(16,24,40,.06), 0 1px 3px rgba(16,24,40,.08)',
        pop: '0 12px 32px rgba(16,24,40,.14)',
      },
    },
  },
  plugins: [animate],
} satisfies Config;
