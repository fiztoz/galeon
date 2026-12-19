/**
 * Plain names for the operating system's own pieces, for copy that must not
 * say "your Mac" on Windows or Linux.
 */

/** Where the OS keeps saved passwords: the store Galeon's keyring writes to. */
export function credentialStoreName(nav: { platform?: string; userAgent?: string } | undefined | null): string {
  const haystack = `${nav?.platform ?? ''} ${nav?.userAgent ?? ''}`;
  if (/Mac|iPhone|iPad|iPod/.test(haystack)) return 'the macOS Keychain';
  if (/Win/.test(haystack)) return 'Windows Credential Manager';
  if (/Linux|X11|CrOS/.test(haystack)) return "your system's keyring";
  return "your system's secure credential store";
}
