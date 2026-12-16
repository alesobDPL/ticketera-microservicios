const path = require('node:path');
const preset = require('../../jest.preset');
const { createDefaultPreset } = require('ts-jest');

module.exports = {
  ...preset,
  ...createDefaultPreset({
    tsconfig: {
      isolatedModules: true,
      jsx: 'react-jsx',
      rootDir: path.resolve(__dirname, '../..'),
    },
  }),
  testEnvironment: 'jsdom',
  testMatch: ['**/*.test.ts', '**/*.test.tsx'],
  modulePathIgnorePatterns: ['<rootDir>/.next/'],
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  moduleNameMapper: {
    ...preset.moduleNameMapper,
    '\\.css$': '<rootDir>/jest.css.stub.js',
  },
};
