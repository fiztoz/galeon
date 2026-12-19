import { test, expect } from 'bun:test';
import { validateConnectForm, type ConnectFormValues } from '../../src/components/connection/validateConnection';
import { formatConnectError } from '../../src/components/connection/connect';

const empty: ConnectFormValues = {
  protocol: 's3', bucket: '', host: '', username: '', endpoint: '',
  keyPath: '', credentialPath: '', accessKey: '', secretKey: '', password: '',
};

test('each protocol points at its first missing field', () => {
  expect(validateConnectForm(empty)?.field).toBe('s3-bucket');
  expect(validateConnectForm({ ...empty, bucket: 'b' })?.field).toBe('s3-access-key');
  expect(validateConnectForm({ ...empty, bucket: 'b', accessKey: 'a' })?.field).toBe('s3-secret-key');
  expect(validateConnectForm({ ...empty, protocol: 'sftp' })?.field).toBe('remote-host');
  expect(validateConnectForm({ ...empty, protocol: 'sftp', host: 'h' })?.field).toBe('remote-username');
  expect(validateConnectForm({ ...empty, protocol: 'sftp', host: 'h', username: 'u' })?.field).toBe('storage-password');
  expect(validateConnectForm({ ...empty, protocol: 'webdav' })?.field).toBe('webdav-endpoint');
  expect(validateConnectForm({ ...empty, protocol: 'azure', username: 'acct', bucket: 'c' })?.field).toBe('azure-key');
  expect(validateConnectForm({ ...empty, protocol: 'gcs', bucket: 'b' })?.field).toBe('gcs-credential-path');
});

test('complete forms pass, and FTP may be anonymous', () => {
  expect(validateConnectForm({ ...empty, bucket: 'b', accessKey: 'a', secretKey: 's' })).toBeNull();
  expect(validateConnectForm({ ...empty, protocol: 'sftp', host: 'h', username: 'u', keyPath: '~/.ssh/id' })).toBeNull();
  expect(validateConnectForm({ ...empty, protocol: 'ftp', host: 'h', username: 'anonymous' })).toBeNull();
  expect(validateConnectForm({ ...empty, protocol: 'gcs', bucket: 'b', password: '{"type":"service_account"}' })).toBeNull();
});

test('common connect failures get plain advice and keep the server text', () => {
  expect(formatConnectError('Error: InvalidAccessKeyId: The AWS Access Key Id you provided does not exist'))
    .toMatch(/^The server didn't accept these credentials\. .*\(InvalidAccessKeyId/);
  expect(formatConnectError('failed to lookup address information: nodename nor servname provided'))
    .toMatch(/^Couldn't find that server/);
  expect(formatConnectError('invalid peer certificate: UnknownIssuer')).toMatch(/certificate couldn't be verified/);
  expect(formatConnectError('Connection refused (os error 61)')).toMatch(/^The server refused the connection/);
  expect(formatConnectError('operation timed out')).toMatch(/didn't answer in time/);
});

test('unknown failures pass through, and empty ones get a default', () => {
  expect(formatConnectError('Something odd happened')).toBe('Something odd happened');
  expect(formatConnectError('')).toBe('Connection failed. Check host, credentials, and network.');
});
