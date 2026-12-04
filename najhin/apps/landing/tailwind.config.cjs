/** @type {import('tailwindcss').Config} */
const path = require('path');
module.exports = {
  // Absolute globs: the CLI is invoked from the repo root, so relative paths would silently match nothing.
  content: [path.join(__dirname, 'src/**/*.{ts,tsx}')],
  theme: { extend: { fontFamily: { sans: ['Inter', 'ui-sans-serif', 'system-ui'] } } },
  plugins: [],
};
