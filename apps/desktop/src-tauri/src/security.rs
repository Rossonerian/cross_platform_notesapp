use keyring::{Entry, Error as KeyringError};

pub const KEYCHAIN_SERVICE: &str = "dev.notesapp.app";
pub const MAX_KEY_LEN: usize = 128;
pub const MAX_VALUE_BYTES: usize = 65536;

pub fn validate_key(key: &str) -> Result<(), String> {
    if key.is_empty() || key.len() > MAX_KEY_LEN {
        return Err("invalid secure store key length".to_string());
    }
    if key.contains('\0') {
        return Err("secure store key must not contain NUL".to_string());
    }
    let valid = key
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'));
    if !valid {
        return Err("secure store key contains disallowed characters".to_string());
    }
    Ok(())
}

pub fn validate_value(value: &str) -> Result<(), String> {
    if value.contains('\0') {
        return Err("secure store value must not contain NUL".to_string());
    }
    if value.len() > MAX_VALUE_BYTES {
        return Err(format!(
            "secure store value exceeds maximum size of {MAX_VALUE_BYTES} bytes"
        ));
    }
    Ok(())
}

fn classify_keyring_error(err: &KeyringError) -> &'static str {
    match err {
        KeyringError::NoEntry => "entry not found",
        KeyringError::NoStorageAccess(_) => "storage access unavailable",
        KeyringError::PlatformFailure(_) => "platform keyring failure",
        KeyringError::TooLong(_, _) => "value exceeds platform limit",
        KeyringError::Invalid(_, _) => "invalid keyring parameter",
        KeyringError::BadEncoding(_) => "bad secret encoding",
        KeyringError::Ambiguous(_) => "ambiguous keyring entry",
        _ => "keyring error",
    }
}

pub fn redact_keyring_error(op: &str, err: &KeyringError) -> String {
    format!("secure_{op} failed: {}", classify_keyring_error(err))
}

#[tauri::command]
pub fn secure_get(key: String) -> Result<Option<String>, String> {
    validate_key(&key)?;
    let entry = Entry::new(KEYCHAIN_SERVICE, &key).map_err(|e| redact_keyring_error("get", &e))?;
    match entry.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(e) => Err(redact_keyring_error("get", &e)),
    }
}

#[tauri::command]
pub fn secure_set(key: String, value: String) -> Result<(), String> {
    validate_key(&key)?;
    validate_value(&value)?;
    let entry = Entry::new(KEYCHAIN_SERVICE, &key).map_err(|e| redact_keyring_error("set", &e))?;
    entry
        .set_password(&value)
        .map_err(|e| redact_keyring_error("set", &e))
}

#[tauri::command]
pub fn secure_del(key: String) -> Result<(), String> {
    validate_key(&key)?;
    let entry = Entry::new(KEYCHAIN_SERVICE, &key).map_err(|e| redact_keyring_error("del", &e))?;
    match entry.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
        Err(e) => Err(redact_keyring_error("del", &e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_allowed_keys_and_rejects_invalid() {
        assert!(validate_key("sync.token_v1:user-1").is_ok());
        assert!(validate_key(&"a".repeat(128)).is_ok());

        assert!(validate_key("").is_err());
        assert!(validate_key(&"a".repeat(129)).is_err());
        assert!(validate_key("bad/key").is_err());
        assert!(validate_key("bad key").is_err());
        assert!(validate_key("bad\0key").is_err());
    }

    #[test]
    fn rejects_nul_and_oversized_values() {
        assert!(validate_value("normal-secret-value").is_ok());
        assert!(validate_value(&"x".repeat(MAX_VALUE_BYTES)).is_ok());

        assert!(validate_value("secret\0leak").is_err());
        let err = validate_value(&"x".repeat(MAX_VALUE_BYTES + 1))
            .expect_err("values > 64 KiB must be rejected");
        assert!(err.contains("65536"));
    }

    #[test]
    fn redacts_keyring_errors_without_echoing_secrets() {
        let secret = "super-secret-token-value-12345";
        let err = KeyringError::Invalid("password".to_string(), secret.to_string());
        let redacted = redact_keyring_error("set", &err);
        assert!(!redacted.contains(secret));
        assert_eq!(redacted, "secure_set failed: invalid keyring parameter");
    }
}
