import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

export default [
  { ignores: ['**/dist/**', '**/.next/**', '**/coverage/**'] },
  { ...js.configs.recommended, files: ['**/*.ts', '**/*.tsx'] },
  ...tseslint.configs.recommended,
  prettier,
];
