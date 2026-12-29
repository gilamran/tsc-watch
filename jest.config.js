/** @type {import('ts-jest/dist/types').JestConfigWithTsJest} */
module.exports = {
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig-test.json' }] },
  testEnvironment: 'node',
  testMatch: ["**/src/test/*.test.ts"],
  testTimeout: 30000,
};