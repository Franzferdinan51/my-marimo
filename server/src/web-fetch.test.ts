import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fetchUrlText, isPrivateAddress } from './web-fetch.js';

describe('web_fetch SSRF address classification', () => {
  const blocked = [
    '127.0.0.1',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.10',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '192.0.0.8',
    '192.0.2.1',
    '198.18.0.1',
    '203.0.113.5',
    '::',
    '::1',
    'fd00::1',
    'fcff::1',
    'fe80::1',
    'fec0::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '::ffff:a00:1',
    '64:ff9b::7f00:1',
    '64:ff9b::127.0.0.1',
    '64:ff9b:1::1',
    '2002:7f00:1::',
    '2001:0:4136:e378:8000:63bf:3fff:fdd2',
    '2001:db8::1',
    '[::1]',
    'not-an-ip'
  ];
  for (const address of blocked) {
    it(`blocks ${address}`, () => {
      assert.equal(isPrivateAddress(address), true);
    });
  }

  const allowed = [
    '8.8.8.8',
    '1.1.1.1',
    '93.184.216.34',
    '172.32.0.1',
    '100.128.0.1',
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
    '::ffff:8.8.8.8',
    '::ffff:808:808',
    '64:ff9b::808:808'
  ];
  for (const address of allowed) {
    it(`allows public ${address}`, () => {
      assert.equal(isPrivateAddress(address), false);
    });
  }
});

describe('web_fetch guard rails', () => {
  it('refuses loopback, private, credential-bearing and non-http URLs before any request', async () => {
    const urls = [
      'http://127.0.0.1:3456/api/settings',
      'http://localhost/admin',
      'http://[::1]/',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/',
      'http://192.168.1.1/',
      'http://user:pass@example.com/',
      'file:///etc/passwd',
      'ftp://example.com/'
    ];
    for (const url of urls) {
      await assert.rejects(() => fetchUrlText(url), /not allowed|Only http|Local|private/i, url);
    }
  });
});
