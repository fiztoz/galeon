/**
 * Pure helpers the connect screen and its profile actions share.
 *
 * Protocol classes decide which fields a profile carries; the error and
 * endpoint formatters turn backend text into something a person can act on.
 * Nothing here touches React or Tauri.
 */
import type { ConnectionProfile, StorageProtocol } from '../../types';

/**
 * Common connect failures in plain words. Checked in order: a TLS failure can
 * mention a handshake, and an auth failure can mention the host.
 */
const CONNECT_ADVICE: Array<[RegExp, string]> = [
  [/certificate|x509|\btls\b|\bssl\b/i, "The server's security certificate couldn't be verified. Check the address; for a self-signed server you trust, use the TLS option under Advanced."],
  [/NoSuchBucket|bucket does not exist|ContainerNotFound/i, "That bucket or container doesn't exist at this address. Check its name and the endpoint."],
  [/InvalidAccessKeyId|SignatureDoesNotMatch|AccessDenied|AuthenticationFailed|authentication fail|permission denied \(publickey|login incorrect|\b401\b|\b403\b|\b530\b/i, "The server didn't accept these credentials. Check the username, password or keys."],
  [/failed to lookup|dns|name or service not known|nodename nor servname|no such host|could not resolve/i, "Couldn't find that server. Check the host name or endpoint for typos."],
  [/connection refused|ECONNREFUSED/i, 'The server refused the connection. Check the port, and that the service is running.'],
  [/timed? ?out|timeout/i, "The server didn't answer in time. Check the address and port, and your network or VPN."],
];

/** Friend-readable connect errors: plain advice for common failures, with the server's own words after it. */
export const formatConnectError = (err: unknown): string => {
  let msg = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
  msg = msg.replace(/^Error:\s*/i, '').trim();
  if (msg.length > 280) msg = msg.slice(0, 277) + '…';
  if (!msg) return 'Connection failed. Check host, credentials, and network.';
  const advice = CONNECT_ADVICE.find(([pattern]) => pattern.test(msg))?.[1];
  return advice ? `${advice} (${msg})` : msg;
};

/** Word pools for auto-saved profiles: short, friendly, ~250 combinations. */
const NAME_ADJECTIVES = [
  'Cobalt', 'Amber', 'Quiet', 'Rapid', 'Velvet', 'Copper', 'Lunar', 'Drift',
  'Zesty', 'Mellow', 'Nimble', 'Stellar', 'Sunny', 'Brisk', 'Northern', 'Ember',
];
const NAME_NOUNS = [
  'Otter', 'Heron', 'Ferret', 'Comet', 'Harbor', 'Meridian', 'Lantern', 'Juniper',
  'Falcon', 'Peregrine', 'Willow', 'Bay', 'Sable', 'Cove', 'Marlin', 'Zephyr',
];

/** A fresh random profile name (adjective + noun). */
export const randomProfileName = (): string =>
  `${NAME_ADJECTIVES[Math.floor(Math.random() * NAME_ADJECTIVES.length)]} ` +
  NAME_NOUNS[Math.floor(Math.random() * NAME_NOUNS.length)];

/**
 * `base` unless an existing profile took it, then "base 2", "base 3", … —
 * case-insensitive on the existing names, mirroring the save dialog's duplicate check.
 */
export const uniqueProfileName = (base: string, existingNames: string[]): string => {
  const taken = new Set(existingNames.map((name) => name.trim().toLowerCase()));
  const candidate = base.trim();
  // A fresh random draw still gets its own availability check; only a taken
  // stem moves to the numbered suffixes.
  const stem = candidate || randomProfileName();
  if (!taken.has(stem.toLowerCase())) return stem;
  let n = 2;
  while (taken.has(`${stem} ${n}`.toLowerCase())) n += 1;
  return `${stem} ${n}`;
};

/**
 * The name an auto-saved profile gets: what the connection points at, so a
 * sidebar entry says which server it is. `user@host` for SFTP/FTP/FTPS, the
 * bucket for S3, the container for Azure and GCS (falling back to the
 * endpoint host), and `user@host` or the host for WebDAV. Empty when the
 * profile has nothing to name it by; `uniqueProfileName` then draws a random one.
 */
export const autoProfileName = (
  profile: Pick<ConnectionProfile, 'protocol' | 'bucket' | 'host' | 'username' | 'endpoint'>,
): string => {
  const username = profile.username?.trim() ?? '';
  const withUser = (host: string) => (host && username ? `${username}@${host}` : host);
  const endpointHost = profile.endpoint?.trim() ? hostOfEndpoint(profile.endpoint.trim()) : '';
  switch (profile.protocol) {
    case 'sftp':
    case 'ftp':
    case 'ftps':
      return withUser(profile.host?.trim() ?? '');
    case 's3':
      return profile.bucket?.trim() ?? '';
    case 'azure':
    case 'gcs':
      return profile.bucket?.trim() || endpointHost;
    case 'webdav':
      return withUser(endpointHost);
    default:
      return '';
  }
};

/** Compare any two profile-ish values (strings/numbers/booleans/arrays/objects). */
const sameProfileValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => sameProfileValue(item, b[i]));
  }
  const aObj = a as Record<string, unknown>;
  const bObj = b as Record<string, unknown>;
  // Missing keys count as absent: the stored profile may drop `undefined`-valued
  // fields entirely while the form keeps them as present-but-empty.
  const aKeys = Object.keys(aObj).filter((k) => aObj[k] != null);
  const bKeys = Object.keys(bObj).filter((k) => bObj[k] != null);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k) => sameProfileValue(aObj[k], bObj[k]));
};

/**
 * The fields a Connect can change on the selected profile — everything except
 * the in-band secrets (accessKey/secretKey): a stored profile never carries
 * those (keyring only), so comparing them would always report a change.
 */
const COMPARED_PROFILE_FIELDS = [
  'protocol', 'endpoint', 'region', 'bucket',
  'dangerDisableSslVerification', 'useVirtualHostStyle', 'storageClass',
  'maxBandwidth', 'bandwidthRules', 'passiveMode', 'encrypt',
  'host', 'port', 'username', 'keyPath', 'credentialPath',
  'sshTunnel', 'sshTunnelProfileId',
] as const;

/**
 * Whether a successful Connect leaves the selected profile different from what
 * is saved — the trigger for the overwrite prompt.
 *
 * Form and stored values normalize defaults differently (absent vs `''`/`false`
 * vs `'STANDARD'`; bytes vs KiB for maxBandwidth), so blank both sides first.
 */
export const selectedProfileChanged = (
  selected: ConnectionProfile,
  candidate: ConnectionProfile,
): boolean => {
  const sameField = (field: (typeof COMPARED_PROFILE_FIELDS)[number]) => {
    const norm = (v: unknown): unknown => {
      if (v == null) return undefined;
      if (field === 'storageClass' && v === 'STANDARD') return undefined;
      return v === '' || v === false ? undefined : v;
    };
    return sameProfileValue(norm(selected[field]), norm(candidate[field]));
  };
  return COMPARED_PROFILE_FIELDS.some((field) => !sameField(field));
};

/** Hostname for session subtitles (invalid endpoints fall back to the raw string). */
export const hostOfEndpoint = (endpoint: string) => {
  try {
    return new URL(endpoint).hostname || endpoint;
  } catch {
    return endpoint.replace(/^https?:\/\//, '');
  }
};

/** Safe hostname display for sidebar subtitles (invalid endpoints must not crash render). */
export const profileEndpointLabel = (endpoint?: string, bucket?: string) => {
  let host = 'AWS S3';
  if (endpoint) {
    try {
      host = new URL(endpoint).hostname || endpoint;
    } catch {
      host = endpoint;
    }
  }
  return `${bucket || '—'} • ${host}`;
};

/** Host/port/password protocols (native Rust transports, no bucket concept). */
export const isFileProtocol = (protocol: StorageProtocol) =>
  protocol === 'sftp' || protocol === 'ftp' || protocol === 'ftps';

/** Endpoint-URL protocols on OpenDAL (WebDAV, Azure Blob, GCS). */
export const isHttpProtocol = (protocol: StorageProtocol) =>
  protocol === 'webdav' || protocol === 'azure' || protocol === 'gcs';
