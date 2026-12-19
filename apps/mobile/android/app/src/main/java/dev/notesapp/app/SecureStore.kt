package dev.notesapp.app

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class SecureStoreException(message: String) : Exception(message)

/**
 * Fail-closed secure key-value store backed by a non-exportable AES-256-GCM key in AndroidKeyStore.
 * Never falls back to plaintext storage.
 */
class SecureStore(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun get(key: String): String? {
        validateKey(key)
        val encoded = prefs.getString(key, null) ?: return null
        return try {
            val payload = Base64.decode(encoded, Base64.NO_WRAP)
            if (payload.size <= GCM_IV_LENGTH_BYTES) {
                throw SecureStoreException("Secure store read failed")
            }
            val iv = payload.copyOfRange(0, GCM_IV_LENGTH_BYTES)
            val ciphertext = payload.copyOfRange(GCM_IV_LENGTH_BYTES, payload.size)

            val secretKey = getExistingKey()
                ?: throw SecureStoreException("Secure store read failed")
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(GCM_TAG_LENGTH_BITS, iv))
            cipher.updateAAD(key.toByteArray(Charsets.UTF_8))
            val plaintext = cipher.doFinal(ciphertext)
            String(plaintext, Charsets.UTF_8)
        } catch (e: SecureStoreException) {
            throw e
        } catch (_: Exception) {
            throw SecureStoreException("Secure store read failed")
        }
    }

    fun set(key: String, value: String) {
        validateKey(key)
        validateValue(value)
        try {
            val secretKey = getOrCreateKey()
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, secretKey)
            cipher.updateAAD(key.toByteArray(Charsets.UTF_8))
            val iv = cipher.iv
            if (iv == null || iv.size != GCM_IV_LENGTH_BYTES) {
                throw SecureStoreException("Secure store write failed")
            }
            val ciphertext = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
            val combined = ByteArray(iv.size + ciphertext.size)
            System.arraycopy(iv, 0, combined, 0, iv.size)
            System.arraycopy(ciphertext, 0, combined, iv.size, ciphertext.size)
            val encoded = Base64.encodeToString(combined, Base64.NO_WRAP)

            val committed = prefs.edit().putString(key, encoded).commit()
            if (!committed) {
                throw SecureStoreException("Secure store write failed")
            }
        } catch (e: SecureStoreException) {
            throw e
        } catch (_: Exception) {
            throw SecureStoreException("Secure store write failed")
        }
    }

    fun del(key: String) {
        validateKey(key)
        val committed = prefs.edit().remove(key).commit()
        if (!committed) {
            throw SecureStoreException("Secure store delete failed")
        }
    }

    private fun getExistingKey(): SecretKey? {
        val keyStore = KeyStore.getInstance(ANDROID_KEY_STORE)
        keyStore.load(null)
        val entry = keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry ?: return null
        return entry.secretKey
    }

    private fun getOrCreateKey(): SecretKey {
        getExistingKey()?.let { return it }
        val keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEY_STORE)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build()
        keyGenerator.init(spec)
        return keyGenerator.generateKey()
    }

    companion object {
        private const val ANDROID_KEY_STORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "pebble_secure_store_aes_gcm_v1"
        private const val PREFS_NAME = "pebble_secure_store"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val GCM_IV_LENGTH_BYTES = 12
        private const val GCM_TAG_LENGTH_BITS = 128
        private const val MAX_VALUE_BYTES = 65_536
        private val KEY_REGEX = Regex("^[A-Za-z0-9._:-]{1,128}$")

        fun validateKey(key: String) {
            if (key.indexOf('\u0000') >= 0 || !KEY_REGEX.matches(key)) {
                throw SecureStoreException("Invalid secure store key")
            }
        }

        fun validateValue(value: String) {
            if (value.indexOf('\u0000') >= 0) {
                throw SecureStoreException("Invalid secure store value")
            }
            if (value.toByteArray(Charsets.UTF_8).size > MAX_VALUE_BYTES) {
                throw SecureStoreException("Secure store value exceeds 64 KiB limit")
            }
        }
    }
}
