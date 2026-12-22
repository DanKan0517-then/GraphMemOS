/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: { 0: '#08090B', 1: '#0C0D10', 2: '#101216', 3: '#15191F', 4: '#1B2028' },
        line: { DEFAULT: 'rgba(160,174,192,0.12)', strong: 'rgba(160,174,192,0.22)' },
        bone: { DEFAULT: '#ECE8E1', dim: '#B9B5AE' },
        mist: { DEFAULT: '#8A93A0', dim: '#5E6672', faint: '#3C434D' },
        mem: { DEFAULT: '#63F5A6', deep: '#2FBF78', soft: 'rgba(99,245,166,0.12)' },
        mint: { DEFAULT: '#8FE3D6' },
        amber: { DEFAULT: '#E9B460', soft: 'rgba(233,180,96,0.12)' },
        rust: { DEFAULT: '#E5826B', soft: 'rgba(229,130,107,0.12)' },
      },
      fontFamily: {
        sans: ['Geist', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['"Geist Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
        display: ['"Instrument Serif"', 'ui-serif', 'Georgia', 'serif'],
      },
      fontSize: { '2xs': ['10.5px', '14px'] },
      borderRadius: { sm: '3px', DEFAULT: '5px', md: '6px', lg: '8px' },
    },
  },
  plugins: [],
}
