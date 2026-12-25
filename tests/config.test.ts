import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RETIRED_BOOTSTRAP_PASSWORD, loadConfig } from '../src/config.ts';

function withDataDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'pp-config-'));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('BASE_URL is required in production', () => {
  withDataDir((dir) => {
    assert.throws(
      () => loadConfig({ DATA_DIR: dir, NODE_ENV: 'production' }),
      /BASE_URL is required/,
    );
    const config = loadConfig({
      DATA_DIR: dir,
      NODE_ENV: 'production',
      BASE_URL: 'https://example.com/',
    });
    assert.equal(config.baseUrl, 'https://example.com');
  });
});

test('BASE_URL rejects paths, credentials, queries, and non-http schemes', () => {
  withDataDir((dir) => {
    for (const bad of [
      'ftp://example.com',
      'https://example.com/path',
      'https://user:pass@example.com',
      'https://example.com/?x=1',
      'not a url',
    ]) {
      assert.throws(() => loadConfig({ DATA_DIR: dir, BASE_URL: bad }), /Invalid BASE_URL/, bad);
    }
    assert.equal(loadConfig({ DATA_DIR: dir }).baseUrl, undefined);
  });
});

test('BASE_URL is normalised to the origin', () => {
  withDataDir((dir) => {
    const config = loadConfig({ DATA_DIR: dir, BASE_URL: 'HTTPS://Example.COM/' });
    assert.equal(config.baseUrl, 'https://example.com');
  });
});

test('the retired bootstrap password cannot be configured as ADMIN_PASSWORD', () => {
  withDataDir((dir) => {
    assert.throws(
      () =>
        loadConfig({ DATA_DIR: dir, ADMIN_PASSWORD: RETIRED_BOOTSTRAP_PASSWORD }),
      /retired default/,
    );
  });
});
