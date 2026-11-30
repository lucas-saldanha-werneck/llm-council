#!/usr/bin/env node
// Makes the standalone council script for the Agensi package from the plugin's own council.mjs,
// so there is one source of truth. The copy has the default config embedded and reads or writes
// no file unless the user asks (--question-file, --save-dir).
//
// Usage: node scripts/build-agensi.mjs <output council.mjs>

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = path.join(ROOT, "skills", "llm-council", "scripts", "council.mjs");
const CONFIG = path.join(ROOT, "skills", "llm-council", "config.json");

const out = process.argv[2];
if (!out) {
  console.error("Usage: node scripts/build-agensi.mjs <output council.mjs>");
  process.exit(1);
}

let code = fs.readFileSync(SRC, "utf8");
const config = JSON.parse(fs.readFileSync(CONFIG, "utf8"));

function swap(from, to) {
  const n = code.split(from).length - 1;
  if (n !== 1) {
    console.error(`ERROR: expected exactly one line "${from}" in ${SRC}, found ${n}.`);
    process.exit(1);
  }
  code = code.replace(from, to);
}
// A Windows checkout may have CRLF line ends; "." never matches "\r", so normalize first.
code = code.replace(/\r\n/g, "\n").replace(/^#!.*\n/, "");
// Whole-line comments are dropped to keep the script's logic under the marketplace's 20 KB guideline
// (council.mjs has no multi-line string with a line that starts with //). A short header replaces them.
code = code.split("\n").filter(l => !/^\s*\/\//.test(l)).join("\n");
code = "// LLM Council (standalone): 3-stage multi-model deliberation through OpenRouter.\n" +
  "// Usage: node council.mjs [--dry-run] [--models a,b] [--chairman c] [--save-dir dir] --question-file <file|->\n" + code;
swap("const STANDALONE = false;", "const STANDALONE = true;");
swap("const EMBEDDED_CONFIG = null;", `const EMBEDDED_CONFIG = ${JSON.stringify(config)};`);

// The marketplace allows no links to code hosts in the package.
if (/github\.com|gitlab\.com|bitbucket\.org/i.test(code)) {
  console.error("ERROR: the standalone script contains a code-host link; remove it from council.mjs.");
  process.exit(1);
}

const logicBytes = Buffer.byteLength(code) - Buffer.byteLength(JSON.stringify(config));
if (logicBytes > 20000) {
  console.error(`ERROR: the script's logic is ${logicBytes} bytes; the marketplace guideline is under 20 KB.`);
  process.exit(1);
}

fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
fs.writeFileSync(out, code);
console.error(`Built ${out} (${Buffer.byteLength(code)} bytes)`);
