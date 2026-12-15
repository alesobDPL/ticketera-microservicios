const path = require('node:path');
const { createDefaultPreset } = require('ts-jest');

module.exports = {
  ...createDefaultPreset({ tsconfig: { isolatedModules: true } }),
  testEnvironment: 'node',
  testMatch: ['**/*.test.ts'],
  testPathIgnorePatterns: ['/node_modules/', '\\.int\\.test\\.ts$'],
  moduleNameMapper: {
    '^@ticketera/(.*)$': path.join(__dirname, 'packages', '$1', 'src'),
  },
};
