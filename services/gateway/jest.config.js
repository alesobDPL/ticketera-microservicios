const preset = require('../../jest.preset');

module.exports = {
  ...preset,
  testMatch: ['**/*.test.ts', '!**/*.int.test.ts'],
  testPathIgnorePatterns: ['/node_modules/'],
};
