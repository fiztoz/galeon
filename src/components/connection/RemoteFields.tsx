import React, { type Dispatch, type SetStateAction } from 'react';
import { FIELD } from './field';
import { FormField, FormSection } from './FormLayout';
export interface RemoteFieldsProps {
  host: string;
  setHost: Dispatch<SetStateAction<string>>;
  port: number;
  setPort: Dispatch<SetStateAction<number>>;
  username: string;
  setUsername: Dispatch<SetStateAction<string>>;
  sftpPassword: string;
  setSftpPassword: Dispatch<SetStateAction<string>>;
}
interface RemoteFieldSlots {
  passwordHelp: string;
  beforeFields?: React.ReactNode;
  keyFields?: React.ReactNode;
  afterFields?: React.ReactNode;
}
export function RemoteFields({ host, setHost, port, setPort, username, setUsername, sftpPassword, setSftpPassword, passwordHelp, beforeFields, keyFields, afterFields }: RemoteFieldsProps & RemoteFieldSlots) {
 return (
    <>
      {beforeFields}
      <FormSection id="remote-destination" title="Destination">
        <div className="connection-grid">
          <FormField label="Host" full>
            <input
              id="remote-host"
              type="text"
              value={host}
              onChange={(e) => setHost(e.target.value)}
              placeholder="sftp.example.com"
              className={FIELD}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
          </FormField>
          <FormField label="Port">
            <input
              id="remote-port"
              type="number"
              value={port}
              onChange={(e) => setPort(Number(e.target.value))}
              className={FIELD}
            />
          </FormField>
          <FormField label="Username">
            <input
              id="remote-username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className={FIELD}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
          </FormField>
        </div>
      </FormSection>

      <FormSection id="remote-credentials" title="Credentials">
        <div className="space-y-3">
          <FormField label="Password" hint={passwordHelp}>
            <input
              id="storage-password"
              type="password"
              value={sftpPassword}
              onChange={(e) => setSftpPassword(e.target.value)}
              className={FIELD}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="current-password"
              spellCheck={false}
            />
          </FormField>
          {keyFields}
        </div>
      </FormSection>
      {afterFields}
    </>
  );
}
