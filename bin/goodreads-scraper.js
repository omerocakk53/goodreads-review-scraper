#!/usr/bin/env node
'use strict';

const { main } = require('../src/cli');

main(process.argv.slice(2)).catch((err) => {
  console.error(`[HATA] ${err && err.message ? err.message : err}`);
  process.exitCode = 1;
});
