#!/usr/bin/env node
/**
 * extras/browser/playwright-b4-collector.mjs
 *
 * Optional standalone Playwright trace collector that outputs the exact JSON schema
 * consumed by `node bin/agent-rig.mjs ui-check --candidate <trace.json>`.
 *
 * Zero dependencies are added to agent-rig core; install Playwright in your target
 * frontend repository (or globally) and invoke this script from there:
 *   node /path/to/agent-rig/extras/browser/playwright-b4-collector.mjs \
 *     --url http://127.0.0.1:3000 \
 *     --screenshot ./tmp/b4-shot.png \
 *     --out ./tmp/b4-trace.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const STATIC_ASSET_EXT_RE = /\.(?:js|mjs|cjs|css|png|jpe?g|gif|webp|avif|svg|woff2?|ttf|otf|ico|map|wasm)(?:\?|#|$)/i;

function parseArgs(argv) {
  const opts = { url: '', screenshot: './b4-screenshot.png', out: './b4-trace.json' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') opts.url = argv[++i] || '';
    else if (a === '--screenshot') opts.screenshot = argv[++i] || opts.screenshot;
    else if (a === '--out') opts.out = argv[++i] || opts.out;
  }
  return opts;
}

function validateHttpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}" (only http: and https: are allowed)`);
  }
  return parsed.href;
}

function unwrapPlaywright(mod) {
  if (mod && mod.chromium) return mod;
  if (mod && mod.default && mod.default.chromium) return mod.default;
  return null;
}

async function tryImportFromDir(baseDir) {
  if (!baseDir || !fs.existsSync(baseDir)) return null;
  try {
    const req = createRequire(path.join(baseDir, '__agent_rig_resolve__.cjs'));
    const resolved = req.resolve('playwright');
    return unwrapPlaywright(await import(pathToFileURL(resolved).href));
  } catch {
    // Fallback to ESM entrypoint directly if package omits main/CJS export
    const esmEntry = path.join(baseDir, 'playwright', 'index.mjs');
    if (fs.existsSync(esmEntry)) {
      return unwrapPlaywright(await import(pathToFileURL(esmEntry).href));
    }
    return null;
  }
}

async function loadPlaywright() {
  // 1. Target repo cwd (node_modules/playwright upward from cwd)
  const fromCwd = await tryImportFromDir(process.cwd());
  if (fromCwd) return fromCwd;

  // 2. Standard ESM resolution next to this script
  try {
    return await import('playwright');
  } catch {
    // continue to NODE_PATH and global npm root
  }

  // 3. Explicit NODE_PATH entries
  const nodePath = String(process.env.NODE_PATH || '').trim();
  if (nodePath) {
    for (const dir of nodePath.split(path.delimiter).map((s) => s.trim()).filter(Boolean)) {
      const mod = await tryImportFromDir(dir);
      if (mod) return mod;
    }
  }

  // 4. Global `npm root -g`
  try {
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const r = spawnSync(npmBin, ['root', '-g'], {
      encoding: 'utf8',
      timeout: 5000,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (r.status === 0) {
      const globalRoot = String(r.stdout || '').trim();
      const mod = await tryImportFromDir(globalRoot);
      if (mod) return mod;
    }
  } catch {
    // fall through to null
  }

  return null;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.url) {
    console.error('usage: playwright-b4-collector.mjs --url <http://...> [--screenshot <png>] [--out <json>]');
    process.exit(2);
  }
  const targetUrl = validateHttpUrl(opts.url);

  const playwright = await loadPlaywright();
  if (!playwright) {
    console.error('[b4-collector] Playwright is not installed. Run `npm i -D playwright` in your target frontend repo (or install globally).');
    process.exit(2);
  }

  const consoleErrors = [];
  const pageErrors = [];
  const networkFailures = [];
  const pendingResponseTasks = [];
  let graphqlErrors = 0;

  const browser = await playwright.chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(String(err?.message || err));
    });
    page.on('requestfailed', (req) => {
      const url = req.url();
      networkFailures.push({
        method: req.method(),
        url,
        status: 0,
        failureText: req.failure()?.errorText || 'requestfailed',
        isStaticAsset: STATIC_ASSET_EXT_RE.test(url),
      });
    });
    page.on('response', (res) => {
      const status = res.status();
      const url = res.url();
      const req = res.request();
      if (status >= 400) {
        networkFailures.push({
          method: req.method(),
          url,
          status,
          isStaticAsset: STATIC_ASSET_EXT_RE.test(url),
        });
      } else if (status === 200 && /graphql/i.test(url)) {
        const task = res
          .json()
          .then((body) => {
            if (Array.isArray(body?.errors) && body.errors.length > 0) {
              graphqlErrors += body.errors.length;
            }
          })
          .catch(() => {
            // ignore non-JSON responses
          });
        pendingResponseTasks.push(task);
      }
    });

    await page.goto(targetUrl, { waitUntil: 'networkidle' });
    await Promise.allSettled(pendingResponseTasks);
    fs.mkdirSync(path.dirname(path.resolve(opts.screenshot)), { recursive: true });
    await page.screenshot({ path: opts.screenshot, fullPage: true });

    const domChecks = await page.evaluate(() => {
      const horizontalOverflow = document.documentElement.scrollWidth > document.documentElement.clientWidth;
      const brokenImages = [...document.querySelectorAll('img')].filter((img) => !img.complete || img.naturalWidth === 0).length;
      return { horizontalOverflow, brokenImages };
    });

    const trace = {
      status: 'CAPTURED',
      url: targetUrl,
      screenshot: path.resolve(opts.screenshot),
      consoleErrors,
      pageErrors,
      networkFailures,
      negative4xxTests: [],
      domChecks: { ...domChecks, graphqlErrors },
      capturedAt: new Date().toISOString(),
    };

    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, JSON.stringify(trace, null, 2), 'utf8');
    console.log(`[b4-collector] wrote ${opts.out}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(`[b4-collector] ERROR: ${err.message}`);
  process.exit(1);
});
