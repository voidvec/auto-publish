#!/usr/bin/env node
import { ZHIHU_CONTRACT } from '../src/index.mjs';

process.stdout.write(`${JSON.stringify({ ok: true, contract: ZHIHU_CONTRACT }, null, 2)}\n`);
