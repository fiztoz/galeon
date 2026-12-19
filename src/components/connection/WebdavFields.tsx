import type { Dispatch, SetStateAction } from 'react';
import { FIELD } from './field';
import { FormField, FormSection } from './FormLayout';

export interface WebdavFieldsProps {
  endpoint: string;
  setEndpoint: Dispatch<SetStateAction<string>>;
  username: string;
  setUsername: Dispatch<SetStateAction<string>>;
  sftpPassword: string;
  setSftpPassword: Dispatch<SetStateAction<string>>;
}

/**
 * WebDAV fields (Nextcloud/ownCloud, NAS boxes, shared hosting). Endpoint-first
 * like S3 — WebDAV servers live under a URL path, so a host/port pair cannot
 * express the root. `username`/`sftpPassword` map to the shared remote auth
 * state; an empty pair connects anonymously.
 */
export function WebdavFields({ endpoint, setEndpoint, username, setUsername, sftpPassword, setSftpPassword }: WebdavFieldsProps) {
  return (
    <>
      <FormSection id="webdav-destination" title="Destination">
        <FormField
          label="Server URL"
          hint="The full WebDAV root URL, including its path. https:// is added if you paste a bare host."
        >
          <input
            id="webdav-endpoint"
            type="text"
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
            placeholder="https://cloud.example.com/remote.php/dav/files/you"
            className={FIELD}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
          />
        </FormField>
      </FormSection>

      <FormSection id="webdav-credentials" title="Credentials">
        <div className="connection-grid">
          <FormField label="Username" optional>
            <input
              id="webdav-username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="you"
              className={FIELD}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
          </FormField>
          <FormField label="Password" optional>
            <input
              id="webdav-password"
              type="password"
              value={sftpPassword}
              onChange={(e) => setSftpPassword(e.target.value)}
              className={FIELD}
              autoCapitalize="off"
              autoComplete="current-password"
              spellCheck={false}
            />
          </FormField>
        </div>
        <p className="connection-help">Leave both empty for a public share.</p>
      </FormSection>
    </>
  );
}
