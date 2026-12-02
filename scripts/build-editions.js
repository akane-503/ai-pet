'use strict';

const path = require('node:path');
const pkg = require('../package.json');
const { COMPONENT_FILES } = require('../src/main/components');
const { stageRelease } = require('./build-components');

try {
  const result = stageRelease(path.resolve(__dirname, '..'), pkg, COMPONENT_FILES, {
    directoryOnly: process.argv.includes('--dir')
  });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
