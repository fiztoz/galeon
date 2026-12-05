//! Strict OpenSSH known-host verification shared by native SSH clients.

use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine as _};
use sha2::{Digest, Sha256};
use std::path::PathBuf;

fn fingerprint(host_key: &[u8]) -> String {
    format!(
        "SHA256:{}",
        STANDARD_NO_PAD.encode(Sha256::digest(host_key))
    )
}

fn known_hosts_path() -> Result<PathBuf, String> {
    dirs::home_dir()
        .map(|home| home.join(".ssh").join("known_hosts"))
        .ok_or_else(|| "Could not locate ~/.ssh/known_hosts for SSH host verification.".to_string())
}

pub fn verify(session: &ssh2::Session, host: &str, port: u16, subject: &str) -> Result<(), String> {
    let path = known_hosts_path()?;
    if !path.is_file() {
        return Err(format!(
            "{} is not trusted yet. Connect once with OpenSSH to add it to ~/.ssh/known_hosts.",
            subject
        ));
    }

    let mut known_hosts = session
        .known_hosts()
        .map_err(|e| format!("Could not initialize SSH known-host verification: {}", e))?;
    known_hosts
        .read_file(&path, ssh2::KnownHostFileKind::OpenSSH)
        .map_err(|e| format!("Could not read ~/.ssh/known_hosts: {}", e))?;
    let (host_key, key_type) = session
        .host_key()
        .ok_or_else(|| format!("{} did not provide a host key.", subject))?;

    match known_hosts.check_port(host, port, host_key) {
        ssh2::CheckResult::Match => Ok(()),
        ssh2::CheckResult::Mismatch => Err(format!(
            "{subject} host key mismatch. Received {key_type:?} {}. Refusing to connect. Verify this fingerprint with the server administrator before changing ~/.ssh/known_hosts.",
            fingerprint(host_key)
        )),
        ssh2::CheckResult::NotFound => Err(format!(
            "{} is not trusted yet. Connect once with OpenSSH to add it to ~/.ssh/known_hosts.",
            subject
        )),
        ssh2::CheckResult::Failure => {
            Err(format!("Could not verify the {} host key.", subject.to_lowercase()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fingerprint_matches_openssh_for_synthetic_ed25519_blob() {
        let mut blob = b"\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20".to_vec();
        blob.extend(0u8..32);
        // Reference output from ssh-keygen -lf for the same public blob.
        assert_eq!(
            fingerprint(&blob),
            "SHA256:ZkAslGjFiUHdGf/WUL8rQvkib4PTvQatUV0OUQSncCA"
        );
    }
}
