import * as crypto from 'crypto';

export function md5Hex(input: string): string {
    return crypto.createHash('md5').update(input, 'utf8').digest('hex');
}

export function sha256Hex(input: string): string {
    return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function aesEcbEncryptUtf8Base64(plaintext: string, utf8Key: string): string {
    const key = Buffer.from(utf8Key, 'utf8');
    if (key.length !== 16) {
        throw new Error('AES-128 key must be 16 UTF-8 bytes');
    }
    const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
    cipher.setAutoPadding(true);
    return Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]).toString('base64');
}

export function aesEcbDecryptBase64Utf8(ciphertextBase64: string, utf8Key: string): string {
    const key = Buffer.from(utf8Key, 'utf8');
    if (key.length !== 16) {
        throw new Error('AES-128 key must be 16 UTF-8 bytes');
    }
    const decipher = crypto.createDecipheriv('aes-128-ecb', key, null);
    decipher.setAutoPadding(true);
    return Buffer.concat([decipher.update(Buffer.from(ciphertextBase64, 'base64')), decipher.final()]).toString('utf8');
}
