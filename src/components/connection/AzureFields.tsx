import type { Dispatch, SetStateAction } from 'react';
import { FIELD } from './field';
import { FormField, FormSection } from './FormLayout';

export interface AzureFieldsProps {
  endpoint: string;
  setEndpoint: Dispatch<SetStateAction<string>>;
  /** Reuses the shared username state for the Azure account name. */
  username: string;
  setUsername: Dispatch<SetStateAction<string>>;
  /** Reuses the shared password state for the Azure account key. */
  sftpPassword: string;
  setSftpPassword: Dispatch<SetStateAction<string>>;
  bucket: string;
  setBucket: Dispatch<SetStateAction<string>>;
}

/**
 * Azure Blob fields. The account name rides the shared `username` state and the
 * account key the shared password state (keyring slot). `bucket` holds the
 * container name. A blank endpoint derives https://&lt;account&gt;.blob.core.windows.net;
 * sovereign clouds type their own.
 */
export function AzureFields({ endpoint, setEndpoint, username, setUsername, sftpPassword, setSftpPassword, bucket, setBucket }: AzureFieldsProps) {
  return (
    <>
      <FormSection id="azure-destination" title="Destination">
        <div className="connection-grid">
          <FormField label="Storage account">
            <input
              id="azure-account"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="mystorageaccount"
              className={FIELD}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
          </FormField>
          <FormField label="Container">
            <input
              id="azure-container"
              type="text"
              value={bucket}
              onChange={(e) => setBucket(e.target.value)}
              placeholder="my-container"
              className={FIELD}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
          </FormField>
          <FormField
            label="Endpoint"
            optional
            full
            hint="Leave blank for the public Azure cloud. For Azure Stack or Azure China, paste the account URL."
          >
            <input
              id="azure-endpoint"
              type="text"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder="https://mystorageaccount.blob.core.windows.net"
              className={FIELD}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
          </FormField>
        </div>
      </FormSection>

      <FormSection id="azure-credentials" title="Credentials">
        <FormField label="Account key" hint="In the Azure portal: Storage account, then Access keys, then key1 or key2.">
          <input
            id="azure-key"
            type="password"
            value={sftpPassword}
            onChange={(e) => setSftpPassword(e.target.value)}
            placeholder="Base64 account key"
            className={FIELD}
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
          />
        </FormField>
      </FormSection>
    </>
  );
}
