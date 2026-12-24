#!/usr/bin/env node
import { CSDN_CONTRACT } from '../src/index.mjs';

process.stdout.write(`${JSON.stringify({ ok: true, contract: CSDN_CONTRACT }, null, 2)}\n`);
