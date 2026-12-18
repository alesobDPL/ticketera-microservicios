const preset = require('../../jest.preset');

module.exports = {
  ...preset,
  testMatch: ['**/*.test.ts', '!**/*.int.test.ts'],
  testPathIgnorePatterns: ['/node_modules/'],
  // Jest ejecuta las pruebas en CommonJS. Kysely se distribuye como ESM.
  transform: {
    ...preset.transform,
    '[/\\\\](?:kysely|promise-breaker)[/\\\\].*\\.js$': [
      'ts-jest',
      { tsconfig: { allowJs: true, isolatedModules: true } },
    ],
  },
  transformIgnorePatterns: [
    '[/\\\\]node_modules[/\\\\](?!\\.pnpm[/\\\\]|(?:kysely|promise-breaker)[/\\\\])',
  ],
};
