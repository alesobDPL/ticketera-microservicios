const preset = require('../jest.preset');

module.exports = {
  ...preset,
  testPathIgnorePatterns: ['/node_modules/'],
};
