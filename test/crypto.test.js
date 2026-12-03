const { expect } = require('chai');
const crypto = require('node:crypto');
const { resolveCmk, envelopeEncrypt, envelopeDecrypt, expandReferences, buildAad } = require('../libs/utils/crypto');

const cmk = crypto.randomBytes(32);

describe('app-secrets crypto', () => {
  it('resolveCmk 接受 Buffer / hex / base64，拒绝错误长度', () => {
    expect(resolveCmk(cmk)).to.deep.equal(cmk);
    expect(resolveCmk(cmk.toString('hex'))).to.deep.equal(cmk);
    expect(resolveCmk(cmk.toString('base64'))).to.deep.equal(cmk);
    expect(() => resolveCmk(Buffer.alloc(16))).to.throw(/32 字节/);
  });

  it('信封加密后解密还原明文，密文不含明文', () => {
    const encrypted = envelopeEncrypt({ value: 'super-secret-value', cmk, appName: 'demo', env: 'prod', secretKey: 'DB_PASSWORD' });
    expect(JSON.stringify(encrypted)).to.not.include('super-secret-value');
    expect(encrypted.ciphertext).to.be.a('string');
    expect(encrypted.encryptedDek).to.be.a('string');
    expect(envelopeDecrypt({ ...encrypted, appName: 'demo', env: 'prod', secretKey: 'DB_PASSWORD' }, cmk)).to.equal('super-secret-value');
  });

  it('AAD 绑定上下文：换 appName/env/secretKey 解密失败', () => {
    const encrypted = envelopeEncrypt({ value: 'v', cmk, appName: 'a', env: 'dev', secretKey: 'K' });
    expect(() => envelopeDecrypt({ ...encrypted, appName: 'b', env: 'dev', secretKey: 'K' }, cmk)).to.throw();
    expect(() => envelopeDecrypt({ ...encrypted, appName: 'a', env: 'prod', secretKey: 'K' }, cmk)).to.throw();
    expect(() => envelopeDecrypt({ ...encrypted, appName: 'a', env: 'dev', secretKey: 'OTHER' }, cmk)).to.throw();
  });

  it('AAD 不含 version，回滚复制密文后仍可解密', () => {
    expect(buildAad({ appName: 'a', env: 'dev', secretKey: 'K', version: 1 })).to.equal(buildAad({ appName: 'a', env: 'dev', secretKey: 'K', version: 9 }));
  });

  it('expandReferences 展开 ${KEY} 并检测循环与缺失', () => {
    expect(expandReferences({ A: 'hello', B: '${A}-world' })).to.deep.equal({ A: 'hello', B: 'hello-world' });
    expect(() => expandReferences({ A: '${B}', B: '${A}' })).to.throw(/循环/);
    expect(() => expandReferences({ A: '${MISSING}' })).to.throw(/未找到/);
  });
});
