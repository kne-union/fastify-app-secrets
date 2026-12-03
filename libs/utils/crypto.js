const crypto = require('node:crypto');

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const KEY_LENGTH = 32;
const MAX_REFERENCE_DEPTH = 5;
const REFERENCE_PATTERN = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

const toKeyBuffer = value => {
  if (Buffer.isBuffer(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim();
    if (/^[0-9a-fA-F]{64}$/.test(normalized)) {
      return Buffer.from(normalized, 'hex');
    }
    return Buffer.from(normalized, 'base64');
  }
  throw new TypeError('cmk 必须是 Buffer 或 base64 / hex 字符串');
};

const resolveCmk = cmk => {
  const raw = cmk || process.env.APP_SECRETS_CMK;
  if (!raw) {
    throw new Error('[fastify-app-secrets] 缺少主密钥：请设置 options.cmk 或环境变量 APP_SECRETS_CMK');
  }
  const key = toKeyBuffer(raw);
  if (key.length !== KEY_LENGTH) {
    throw new Error(`[fastify-app-secrets] cmk 必须为 32 字节，当前 ${key.length} 字节`);
  }
  return key;
};

const buildAad = ({ appName, env, secretKey }) => `${appName}:${env}:${secretKey}`;

const encryptBuffer = (plaintext, key, aad) => {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  if (aad) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64')
  };
};

const decryptBuffer = ({ ciphertext, iv, authTag }, key, aad) => {
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(iv, 'base64'));
  if (aad) {
    decipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  decipher.setAuthTag(Buffer.from(authTag, 'base64'));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64')), decipher.final()]);
  return decrypted.toString('utf8');
};

/** 信封加密：每条密钥生成独立 DEK，DEK 由 CMK 包裹；AAD 绑定 appName/env/secretKey 防密文跨上下文重放 */
const envelopeEncrypt = ({ value, cmk, appName, env, secretKey }) => {
  const dek = crypto.randomBytes(KEY_LENGTH);
  const aad = buildAad({ appName, env, secretKey });
  const data = encryptBuffer(value, dek, aad);
  const wrapped = encryptBuffer(dek.toString('base64'), cmk, aad);
  return {
    ciphertext: data.ciphertext,
    iv: data.iv,
    authTag: data.authTag,
    encryptedDek: wrapped.ciphertext,
    dekIv: wrapped.iv,
    dekAuthTag: wrapped.authTag
  };
};

const envelopeDecrypt = (record, cmk) => {
  const aad = buildAad(record);
  const dekBase64 = decryptBuffer(
    { ciphertext: record.encryptedDek, iv: record.dekIv, authTag: record.dekAuthTag },
    cmk,
    aad
  );
  const dek = Buffer.from(dekBase64, 'base64');
  return decryptBuffer({ ciphertext: record.ciphertext, iv: record.iv, authTag: record.authTag }, dek, aad);
};

/** 展开 ${KEY} 形式的密钥引用，检测循环与缺失引用 */
const expandReferences = (values, { maxDepth = MAX_REFERENCE_DEPTH } = {}) => {
  const resolveOne = (value, depth, seen) => {
    if (typeof value !== 'string' || !value.includes('${')) {
      return value;
    }
    if (depth >= maxDepth) {
      throw new Error(`密钥引用层级超过 ${maxDepth} 层`);
    }
    return value.replace(REFERENCE_PATTERN, (match, key) => {
      if (seen.has(key)) {
        throw new Error(`密钥引用循环: ${key}`);
      }
      if (!Object.prototype.hasOwnProperty.call(values, key)) {
        throw new Error(`未找到密钥引用: ${key}`);
      }
      return resolveOne(values[key], depth + 1, new Set([...seen, key]));
    });
  };
  return Object.fromEntries(Object.entries(values || {}).map(([key, value]) => [key, resolveOne(value, 0, new Set([key]))]));
};

module.exports = {
  ALGORITHM,
  IV_LENGTH,
  KEY_LENGTH,
  resolveCmk,
  envelopeEncrypt,
  envelopeDecrypt,
  expandReferences,
  buildAad
};
