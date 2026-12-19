import { test, expect } from 'bun:test';
import { credentialStoreName } from '../../src/platformNames';

test('credentialStoreName names each platform store', () => {
  expect(credentialStoreName({ platform: 'MacIntel' })).toBe('the macOS Keychain');
  expect(credentialStoreName({ platform: 'Win32' })).toBe('Windows Credential Manager');
  expect(credentialStoreName({ platform: 'Linux x86_64', userAgent: 'X11; Linux' })).toBe("your system's keyring");
});

test('credentialStoreName stays neutral when it cannot tell', () => {
  expect(credentialStoreName(undefined)).toBe("your system's secure credential store");
  expect(credentialStoreName({ platform: '' })).toBe("your system's secure credential store");
});
