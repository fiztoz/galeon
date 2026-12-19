/**
 * What a Connect press is missing, as one message tied to the field that
 * needs it, so the form can show it under that field and focus it.
 * Pure: the screen passes in the form values and the resolved secrets.
 */
import type { StorageProtocol } from '../../types';

export interface ConnectFormValues {
  protocol: StorageProtocol;
  bucket: string;
  host: string;
  username: string;
  endpoint: string;
  keyPath: string;
  credentialPath: string;
  accessKey: string;
  secretKey: string;
  /** The shared password slot (SFTP/FTP password, WebDAV password, Azure key, GCS JSON). */
  password: string;
}

export interface FieldError {
  /** The id of the control that needs attention. */
  field: string;
  message: string;
}

export function validateConnectForm(v: ConnectFormValues): FieldError | null {
  const blank = (s: string) => !s.trim();
  switch (v.protocol) {
    case 's3':
      if (blank(v.bucket)) return { field: 's3-bucket', message: 'Enter a bucket name.' };
      if (blank(v.accessKey)) return { field: 's3-access-key', message: 'Enter the access key ID.' };
      if (blank(v.secretKey)) return { field: 's3-secret-key', message: 'Enter the secret access key.' };
      return null;
    case 'sftp':
    case 'ftp':
    case 'ftps':
      if (blank(v.host)) return { field: 'remote-host', message: 'Enter a host name or IP address.' };
      if (blank(v.username)) return { field: 'remote-username', message: 'Enter a username.' };
      // Only SFTP needs a secret; FTP/FTPS may log in anonymously.
      if (v.protocol === 'sftp' && !v.password && blank(v.keyPath)) {
        return { field: 'storage-password', message: 'Enter a password, or an SSH private key path below.' };
      }
      return null;
    case 'webdav':
      if (blank(v.endpoint)) {
        return { field: 'webdav-endpoint', message: 'Enter the WebDAV server URL, e.g. https://cloud.example.com/remote.php/dav.' };
      }
      return null;
    case 'azure':
      if (blank(v.username)) return { field: 'azure-account', message: 'Enter the storage account name.' };
      if (blank(v.bucket)) return { field: 'azure-container', message: 'Enter the container name.' };
      if (blank(v.password)) return { field: 'azure-key', message: 'Enter the account key.' };
      return null;
    case 'gcs':
      if (blank(v.bucket)) return { field: 'gcs-bucket', message: 'Enter the bucket name.' };
      if (blank(v.credentialPath) && blank(v.password)) {
        return { field: 'gcs-credential-path', message: 'Choose the service account JSON file, or paste its contents below.' };
      }
      return null;
    default:
      return null;
  }
}
