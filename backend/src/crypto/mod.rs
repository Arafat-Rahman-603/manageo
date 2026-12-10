use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use pbkdf2::pbkdf2_hmac;
use rand::RngCore;
use scrypt::{scrypt, Params as ScryptParams};
use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};

const SERVER_SECRET_SALT: &[u8] = b"manageo-ai-secret-salt-v1";

pub fn hash_password(plaintext: &str) -> AppResult<String> {
    bcrypt::hash(plaintext, 10)
        .map_err(|e| AppError::internal(format!("Failed to hash password: {e}")))
}

pub fn verify_password(plaintext: &str, hash: &str) -> bool {
    bcrypt::verify(plaintext, hash).unwrap_or(false)
}

pub fn hash_sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn generate_random_hex(byte_len: usize) -> String {
    let mut buf = vec![0u8; byte_len];
    rand::thread_rng().fill_bytes(&mut buf);
    hex::encode(buf)
}

/// Deterministic Vault key matching `src/lib/vault-key.ts`:
/// `sha256(userId + NEXTAUTH_SECRET)` as lowercase hex.
pub fn derive_vault_key(user_id: &str, secret: &str) -> AppResult<String> {
    let secret = secret.trim();
    if secret.is_empty() {
        return Err(AppError::internal(
            "Vault configuration error: NEXTAUTH_SECRET is not configured. Vault operations fail closed.",
        ));
    }
    if user_id.is_empty() {
        return Err(AppError::bad_request(
            "Vault key derivation requires a valid userId",
        ));
    }
    Ok(hash_sha256_hex(&format!("{user_id}{secret}")))
}

/// Server-side AES-256-GCM encryption matching `src/actions/vault.actions.ts`:
/// PBKDF2-HMAC-SHA256(vaultKey, salt[16], 100_000) -> 32-byte AES-256-GCM key -> ciphertext || 16-byte tag.
pub fn vault_encrypt_plaintext(
    plaintext: &str,
    user_id: &str,
    secret: &str,
) -> AppResult<(String, String, String)> {
    let vault_key = derive_vault_key(user_id, secret)?;
    let mut salt = [0u8; 16];
    let mut iv = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut salt);
    rand::thread_rng().fill_bytes(&mut iv);

    let mut derived = [0u8; 32];
    pbkdf2_hmac::<Sha256>(vault_key.as_bytes(), &salt, 100_000, &mut derived);

    let key = Key::<Aes256Gcm>::from_slice(&derived);
    let cipher = Aes256Gcm::new(key);
    let nonce = Nonce::from_slice(&iv);
    let ciphertext_with_tag = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|e| AppError::internal(format!("Vault encryption failed: {e}")))?;

    Ok((
        BASE64_STD.encode(ciphertext_with_tag),
        BASE64_STD.encode(iv),
        BASE64_STD.encode(salt),
    ))
}

/// Decrypts a vault payload encrypted either by Node `vault.actions.ts` or Rust `vault_encrypt_plaintext`.
#[allow(dead_code)]
pub fn vault_decrypt_ciphertext(
    encrypted_b64: &str,
    iv_b64: &str,
    salt_b64: &str,
    user_id: &str,
    secret: &str,
) -> AppResult<String> {
    let vault_key = derive_vault_key(user_id, secret)?;
    let ciphertext = BASE64_STD
        .decode(encrypted_b64)
        .map_err(|_| AppError::bad_request("Invalid encrypted data base64"))?;
    let iv = BASE64_STD
        .decode(iv_b64)
        .map_err(|_| AppError::bad_request("Invalid IV base64"))?;
    let salt = BASE64_STD
        .decode(salt_b64)
        .map_err(|_| AppError::bad_request("Invalid salt base64"))?;

    if iv.len() != 12 {
        return Err(AppError::bad_request("Invalid IV length"));
    }

    let mut derived = [0u8; 32];
    pbkdf2_hmac::<Sha256>(vault_key.as_bytes(), &salt, 100_000, &mut derived);

    let key = Key::<Aes256Gcm>::from_slice(&derived);
    let cipher = Aes256Gcm::new(key);
    let nonce = Nonce::from_slice(&iv);
    let plaintext = cipher
        .decrypt(nonce, ciphertext.as_ref())
        .map_err(|_| AppError::bad_request("Failed to decrypt vault payload"))?;

    String::from_utf8(plaintext)
        .map_err(|_| AppError::internal("Decrypted vault data is not valid UTF-8"))
}

fn derive_server_aes_key(secret: &str) -> AppResult<[u8; 32]> {
    let mut output = [0u8; 32];
    let params = ScryptParams::new(14, 8, 1, 32)
        .map_err(|e| AppError::internal(format!("Scrypt params error: {e}")))?;
    scrypt(secret.as_bytes(), SERVER_SECRET_SALT, &params, &mut output)
        .map_err(|e| AppError::internal(format!("Scrypt key derivation failed: {e}")))?;
    Ok(output)
}

/// Compatible with `src/lib/server-crypto.ts`: `ivHex:authTagHex:cipherHex`.
pub fn encrypt_server_secret(plaintext: &str, secret: &str) -> AppResult<String> {
    let key_bytes = derive_server_aes_key(secret)?;
    let mut iv = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut iv);
    let key = Key::<Aes256Gcm>::from_slice(&key_bytes);
    let cipher = Aes256Gcm::new(key);
    let nonce = Nonce::from_slice(&iv);
    let full = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|e| AppError::internal(format!("Secret encryption failed: {e}")))?;
    let split_idx = full.len().saturating_sub(16);
    let (ciphertext, tag) = full.split_at(split_idx);
    Ok(format!(
        "{}:{}:{}",
        hex::encode(iv),
        hex::encode(tag),
        hex::encode(ciphertext)
    ))
}

pub fn decrypt_server_secret(payload: &str, secret: &str) -> AppResult<String> {
    let parts: Vec<&str> = payload.split(':').collect();
    if parts.len() != 3 {
        return Err(AppError::bad_request("Malformed encrypted secret payload"));
    }
    let iv = hex::decode(parts[0]).map_err(|_| AppError::bad_request("Invalid IV hex"))?;
    let tag = hex::decode(parts[1]).map_err(|_| AppError::bad_request("Invalid tag hex"))?;
    let ciphertext =
        hex::decode(parts[2]).map_err(|_| AppError::bad_request("Invalid cipher hex"))?;
    if iv.len() != 12 {
        return Err(AppError::bad_request("Invalid IV length"));
    }
    let key_bytes = derive_server_aes_key(secret)?;
    let key = Key::<Aes256Gcm>::from_slice(&key_bytes);
    let cipher = Aes256Gcm::new(key);
    let nonce = Nonce::from_slice(&iv);
    let mut combined = Vec::with_capacity(ciphertext.len() + tag.len());
    combined.extend_from_slice(&ciphertext);
    combined.extend_from_slice(&tag);
    let plaintext = cipher
        .decrypt(nonce, combined.as_ref())
        .map_err(|_| AppError::bad_request("Failed to decrypt server secret"))?;
    String::from_utf8(plaintext).map_err(|_| AppError::internal("Invalid UTF-8 in secret"))
}

pub fn generate_mcp_token() -> (String, String, String) {
    let secret_part = generate_random_hex(24);
    let raw_token = format!("mgo_live_{secret_part}");
    let key_prefix = format!("{}...", &raw_token[..14]);
    let key_hash = hash_sha256_hex(&raw_token);
    (raw_token, key_prefix, key_hash)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_roundtrip_matches_contract() {
        let user_id = "65f1a2b3c4d5e6f7a8b9c0d1";
        let secret = "super-secret-test-key";
        let (enc, iv, salt) = vault_encrypt_plaintext("my secret token", user_id, secret).unwrap();
        let dec = vault_decrypt_ciphertext(&enc, &iv, &salt, user_id, secret).unwrap();
        assert_eq!(dec, "my secret token");
        assert!(derive_vault_key(user_id, "").is_err());
    }

    #[test]
    fn server_secret_roundtrip() {
        let enc = encrypt_server_secret("sk-or-test-123", "test-secret").unwrap();
        assert_eq!(enc.split(':').count(), 3);
        let dec = decrypt_server_secret(&enc, "test-secret").unwrap();
        assert_eq!(dec, "sk-or-test-123");
    }
}

