/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#eff6ff',
          100: '#dbeafe',
          500: '#3b82f6',
          600: '#2563eb',
          700: '#1d4ed8',
          900: '#1e3a8a',
        },
        vault: {
          nav: '#141440',
          bg: '#EDE9FE',
          surface: '#F5F3FF',
          primary: '#6D28D9',
          primaryHover: '#5B21B6',
          accent: '#8B5CF6',
          heading: '#0F1035',
          card: '#FFFFFF',
          muted: '#475569',
          border: '#DDD6FE',
        },
      },
    },
  },
  plugins: [],
};
