#!/usr/bin/env node
'use strict';

const { main } = require('../src/cli');

// pkg/SEA gibi tek dosyalık paketlerde fetch (undici) keep-alive bağlantıları veya
// readline zamanlayıcıları süreci bir süre daha ayakta tutabilir. İş bitince
// açıkça çıkarak hem terminalde hem çift tıklanan pencerede anında kapanmayı garanti et.
main(process.argv.slice(2))
  .then(() => {
    process.exit(typeof process.exitCode === 'number' ? process.exitCode : 0);
  })
  .catch((err) => {
    console.error(`[HATA] ${err && err.message ? err.message : err}`);
    process.exit(1);
  });
