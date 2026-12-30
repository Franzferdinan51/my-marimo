import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import zlib from 'node:zlib';
import { extractArchive } from './archive-extract.js';

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'marimo-archive-test-'));

after(async () => {
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

function tarHeader(name: string, type: string, size: number, linkname = ''): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, 'utf8');
  header.write('0000644\0', 100, 8, 'latin1');
  header.write('0000000\0', 108, 8, 'latin1');
  header.write('0000000\0', 116, 8, 'latin1');
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'latin1');
  header.write('00000000000\0', 136, 12, 'latin1');
  header.write('        ', 148, 8, 'latin1');
  header.write(type, 156, 1, 'latin1');
  if (linkname) header.write(linkname, 157, 100, 'utf8');
  header.write('ustar\0', 257, 6, 'latin1');
  header.write('00', 263, 2, 'latin1');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'latin1');
  return header;
}

function paxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`;
  let length = body.length + 1;
  while (String(length).length + body.length !== length) {
    length = String(length).length + body.length;
  }
  return Buffer.from(`${length}${body}`, 'utf8');
}

describe('archive extraction preflight', () => {
  it('extracts a normal tar.gz archive with a regular file', async () => {
    const content = Buffer.from('hello archive\n', 'utf8');
    const tar = Buffer.concat([
      tarHeader('hello.txt', '0', content.length),
      content,
      Buffer.alloc((512 - (content.length % 512)) % 512, 0),
      Buffer.alloc(1024, 0)
    ]);
    const archivePath = path.join(tmpRoot, 'good.tar.gz');
    await fs.writeFile(archivePath, zlib.gzipSync(tar));
    const dest = path.join(tmpRoot, 'good-out');
    await extractArchive(archivePath, dest);
    assert.equal(await fs.readFile(path.join(dest, 'hello.txt'), 'utf8'), 'hello archive\n');
  });

  it('rejects a tar.gz that contains a symlink before extracting anything', async () => {
    const tar = Buffer.concat([
      tarHeader('evil-link', '2', 0, '/etc/passwd'),
      Buffer.alloc(1024, 0)
    ]);
    const archivePath = path.join(tmpRoot, 'symlink.tar.gz');
    await fs.writeFile(archivePath, zlib.gzipSync(tar));
    const dest = path.join(tmpRoot, 'symlink-out');
    await assert.rejects(() => extractArchive(archivePath, dest), /link \(symlink\/hardlink\)|Links are not allowed/i);
    await assert.rejects(() => fs.lstat(path.join(dest, 'evil-link')));
  });

  it('rejects a tar.gz with path traversal in an entry name', async () => {
    const content = Buffer.from('x', 'utf8');
    const tar = Buffer.concat([
      tarHeader('../outside.txt', '0', content.length),
      content,
      Buffer.alloc((512 - (content.length % 512)) % 512 | 512, 0),
      Buffer.alloc(1024, 0)
    ]);
    const archivePath = path.join(tmpRoot, 'traversal.tar.gz');
    await fs.writeFile(archivePath, zlib.gzipSync(tar));
    await assert.rejects(
      () => extractArchive(archivePath, path.join(tmpRoot, 'travel-out')),
      /path traversal|not allowed/i
    );
  });

  it('rejects a zip whose central directory hides entries beyond the EOCD count', async () => {
    const name = Buffer.from('evil-link', 'utf8');
    const central = Buffer.alloc(46 + name.length, 0);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt32LE(1, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o120777 << 16) >>> 0, 38);
    name.copy(central, 46);
    const eocd = Buffer.alloc(22, 0);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 8); // lies: says zero entries
    eocd.writeUInt16LE(0, 10);
    eocd.writeUInt32LE(central.length, 12);
    eocd.writeUInt32LE(0, 16);
    const archivePath = path.join(tmpRoot, 'hidden-entry.zip');
    await fs.writeFile(archivePath, Buffer.concat([central, eocd]));
    const dest = path.join(tmpRoot, 'hidden-zip-out');
    await assert.rejects(
      () => extractArchive(archivePath, dest),
      /malformed or mismatched zip central directory/i
    );
    await assert.rejects(() => fs.lstat(path.join(dest, 'evil-link')));
  });

  it('rejects a tar.gz whose PAX size record hides a later symlink header', async () => {
    const paxData = paxRecord('size', '4096');
    const paxHeader = tarHeader('PaxHeaders/evil', 'x', paxData.length);
    const tar = Buffer.concat([
      paxHeader,
      paxData,
      Buffer.alloc((512 - (paxData.length % 512)) % 512, 0),
      // padding the PAX size claims is data; old preflight stopped at zero block
      Buffer.alloc(4096, 0),
      tarHeader('hidden-link', '2', 0, '/etc/passwd'),
      Buffer.alloc(1024, 0)
    ]);
    const archivePath = path.join(tmpRoot, 'pax-size.tar.gz');
    await fs.writeFile(archivePath, zlib.gzipSync(tar));
    const dest = path.join(tmpRoot, 'pax-size-out');
    await assert.rejects(() => extractArchive(archivePath, dest), /PAX size record/i);
    await assert.rejects(() => fs.lstat(path.join(dest, 'hidden-link')));
  });

  it('rejects a zip whose central directory marks an entry as a Unix symlink', async () => {
    const name = Buffer.from('evil-link', 'utf8');
    const central = Buffer.alloc(46 + name.length, 0);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made by Unix
    central.writeUInt16LE(0, 8); // flags
    central.writeUInt32LE(1, 24); // uncompressed size
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o120777 << 16) >>> 0, 38); // symlink mode
    name.copy(central, 46);
    const eocd = Buffer.alloc(22, 0);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(central.length, 12);
    eocd.writeUInt32LE(0, 16);
    const archivePath = path.join(tmpRoot, 'symlink.zip');
    await fs.writeFile(archivePath, Buffer.concat([central, eocd]));
    const dest = path.join(tmpRoot, 'symlink-zip-out');
    await assert.rejects(() => extractArchive(archivePath, dest), /symlink entry.*Links are not allowed/i);
    await assert.rejects(() => fs.lstat(path.join(dest, 'evil-link')));
  });
});
