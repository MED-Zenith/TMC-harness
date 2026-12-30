import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import { createFileSnapshot } from '../tx/snapshot.js';
import { runTransaction } from '../tx/transaction.js';

const tempDir = path.resolve('temp_tx_tests_comprehensive');

describe('TMC Transaction / Rollback System - Comprehensive Tests', () => {
  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('Var olan dosya için snapshot alınır', async () => {
    const file = path.join(tempDir, 'existing_snap.txt');
    await fs.writeFile(file, 'original snapshot content', 'utf-8');

    const snap = await createFileSnapshot(file);
    expect(snap.existed).toBe(true);
    expect(snap.content).toBe('original snapshot content');
  });

  it('Olmayan dosya için snapshot alınır', async () => {
    const file = path.join(tempDir, 'missing_snap.txt');
    const snap = await createFileSnapshot(file);
    expect(snap.existed).toBe(false);
    expect(snap.content).toBeNull();
  });

  it('Erişilemeyen dosya "yok" sayılmaz (rollback veri kaybını önler)', async () => {
    // Regression: every read error was mapped to `existed: false`, so a
    // transient read failure (EBUSY/EPERM lock, EMFILE, EACCES) made
    // rollback unlink the pre-existing file.
    // Reading a directory fails with a non-ENOENT code, so the snapshot must
    // abort rather than claim the target does not exist.
    const dir = path.join(tempDir, 'unreadable_target');
    await fs.mkdir(dir, { recursive: true });
    await expect(createFileSnapshot(dir)).rejects.toThrow();
  });

  it('Snapshot hatası transaction içinde yazma yapılmadan önce yükseltilir', async () => {
    // A snapshot failure must abort before any file is written.
    const dir = path.join(tempDir, 'unreadable_tx_target');
    await fs.mkdir(dir, { recursive: true });
    const realFile = path.join(tempDir, 'tx_precious.txt');
    await fs.writeFile(realFile, 'precious', 'utf-8');

    // The second target cannot be snapshotted (it is a directory), so
    // snapshotting aborts before the first write is ever performed.
    await expect(
      runTransaction([
        { path: realFile, content: 'OVERWRITTEN' },
        { path: dir, content: 'anything' },
      ]),
    ).rejects.toThrow();

    expect(await fs.readFile(realFile, 'utf-8')).toBe('precious');
  });

  it('Transaction yeni dosya yazar', async () => {
    const file = path.join(tempDir, 'new_file.txt');
    
    // Ensure file doesn't exist
    try {
      await fs.unlink(file);
    } catch {}

    const result = await runTransaction([
      { path: file, content: 'new file content' },
    ]);

    expect(result.ok).toBe(true);
    expect(await fs.readFile(file, 'utf-8')).toBe('new file content');
  });

  it('Transaction var olan dosyayı günceller', async () => {
    const file = path.join(tempDir, 'existing_update.txt');
    await fs.writeFile(file, 'old content', 'utf-8');

    const result = await runTransaction([
      { path: file, content: 'updated content' },
    ]);

    expect(result.ok).toBe(true);
    expect(await fs.readFile(file, 'utf-8')).toBe('updated content');
  });

  it('Dry run dosya yazmaz ama changedFiles listeler', async () => {
    const file = path.join(tempDir, 'dry_run_test.txt');
    
    // Ensure file doesn't exist
    try {
      await fs.unlink(file);
    } catch {}

    const result = await runTransaction(
      [{ path: file, content: 'dry content' }],
      { dryRun: true }
    );

    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(true);
    expect(result.changedFiles).toContain(path.resolve(file).replace(/\\/g, '/'));
    
    // Assert file was NOT created
    await expect(fs.access(file)).rejects.toThrow();
  });

  it('Rollback var olan dosyanın eski içeriğini geri getirir', async () => {
    const file = path.join(tempDir, 'existing_rollback.txt');
    await fs.writeFile(file, 'stable original content', 'utf-8');

    const result = await runTransaction([
      { path: file, content: 'corrupted content' },
      { path: path.join(tempDir, 'fail_trigger.txt'), content: 'SIMULATE_WRITE_ERROR' },
    ]);

    expect(result.ok).toBe(false);
    expect(await fs.readFile(file, 'utf-8')).toBe('stable original content');
  });

  it('Rollback transaction sırasında oluşan yeni dosyayı siler', async () => {
    const fileNew = path.join(tempDir, 'temp_new_rollback.txt');
    
    // Ensure file doesn't exist
    try {
      await fs.unlink(fileNew);
    } catch {}

    const result = await runTransaction([
      { path: fileNew, content: 'should be deleted content' },
      { path: path.join(tempDir, 'fail_trigger2.txt'), content: 'SIMULATE_WRITE_ERROR' },
    ]);

    expect(result.ok).toBe(false);
    // Newly created file should be unlinked/deleted
    await expect(fs.access(fileNew)).rejects.toThrow();
  });

  it('Aynı dosyaya duplicate write diagnostic üretir', async () => {
    const file = path.join(tempDir, 'duplicate_target.txt');
    
    const result = await runTransaction([
      { path: file, content: 'write one' },
      { path: file, content: 'write two' },
    ]);

    expect(result.ok).toBe(false);
    expect(result.diagnostics.some(d => d.code === 'DUPLICATE_WRITE_PATH')).toBe(true);
  });

  it('Yazma sırasında hata simülasyonu yapılırsa rollback çalışır', async () => {
    const file1 = path.join(tempDir, 'existing_before_fail.txt');
    await fs.writeFile(file1, 'initial state', 'utf-8');

    const file2 = path.join(tempDir, 'new_file_before_fail.txt');
    try {
      await fs.unlink(file2);
    } catch {}

    const result = await runTransaction([
      { path: file1, content: 'altered state' },
      { path: file2, content: 'SIMULATE_WRITE_ERROR' },
    ]);

    expect(result.ok).toBe(false);
    expect(result.diagnostics.some(d => d.code === 'TRANSACTION_WRITE_FAILED')).toBe(true);

    // Verify rollback actually restored file1 and deleted file2
    expect(await fs.readFile(file1, 'utf-8')).toBe('initial state');
    await expect(fs.access(file2)).rejects.toThrow();
  });
});
