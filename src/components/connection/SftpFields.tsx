import type { Dispatch, SetStateAction } from 'react';
import { FIELD } from './field';
import { Key } from 'lucide-react';
import { FormField } from './FormLayout';
import { SshKeyHelper } from '../SshKeyHelper';
import { SshConfigImport, type SshConfigConnection } from '../SshConfigImport';
import { RemoteFields, type RemoteFieldsProps } from './RemoteFields';
export interface SftpOptions {
  keyPath: string;
  setKeyPath: Dispatch<SetStateAction<string>>;
  showSshHelper: boolean;
  setShowSshHelper: Dispatch<SetStateAction<boolean>>;
  sshConfigNotice: string;
  credsLoading: boolean;
  handleSshConfigSelect: (connection: SshConfigConnection) => void;
}
export function SftpFields({ remote, ssh }: { remote: RemoteFieldsProps; ssh: SftpOptions }) {
  const { keyPath, setKeyPath, showSshHelper, setShowSshHelper, sshConfigNotice, handleSshConfigSelect } = ssh;
  return <RemoteFields {...remote}
    passwordHelp="Used first if you fill in both a password and a key."
    beforeFields={(<>
                    <SshConfigImport onSelect={handleSshConfigSelect} />
                    {sshConfigNotice && (
                      <div className="p-3 bg-status-warning/10 border border-status-warning/30 rounded-lg text-xs text-status-warning">
                        {sshConfigNotice}
                      </div>
                    )}
                  </>)}
    keyFields={(<>
                    <div className="flex items-center gap-3 text-xs text-zinc-500" aria-hidden="true">
                      <span className="h-px flex-1 bg-zinc-700" />
                      <span>or use an SSH key</span>
                      <span className="h-px flex-1 bg-zinc-700" />
                    </div>
                    <FormField label="SSH private key path">
                      <input
                        type="text"
                        id="ssh-private-key"
                        value={keyPath}
                        onChange={(e) => setKeyPath(e.target.value)}
                        placeholder="/Users/you/.ssh/id_ed25519"
                        className={FIELD}
                        autoCapitalize="off"
                        autoCorrect="off"
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </FormField>
                    {/* SSH Key Helper */}
                    <button
                      type="button"
                      onClick={() => setShowSshHelper(!showSshHelper)}
                      aria-expanded={showSshHelper}
                      className="flex items-center space-x-1 text-xs text-gale-teal hover:text-deep-current transition-colors"
                    >
                      <Key className="w-3 h-3" />
                      <span>{showSshHelper ? 'Hide Key Helper' : 'Need an SSH key? Generate one'}</span>
                    </button>
                    {showSshHelper && (
                      <SshKeyHelper
                        onKeyGenerated={(path) => {
                          setKeyPath(path);
                          setShowSshHelper(false);
                        }}
                        onClose={() => setShowSshHelper(false)}
                      />
                    )}
                    </>)}
  />;
}
