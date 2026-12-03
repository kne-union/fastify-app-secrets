const { expect } = require('chai');
const path = require('node:path');
const os = require('node:os');
const fs = require('fs-extra');
const Fastify = require('fastify');
const crypto = require('node:crypto');

describe('fastify-app-secrets plugin', function () {
  this.timeout(30000);
  let fastify;
  let dir;
  const cmk = crypto.randomBytes(32).toString('hex');

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'app-secrets-'));
    fastify = Fastify({ logger: false });
    await fastify.register(require('@kne/fastify-sequelize'), {
      db: { dialect: 'sqlite', storage: path.join(dir, 'test.sqlite'), logging: false }
    });
    await fastify.register(require('..'), { cmk, enableController: true });
    await fastify.sequelize.sync();
    await fastify.ready();
  });

  afterEach(async () => {
    await fastify.close();
    await fs.remove(dir);
  });

  const asData = res => res.json().data;

  it('set -> list 默认掩码，viewSecretValue 返回明文', async () => {
    await fastify.inject({
      method: 'POST',
      url: '/api/v1/app-secrets/secrets',
      payload: { appName: 'demo', env: 'dev', secrets: [{ secretKey: 'DB_PASSWORD', secretValue: 'p@ss' }] }
    });
    const masked = asData(await fastify.inject({ method: 'GET', url: '/api/v1/app-secrets/secrets?appName=demo&env=dev' }));
    expect(masked.secrets[0].secretValue).to.equal('********');
    const revealed = asData(await fastify.inject({ method: 'GET', url: '/api/v1/app-secrets/secrets?appName=demo&env=dev&viewSecretValue=true' }));
    expect(revealed.secrets[0].secretValue).to.equal('p@ss');
    const { models } = fastify.appSecrets;
    const row = await models.appSecret.findOne({ where: { appName: 'demo', env: 'dev', secretKey: 'DB_PASSWORD' } });
    expect(row.ciphertext).to.not.include('p@ss');
  });

  it('版本历史 + 回滚：v2 回滚到 v1 后明文恢复', async () => {
    const update = value => fastify.inject({
      method: 'POST',
      url: '/api/v1/app-secrets/secrets',
      payload: { appName: 'demo', env: 'dev', secrets: [{ secretKey: 'K', secretValue: value }] }
    });
    await update('v1');
    await update('v2');
    const versions = asData(await fastify.inject({ method: 'GET', url: '/api/v1/app-secrets/secrets/K/versions?appName=demo&env=dev' }));
    expect(versions.map(item => item.version)).to.include(1);
    await fastify.inject({ method: 'POST', url: '/api/v1/app-secrets/secrets/K/rollback?appName=demo&env=dev', payload: { version: 1 } });
    const result = asData(await fastify.inject({ method: 'GET', url: '/api/v1/app-secrets/secrets?appName=demo&env=dev&viewSecretValue=true' }));
    expect(result.secrets[0].secretValue).to.equal('v1');
    expect(result.secrets[0].version).to.equal(3);
  });

  it('环境继承：prod 未覆盖的键从 dev 继承', async () => {
    await fastify.appSecrets.services.secrets.setSecrets({
      appName: 'demo',
      env: 'dev',
      secrets: [{ secretKey: 'BASE', secretValue: 'from-dev' }, { secretKey: 'OVERRIDE', secretValue: 'dev-value' }]
    });
    await fastify.appSecrets.models.appEnvProfile.create({ appName: 'demo', env: 'prod', inheritFrom: 'dev' });
    await fastify.appSecrets.services.secrets.setSecrets({
      appName: 'demo',
      env: 'prod',
      secrets: [{ secretKey: 'OVERRIDE', secretValue: 'prod-value' }]
    });
    const resolved = await fastify.appSecrets.services.secrets.resolveForApp({ appName: 'demo', env: 'prod' });
    expect(resolved).to.deep.equal({ BASE: 'from-dev', OVERRIDE: 'prod-value' });
  });

  it('密钥引用展开：${BASE}_suffix', async () => {
    await fastify.appSecrets.services.secrets.setSecrets({
      appName: 'demo',
      env: 'dev',
      secrets: [{ secretKey: 'BASE', secretValue: 'abc' }, { secretKey: 'REF', secretValue: '${BASE}-suffix' }]
    });
    const resolved = await fastify.appSecrets.services.secrets.resolveForApp({ appName: 'demo', env: 'dev' });
    expect(resolved.REF).to.equal('abc-suffix');
  });
});
