import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/src-tauri/target/**',
      'apps/mobile/ios/**',
      'apps/mobile/android/**',
      'packages/ui/playwright-report/**',
      'packages/ui/test-results/**',
      'packages/ui/dist/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ['packages/ui/src/**', 'apps/desktop/src/**', 'apps/mobile/src/**'],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
  {
    files: ['packages/ui/src/**', 'apps/desktop/src/**', 'apps/mobile/src/**'],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-ignore': 'allow-with-description',
          'ts-expect-error': 'allow-with-description',
          minimumDescriptionLength: 10,
        },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
        },
      ],
    },
  },
  {
    files: ['packages/core/**'],
    rules: {
      'no-restricted-globals': [
        'error',
        ...['window', 'document', 'localStorage', 'sessionStorage', 'navigator', 'HTMLElement'].map((name) => ({
          name,
          message: 'packages/core is DOM-free; use globalThis.crypto / globalThis.indexedDB only',
        })),
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['react', 'react-dom', 'react/*', '@codemirror/*', 'zustand'],
              message: 'packages/core must not import UI/DOM libraries',
            },
          ],
        },
      ],
    },
  },
);
