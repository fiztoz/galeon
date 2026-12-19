import { test, expect } from 'bun:test';
import { autoProfileName, randomProfileName, selectedProfileChanged, uniqueProfileName } from '../../src/components/connection/connect';

test('randomProfileName produces readable two-word names', () => {
  const name = randomProfileName();
  expect(name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
  for (let i = 0; i < 20; i++) expect(randomProfileName()).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
});

test('uniqueProfileName keeps a fresh base untouched', () => {
  expect(uniqueProfileName('Cobalt Otter', ['Quick Connect', ' work server '] )).toBe('Cobalt Otter');
});

test('uniqueProfileName trims whitespace on the way in', () => {
  expect(uniqueProfileName('  Cobalt Otter  ', [])).toBe('Cobalt Otter');
});

test('uniqueProfileName ignores case when checking existing names', () => {
  expect(uniqueProfileName('Cobalt Otter', ['cobalt otter'])).toBe('Cobalt Otter 2');
});

test('uniqueProfileName increments past every taken suffix', () => {
  expect(uniqueProfileName('Cobalt Otter', ['Cobalt Otter', 'cobalt otter 2'])).toBe('Cobalt Otter 3');
  expect(uniqueProfileName('Cobalt Otter', ['Cobalt Otter'])).toBe('Cobalt Otter 2');
});

test('uniqueProfileName falls back to a random name when the base is empty', () => {
  const name = uniqueProfileName('', ['Cobalt Otter']);
  expect(name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
});

test('autoProfileName names file protocols user@host', () => {
  expect(autoProfileName({ protocol: 'sftp', host: ' files.example.com ', username: 'deploy' })).toBe('deploy@files.example.com');
  expect(autoProfileName({ protocol: 'ftps', host: 'ftp.example.com' })).toBe('ftp.example.com');
});

test('autoProfileName names S3 by bucket', () => {
  expect(autoProfileName({ protocol: 's3', bucket: 'media-assets', endpoint: 'https://s3.example.com' })).toBe('media-assets');
});

test('autoProfileName names Azure and GCS by container, else endpoint host', () => {
  expect(autoProfileName({ protocol: 'azure', bucket: 'backups', endpoint: 'https://acct.blob.core.windows.net' })).toBe('backups');
  expect(autoProfileName({ protocol: 'gcs', bucket: '', endpoint: 'https://storage.googleapis.com' })).toBe('storage.googleapis.com');
});

test('autoProfileName names WebDAV user@host or host', () => {
  expect(autoProfileName({ protocol: 'webdav', endpoint: 'https://dav.example.com/remote.php/dav', username: 'ana' })).toBe('ana@dav.example.com');
  expect(autoProfileName({ protocol: 'webdav', endpoint: 'https://dav.example.com' })).toBe('dav.example.com');
});

test('autoProfileName is empty with nothing to go on, so uniqueProfileName draws a random name', () => {
  expect(autoProfileName({ protocol: 'sftp', host: '  ' })).toBe('');
  expect(uniqueProfileName(autoProfileName({ protocol: 's3' }), [])).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
});

test('an auto name already taken gets a numbered suffix', () => {
  expect(uniqueProfileName(autoProfileName({ protocol: 's3', bucket: 'media' }), ['Media'])).toBe('media 2');
});

const savedProfile = (over: Partial<Parameters<typeof selectedProfileChanged>[0]> = {}) => ({
  id: 'p1', name: 'Demo', protocol: 's3' as const, bucket: 'bix', region: 'us-east-1',
  endpoint: 'https://s3.example.com', ...over,
});

test('selectedProfileChanged: an untouched profile is reported unchanged', () => {
  const stored = savedProfile();
  expect(selectedProfileChanged(stored, { ...stored })).toBe(false);
  // Defaults normalize: STANDARD storage class / false flags / absent secrets
  expect(selectedProfileChanged(savedProfile({ storageClass: 'STANDARD' }), { ...stored, storageClass: undefined })).toBe(false);
  expect(selectedProfileChanged(savedProfile({ dangerDisableSslVerification: false }), { ...stored })).toBe(false);
});

test('selectedProfileChanged flags meaningful edits', () => {
  const stored = savedProfile();
  expect(selectedProfileChanged(stored, { ...stored, bucket: 'other-bucket' })).toBe(true);
  expect(selectedProfileChanged(stored, { ...stored, region: 'eu-west-1' })).toBe(true);
  expect(selectedProfileChanged(savedProfile(), savedProfile({ port: 2222 }))).toBe(true);
  // Tunnel metadata counts too
  const tunnel = { host: 'bastion', port: 22, username: 'ops' };
  expect(selectedProfileChanged({ ...stored, sshTunnel: tunnel }, stored)).toBe(true);
  expect(selectedProfileChanged({ ...stored, sshTunnel: tunnel }, { ...stored, sshTunnel: tunnel })).toBe(false);
});

test('selectedProfileChanged ignores secret-only differences (they live in the keyring)', () => {
  const stored = savedProfile();
  expect(selectedProfileChanged(stored, { ...stored, accessKey: 'AKIAUPDATE', secretKey: 'new-secret' })).toBe(false);
});

test('selectedProfileChanged treats equal bandwidth values as unchanged', () => {
  // Both the stored profile and the form-built candidate carry bytes.
  const stored = savedProfile({ maxBandwidth: 1024 * 512 });
  expect(selectedProfileChanged(stored, { ...stored, maxBandwidth: 1024 * 512 })).toBe(false);
  expect(selectedProfileChanged(stored, { ...stored, maxBandwidth: 1024 * 700 })).toBe(true);
});

