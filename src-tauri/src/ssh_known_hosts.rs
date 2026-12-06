//! Strict OpenSSH known-host verification shared by native SSH clients.

use base64::{
    engine::general_purpose::{STANDARD, STANDARD_NO_PAD},
    Engine as _,
};
use sha2::{Digest, Sha256};
use ssh2::{CheckResult, KnownHostFileKind, MethodType, Session};
use std::{
    collections::HashSet,
    fs::File,
    io::{self, BufRead, BufReader},
    path::PathBuf,
};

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

// RSA pins store the public-key format, not the negotiated signature method.
// Never promote legacy SHA-1 methods or treat an ordinary pin as a certificate.
fn modern_pin_type(method: &str) -> Option<&str> {
    match method {
        "rsa-sha2-256" | "rsa-sha2-512" => Some("ssh-rsa"),
        "ssh-ed25519" | "ecdsa-sha2-nistp256" | "ecdsa-sha2-nistp384" | "ecdsa-sha2-nistp521" => {
            Some(method)
        }
        _ => None,
    }
}

fn prefer_saved_methods(
    session: &Session,
    host: &str,
    port: u16,
    records: impl BufRead,
    methods: &mut [&str],
) -> io::Result<bool> {
    let mut pinned = HashSet::new();
    for bytes in records.split(b'\n') {
        let bytes = bytes?;
        let line = String::from_utf8_lossy(&bytes);
        let mut fields = line.split_ascii_whitespace();
        let (Some(names), Some(kind), Some(blob)) = (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        if names.starts_with(['#', '@'])
            || pinned.contains(kind)
            || !methods.iter().any(|m| modern_pin_type(m) == Some(kind))
        {
            continue;
        }
        let Ok(key) = STANDARD.decode(blob) else {
            continue;
        };
        // Test one record with its own key: libssh2 handles hashed names and
        // port qualifiers exactly as it does in the authoritative check below.
        let mut record = session.known_hosts()?;
        if record
            .read_str(line.trim_end_matches('\r'), KnownHostFileKind::OpenSSH)
            .is_ok()
            && matches!(record.check_port(host, port, &key), CheckResult::Match)
        {
            pinned.insert(kind.to_owned());
        }
    }

    Ok(prioritize_pinned_methods(methods, &pinned))
}

fn prioritize_pinned_methods(methods: &mut [&str], pinned: &HashSet<String>) -> bool {
    // Prefer a pinned ED25519 key even if a second type is also on file;
    // older libssh2 versions put ECDSA first, unlike OpenSSH.
    let priority = |method: &&str| match modern_pin_type(method) {
        Some("ssh-ed25519") if pinned.contains("ssh-ed25519") => 0,
        Some(kind) if pinned.contains(kind) => 1,
        _ => 2,
    };
    if methods.is_sorted_by_key(priority) {
        return false;
    }
    methods.sort_by_key(priority);
    true
}

/// Prefer supported key types saved for the logical endpoint, then verify the
/// exact negotiated public key before either native client may authenticate.
pub(crate) fn handshake_and_verify(
    session: &mut Session,
    host: &str,
    port: u16,
    subject: &str,
) -> Result<(), String> {
    let path = known_hosts_path()?;
    if !path.is_file() {
        return Err(format!(
            "{} is not trusted yet. Connect once with OpenSSH to add it to ~/.ssh/known_hosts.",
            subject
        ));
    }

    // This first read is only a negotiation hint. Re-read the trust store
    // after the handshake so a hint can never authorize a connection.
    let file = File::open(&path).map_err(|e| format!("Could not read ~/.ssh/known_hosts: {e}"))?;
    let configure_error = |e| format!("Could not configure SSH host key negotiation: {e}");
    let mut methods = session
        .supported_algs(MethodType::HostKey)
        .map_err(configure_error)?;
    if prefer_saved_methods(session, host, port, BufReader::new(file), &mut methods)
        .map_err(|e| format!("Could not look up saved SSH host key types: {e}"))?
    {
        session
            .method_pref(MethodType::HostKey, &methods.join(","))
            .map_err(configure_error)?;
    }
    session
        .handshake()
        .map_err(|e| format!("{subject} handshake failed: {e}"))?;

    let mut known_hosts = session
        .known_hosts()
        .map_err(|e| format!("Could not initialize SSH known-host verification: {}", e))?;
    known_hosts
        .read_file(&path, KnownHostFileKind::OpenSSH)
        .map_err(|e| format!("Could not read ~/.ssh/known_hosts: {}", e))?;
    let (host_key, key_type) = session
        .host_key()
        .ok_or_else(|| format!("{} did not provide a host key.", subject))?;

    match known_hosts.check_port(host, port, host_key) {
        CheckResult::Match => Ok(()),
        CheckResult::Mismatch => Err(format!(
            "{subject} host key mismatch. Received {key_type:?} {}. Refusing to connect. Verify this fingerprint with the server administrator before changing ~/.ssh/known_hosts.",
            fingerprint(host_key)
        )),
        CheckResult::NotFound => Err(format!(
            "{} is not trusted yet. Connect once with OpenSSH to add it to ~/.ssh/known_hosts.",
            subject
        )),
        CheckResult::Failure => {
            Err(format!("Could not verify the {} host key.", subject.to_lowercase()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ed_key() -> Vec<u8> {
        let mut key = b"\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20".to_vec();
        key.extend(0u8..32);
        key
    }

    #[test]
    fn promotes_only_matching_supported_pins_and_keeps_remaining_order() {
        const EC: &str = "ecdsa-sha2-nistp256";
        const ED: &str = "ssh-ed25519";
        let session = Session::new().unwrap();
        let host = "storage.example.test";
        for names in [
            "[storage.example.test]:2222",
            // OpenSSH hash of the same host:port with a deterministic test salt.
            "|1|AAECAwQFBgcICQoLDA0ODxAREhM=|iSrrP9idq0lzLh6xQv7VVu3nGw8=",
        ] {
            let line = format!("{names} {ED} {}\n", STANDARD.encode(ed_key()));
            let records = line.as_bytes();
            let default = [EC, ED, "rsa-sha2-512"];
            let mut methods = default;
            for (target, port) in [(host, 22), ("other.example.test", 2222)] {
                assert!(
                    !prefer_saved_methods(&session, target, port, records, &mut methods).unwrap()
                );
                assert_eq!(methods, default);
            }
            assert!(prefer_saved_methods(&session, host, 2222, records, &mut methods).unwrap());
            assert_eq!(methods, [ED, EC, "rsa-sha2-512"]);
            assert!(!prefer_saved_methods(&session, host, 2222, records, &mut methods).unwrap());
        }
    }

    #[test]
    fn ed25519_wins_among_saved_types_but_is_never_added_if_unsupported() {
        let ec = "ecdsa-sha2-nistp256";
        let ed = "ssh-ed25519";
        let pinned = HashSet::from([ec.to_owned(), ed.to_owned()]);
        let mut both = [ec, ed];
        assert!(prioritize_pinned_methods(&mut both, &pinned));
        assert_eq!(both, [ed, ec]);
        let mut only_ec = [ec];
        assert!(!prioritize_pinned_methods(&mut only_ec, &pinned));
        assert_eq!(only_ec, [ec]);
    }

    #[test]
    fn rsa_pins_prefer_sha2_not_sha1_or_certificate_methods() {
        assert_eq!(modern_pin_type("rsa-sha2-512"), Some("ssh-rsa"));
        assert_eq!(modern_pin_type("rsa-sha2-256"), Some("ssh-rsa"));
        assert_eq!(modern_pin_type("ssh-rsa"), None);
        assert_eq!(modern_pin_type("ssh-ed25519-cert-v01@openssh.com"), None);
    }

    #[test]
    fn fingerprint_matches_openssh_for_synthetic_ed25519_blob() {
        // Reference output from ssh-keygen -lf for the same public blob.
        assert_eq!(
            fingerprint(&ed_key()),
            "SHA256:ZkAslGjFiUHdGf/WUL8rQvkib4PTvQatUV0OUQSncCA"
        );
    }
}
