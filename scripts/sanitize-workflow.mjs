#!/usr/bin/env node
// Sanitise an n8n workflow export before committing it to a public repository.
//
// Usage:
//   node scripts/sanitize-workflow.mjs workflows/order-intake.raw.json workflows/order-intake.json
//
// What it does:
//   - removes pinned test data, instance/workflow IDs and trigger state;
//   - replaces credential IDs and webhook IDs with placeholders;
//   - replaces Google Sheets / Drive document IDs and their cached URLs;
//   - masks every email address found anywhere in the workflow;
//   - scans the result for anything that still looks sensitive and
//     exits with code 1 (without writing the file) if it finds something.

import { readFileSync, writeFileSync } from 'node:fs';

const [, , inputPath, outputPath] = process.argv;
if (!inputPath || !outputPath) {
  console.error('Usage: node sanitize-workflow.mjs <input.raw.json> <output.json>');
  process.exit(2);
}
if (inputPath === outputPath) {
  console.error('Input and output must be different files.');
  process.exit(2);
}

const wf = JSON.parse(readFileSync(inputPath, 'utf8'));
const changes = [];

// --- 1. Top-level fields that identify the instance or carry test data -----
for (const key of ['id', 'versionId', 'activeVersionId', 'shared', 'triggerCount', 'createdAt', 'updatedAt']) {
  if (key in wf) {
    delete wf[key];
    changes.push(`removed top-level "${key}"`);
  }
}
if (wf.pinData && Object.keys(wf.pinData).length) changes.push('removed pinned data');
wf.pinData = {};
if (wf.staticData) changes.push('removed staticData (trigger state)');
wf.staticData = null;
if (wf.meta?.instanceId) {
  delete wf.meta.instanceId;
  changes.push('removed meta.instanceId');
}

// --- 2. Node-level identifiers ----------------------------------------------
const GOOGLE_RESOURCE_KEYS = new Set(['documentId', 'sheetName', 'fileId', 'folderId', 'driveId', 'calendar']);

for (const node of wf.nodes ?? []) {
  if (node.credentials) {
    for (const cred of Object.values(node.credentials)) {
      if (cred && typeof cred === 'object' && cred.id) {
        cred.id = 'YOUR_CREDENTIAL_ID';
        changes.push(`[${node.name}] credential id replaced`);
      }
    }
  }
  if (node.webhookId) {
    node.webhookId = 'YOUR_WEBHOOK_ID';
    changes.push(`[${node.name}] webhookId replaced`);
  }
  for (const [key, value] of Object.entries(node.parameters ?? {})) {
    // n8n "resource locator" objects: { __rl: true, value, mode, cachedResultName, cachedResultUrl }
    if (GOOGLE_RESOURCE_KEYS.has(key) && value && typeof value === 'object' && value.__rl) {
      node.parameters[key] = {
        __rl: true,
        value: key === 'sheetName' ? 'YOUR_SHEET_NAME' : 'YOUR_SHEET_ID',
        mode: key === 'sheetName' ? 'name' : 'id',
      };
      changes.push(`[${node.name}] ${key} replaced with placeholder`);
    }
  }
}

// --- 3. Mask emails and Google URLs anywhere in the tree ---------------------
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const GOOGLE_DOC_URL = /https:\/\/docs\.google\.com\/[^\s"']+/g;

function walk(value) {
  if (typeof value === 'string') {
    let s = value;
    if (EMAIL.test(s)) s = s.replace(EMAIL, 'user@example.com');
    EMAIL.lastIndex = 0;
    if (GOOGLE_DOC_URL.test(s)) s = s.replace(GOOGLE_DOC_URL, 'https://docs.google.com/YOUR_DOCUMENT');
    GOOGLE_DOC_URL.lastIndex = 0;
    if (s !== value) changes.push(`masked: ${value.slice(0, 40)}…`);
    return s;
  }
  if (Array.isArray(value)) return value.map(walk);
  if (value && typeof value === 'object') {
    for (const k of Object.keys(value)) value[k] = walk(value[k]);
  }
  return value;
}
walk(wf);

// --- 4. Final safety scan -----------------------------------------------------
const output = JSON.stringify(wf, null, 2) + '\n';
const SUSPICIOUS = [
  { name: 'email address', re: /[A-Za-z0-9._%+-]+@(?!example\.com)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { name: 'Google document URL or ID', re: /docs\.google\.com\/(?!YOUR_DOCUMENT)|1[A-Za-z0-9_-]{40,}/ },
  { name: 'Slack token', re: /xox[abposr]-[A-Za-z0-9-]+/ },
  { name: 'OpenAI key', re: /sk-[A-Za-z0-9_-]{20,}/ },
  { name: 'Anthropic key', re: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'Google API key', re: /AIza[0-9A-Za-z_-]{30,}/ },
  { name: 'GitHub token', re: /gh[pousr]_[A-Za-z0-9]{30,}/ },
  { name: 'Bearer token', re: /Bearer\s+[A-Za-z0-9._-]{20,}/ },
  { name: 'pinned data', re: /"pinData":\s*\{\s*"/ },
];
const findings = SUSPICIOUS.filter(({ re }) => re.test(output)).map(({ name }) => name);

if (findings.length) {
  console.error('Not written: the result still contains something that looks sensitive:');
  for (const f of findings) console.error(`  - ${f}`);
  console.error('Check the raw export and extend the script before committing.');
  process.exit(1);
}

writeFileSync(outputPath, output);
console.log(`Written ${outputPath}`);
console.log(changes.length ? changes.map((c) => `  - ${c}`).join('\n') : '  (nothing to change)');
console.log('\nReview the diff before committing: git diff --stat && git diff ' + outputPath);
