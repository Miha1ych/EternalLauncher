// Lint catches what plain JavaScript lets through silently: a misspelled or undefined
// name, a variable nobody reads, a React hook called conditionally. Style is not checked.
// Runs as part of `npm run check`.
const js = require('@eslint/js');
const globals = require('globals');
const react = require('eslint-plugin-react');
const reactHooks = require('eslint-plugin-react-hooks');

module.exports = [
  { ignores: ['dist/**', 'release/**', 'node_modules/**', 'build/**', 'eternal-agent/**'] },
  js.configs.recommended,
  {
    // Main process, preload, scripts and tests: CommonJS on Node.
    files: ['electron/**/*.js', 'scripts/**/*.js', 'test/**/*.js', '*.js'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'commonjs', globals: { ...globals.node } },
  },
  {
    // The overlay page runs in a browser-like context; E2E tests pass callbacks to page.evaluate that run in the window.
    files: ['electron/overlay/overlay.js', 'test/e2e/**/*.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // The window: ES modules + JSX.
    files: ['src/**/*.{js,jsx}'],
    plugins: { react, 'react-hooks': reactHooks },
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    settings: { react: { version: '18' } },
    rules: {
      'react/jsx-uses-vars': 'error',
      'react/jsx-uses-react': 'error',
      'react/jsx-no-undef': 'error',
      'react-hooks/rules-of-hooks': 'error',
    },
  },
  {
    files: ['vite.config.js'],
    languageOptions: { sourceType: 'module' },
  },
  {
    // Old disable comments for rules this config does not run are harmless; don't fail on them.
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: {
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      // Sanitizers strip \x00-\x1f and ANSI escapes on purpose.
      'no-control-regex': 'off',
      'no-useless-escape': 'off',
      'no-irregular-whitespace': ['error', { skipStrings: true, skipComments: true, skipTemplates: true, skipRegExps: true, skipJSXText: true }],
    },
  },
];
