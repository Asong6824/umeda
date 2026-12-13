/** Integration: real workerd, R2 binding and the production HTTP client; no personal content. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { VaultClient, VAULT_LEGACY_FILE_MAX_BYTES } from '@cindy/device-link';
import { startCloudflareRelay } from './cloudflare-runtime';

const relay = await startCloudflareRelay(undefined, undefined, true);
try {
  const client = new VaultClient(relay.localUrl, undefined, bytes => createHash('sha256').update(bytes).digest('hex'));
  await client.register({ id: 'smoke', name: 'Smoke' });
  const changed = fetch(`${relay.localUrl}/api/vaults/smoke/watch?after=0`).then(response => response.json());
  const bytes = new TextEncoder().encode('# Vault\n来自离线设备的记录');
  const first = await client.write('smoke', '笔记/测试.md', bytes, 0);
  assert.deepEqual(await client.read('smoke', first), bytes);
  assert.deepEqual(await changed, { revision: first.revision, changed: true });
  assert.equal((await client.write('smoke', first.path, bytes, 0)).revision, first.revision);
  const index = await (await fetch(`${relay.localUrl}/api/vaults/smoke/index`)).json() as any;
  assert.equal(index.files[0].revision, first.revision); assert.equal(index.files[0].excerpt, new TextDecoder().decode(bytes));
  for (let n = 0; n < 44; n++) await client.write('smoke', `batch-${n}.md`, new TextEncoder().encode('# small'), 0);
  const batched = await (await fetch(`${relay.localUrl}/api/vaults/smoke/index?maxBytes=524288`)).json() as any;
  assert.equal(batched.files.length, 45); assert.equal(batched.more, false);
  const binary = Uint8Array.from({ length: 530_001 }, (_, index) => index % 251);
  const attachment = await client.write('smoke', 'test.pdf', binary, 0), chunks: Buffer[] = [];
  for (let offset = 0; offset < binary.length; offset += 256 * 1024) {
    const response = await fetch(`${relay.localUrl}/api/vaults/smoke/file?path=test.pdf&revision=${attachment.revision}&encoding=base64&offset=${offset}`);
    assert.equal(response.status, 200); const part = await response.json() as any; chunks.push(Buffer.from(part.data, 'base64'));
  }
  assert.deepEqual(new Uint8Array(Buffer.concat(chunks)), binary);
  const update = await client.write('smoke', first.path, new TextEncoder().encode('updated'), first.revision);
  await assert.rejects(client.write('smoke', first.path, bytes, first.revision), { status: 409 });
  const removed = await client.remove('smoke', first.path, update.revision);
  assert.equal((await client.changes('smoke', update.revision)).files.find(file => file.path === first.path)?.deleted, true);
  assert.equal((await client.remove('smoke', first.path, update.revision)).revision, removed.revision);
  const mutate = async (action: string, value: unknown) => {
    const response = await fetch(`${relay.localUrl}/api/vaults/smoke/${action}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
    assert.equal(response.status, 200, await response.clone().text());
    return await response.json() as { files: Array<typeof first> };
  };
  const history = await (await fetch(`${relay.localUrl}/api/vaults/smoke/history?path=${encodeURIComponent(first.path)}`)).json() as any;
  assert.equal(history.files.some((file: typeof first) => file.revision === first.revision), true);
  const restored = (await mutate('restore', { path: first.path, revision: first.revision, baseRevision: removed.revision })).files[0];
  assert.deepEqual(await client.read('smoke', restored), bytes);
  const moved = (await mutate('move', { path: first.path, to: '笔记/新名字.md', baseRevision: restored.revision })).files[1];
  assert.equal(moved.documentId, first.documentId);
  assert.deepEqual(await client.read('smoke', moved), bytes);
  const old = await fetch(`${relay.localUrl}/api/vaults/smoke/history?path=${encodeURIComponent(moved.path)}&revision=${first.revision}`);
  assert.equal(await old.text(), new TextDecoder().decode(bytes));
  // Real R2 listing: retained history and deleted documents must not be reported as live content.
  const usage = await client.usage('smoke');
  let live = 0;
  for (let after = 0; ;) {
    const page = await client.changes('smoke', after);
    live += page.files.filter(file => !file.deleted).length;
    after = page.cursor;
    if (!page.more) break;
  }
  assert.equal(usage.liveFiles, live);
  assert.ok(usage.tombstones >= 1);
  assert.ok(usage.blobObjects >= usage.liveObjects && usage.blobBytes >= usage.liveObjectBytes);
  assert.equal(usage.complete, true);
  // Real R2 listing through the release route: everything here was uploaded moments ago, so
  // the grace window must hold every unreferenced object and a preview must free nothing.
  const purge = await fetch(`${relay.localUrl}/api/vaults/smoke/purge`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dryRun: true, deletedDocuments: true, historyVersions: true, keepDays: 0 }) });
  assert.equal(purge.status, 200, await purge.clone().text());
  const preview = await purge.json() as any;
  assert.equal(preview.dryRun, true); assert.equal(preview.objects, 0); assert.equal(preview.bytes, 0);
  assert.ok(preview.kept >= usage.blobObjects - usage.liveObjects);
  // R2 reports an upload time for every object; without one nothing could ever be released.
  assert.equal(preview.undated, 0);
  assert.equal(preview.complete, true);
  assert.equal((await fetch(`${relay.localUrl}/api/vaults/smoke/purge`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dryRun: true }) })).status, 400);
  // Real R2 parts above the single-request ceiling: upload, read back, and hide from a
  // caller that states the old ceiling.
  const large = Uint8Array.from({ length: VAULT_LEGACY_FILE_MAX_BYTES + 1 }, (_, index) => index % 251);
  const chunked = await client.write('smoke', 'big.pdf', large, 0);
  assert.equal(chunked.size, large.length);
  assert.deepEqual(await client.read('smoke', chunked), large);
  assert.equal((await client.changes('smoke', chunked.revision - 1, VAULT_LEGACY_FILE_MAX_BYTES)).files.some(file => file.path === 'big.pdf'), false);
  assert.equal((await client.changes('smoke', chunked.revision - 1)).files.some(file => file.path === 'big.pdf'), true);
  const spanned = await (await fetch(`${relay.localUrl}/api/vaults/smoke/file?path=big.pdf&revision=${chunked.revision}&encoding=base64&offset=${8 * 1024 * 1024 - 2}`)).json() as { data: string };
  assert.deepEqual(new Uint8Array(Buffer.from(spanned.data, 'base64')), large.subarray(8 * 1024 * 1024 - 2, 8 * 1024 * 1024 - 2 + 256 * 1024));
  console.log('Vault workerd/R2 integration passed: legacy files, batch/notify/ranges, stable identity, transactional move, historical bytes and CAS restore.');
} finally { await relay.close(); }
