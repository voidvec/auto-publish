#!/usr/bin/env node
import { runPubCli } from '../src/index.mjs';

const code = await runPubCli(process.argv.slice(2));
if (typeof code === 'number' && code !== 0) process.exitCode = code;
