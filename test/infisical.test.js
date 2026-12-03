const { expect } = require('chai');
const Fastify = require('fastify');
const crypto = require('node:crypto');

/** 本地模拟 Infisical API（按官方文档核实的端点/参数） */
const createUpstream = async () => {
  const app = Fastify({ logger: false });
  const store = new Map();
  const authCalls = [];
  let rejectTokenOnce = false;

  const authKey = (projectId, env, secretKey) => `${projectId}:${env}:${secretKey}`;
  const authorized = (request, reply) => {
    if (rejectTokenOnce) {
      rejectTokenOnce = false;
      reply.code(401).send({ message: 'token expired' });
      return false;
    }
    if (request.headers.authorization !== 'Bearer test-token') {
      reply.code(401).send({ message: 'unauthorized' });
      return false;
    }
    return true;
  };
  const publicSecret = (record, view) => ({
    id: record.id,
    secretKey: record.secretKey,
    secretValue: view ? record.secretValue : undefined,
    secretValueHidden: !view,
    secretComment: record.secretComment,
    version: record.version,
    environment: record.environment,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt
  });

  app.post('/api/v1/auth/universal-auth/login', async (request, reply) => {
    authCalls.push(request.body);
    if (request.body.clientId !== 'machine-id' || request.body.clientSecret !== 'machine-secret') {
      return reply.code(401).send({ message: 'bad credentials' });
    }
    return { accessToken: 'test-token', expiresIn: 7200, tokenType: 'Bearer' };
  });

  app.get('/api/v4/secrets', async (request, reply) => {
    if (!authorized(request, reply)) return reply;
    const { projectId, environment, viewSecretValue } = request.query;
    const view = viewSecretValue === 'true';
    const secrets = [...store.entries()]
      .filter(([key]) => key.startsWith(`${projectId}:${environment}:`))
      .map(([, record]) => publicSecret(record, view))
      .sort((a, b) => a.secretKey.localeCompare(b.secretKey));
    return { secrets, imports: [] };
  });

  app.post('/api/v4/secrets/:secretName', async (request, reply) => {
    if (!authorized(request, reply)) return reply;
    const { projectId, environment, secretValue, secretComment } = request.body;
    const key = authKey(projectId, environment, request.params.secretName);
    if (store.has(key)) {
      return reply.code(409).send({ message: 'secret already exists' });
    }
    const now = new Date().toISOString();
    const record = {
      id: crypto.randomUUID(),
      secretKey: request.params.secretName,
      environment,
      secretValue,
      secretComment: secretComment || '',
      version: 1,
      createdAt: now,
      updatedAt: now,
      history: new Map([[1, secretValue]])
    };
    store.set(key, record);
    return { secret: publicSecret(record, true) };
  });

  app.patch('/api/v4/secrets/:secretName', async (request, reply) => {
    if (!authorized(request, reply)) return reply;
    const { projectId, environment, secretValue, secretComment } = request.body;
    const key = authKey(projectId, environment, request.params.secretName);
    const record = store.get(key);
    if (!record) {
      return reply.code(404).send({ message: 'not found' });
    }
    record.secretValue = secretValue;
    if (secretComment !== undefined) record.secretComment = secretComment;
    record.version += 1;
    record.updatedAt = new Date().toISOString();
    record.history.set(record.version, secretValue);
    return { secret: publicSecret(record, true) };
  });

  app.get('/api/v4/secrets/:secretName', async (request, reply) => {
    if (!authorized(request, reply)) return reply;
    const { projectId, environment, version, viewSecretValue } = request.query;
    const record = store.get(authKey(projectId, environment, request.params.secretName));
    if (!record) {
      return reply.code(404).send({ message: 'not found' });
    }
    const value = version ? record.history.get(Number(version)) : record.secretValue;
    if (value == null) {
      return reply.code(404).send({ message: 'version not found' });
    }
    return { secret: publicSecret({ ...record, secretValue: value }, viewSecretValue === 'true') };
  });

  app.delete('/api/v4/secrets/:secretName', async (request, reply) => {
    if (!authorized(request, reply)) return reply;
    const { projectId, environment } = request.body;
    const key = authKey(projectId, environment, request.params.secretName);
    const record = store.get(key);
    if (!record) {
      return reply.code(404).send({ message: 'not found' });
    }
    store.delete(key);
    return { secret: publicSecret(record, false) };
  });

  await app.listen({ port: 0, host: '127.0.0.1' });
  return {
    app,
    siteUrl: `http://127.0.0.1:${app.server.address().port}`,
    authCalls,
    store,
    expireTokenOnce: () => { rejectTokenOnce = true; },
    close: () => app.close()
  };
};

describe('fastify-app-secrets / infisical backend', function () {
  this.timeout(30000);
  let upstream;
  let fastify;
  let secrets;

  beforeEach(async () => {
    upstream = await createUpstream();
    fastify = Fastify({ logger: false });
    // 刻意不注册 fastify-sequelize、不传 cmk：infisical 模式不应依赖本地存储
    await fastify.register(require('..'), {
      backend: 'infisical',
      enableController: true,
      infisical: {
        siteUrl: upstream.siteUrl,
        clientId: 'machine-id',
        clientSecret: 'machine-secret',
        projectId: 'proj-1',
        envMap: { staging: 'stage' },
        envInherit: { prod: ['dev', 'prod'] },
        cacheTtl: 0
      }
    });
    await fastify.ready();
    secrets = fastify.appSecrets.services.secrets;
  });

  afterEach(async () => {
    await fastify.close();
    await upstream.close();
  });

  const asData = res => res.json().data;

  it('无需 sequelize / cmk 即可加载，backend 标记为 infisical', async () => {
    expect(secrets.backend).to.equal('infisical');
    expect(fastify.appSecrets.models).to.deep.equal({});
  });

  it('写入走 Infisical API：列表默认掩码，viewSecretValue 返回明文', async () => {
    await fastify.inject({
      method: 'POST',
      url: '/api/v1/app-secrets/secrets',
      payload: {
        appName: 'demo',
        env: 'dev',
        secrets: [{ secretKey: 'DB_PASSWORD', secretValue: 'p@ss', secretComment: 'db' }]
      }
    });
    const masked = asData(await fastify.inject({ method: 'GET', url: '/api/v1/app-secrets/secrets?appName=demo&env=dev' }));
    expect(masked.secrets[0].secretValue).to.equal('********');
    const revealed = asData(await fastify.inject({ method: 'GET', url: '/api/v1/app-secrets/secrets?appName=demo&env=dev&viewSecretValue=true' }));
    expect(revealed.secrets[0].secretValue).to.equal('p@ss');
    expect([...upstream.store.values()][0].secretValue).to.equal('p@ss');
  });

  it('环境映射 + 继承 + 引用展开：prod 继承 dev 并覆盖', async () => {
    await secrets.setSecrets({
      appName: 'demo',
      env: 'dev',
      secrets: [
        { secretKey: 'BASE', secretValue: 'abc' },
        { secretKey: 'REF', secretValue: '${BASE}-suffix' }
      ]
    });
    await secrets.setSecret({ appName: 'demo', env: 'prod', secretKey: 'BASE', secretValue: 'prod-value' });
    expect(await secrets.resolveForApp({ appName: 'demo', env: 'prod' })).to.deep.equal({
      BASE: 'prod-value',
      REF: 'prod-value-suffix'
    });
    const stage = await secrets.listSecrets({ appName: 'demo', env: 'staging', viewSecretValue: true });
    expect(stage.secrets).to.have.length(0);
    expect(upstream.authCalls).to.have.length(1);
  });

  it('版本回滚：读取目标版本值后 PATCH 回写，产生新版本', async () => {
    await secrets.setSecret({ appName: 'demo', env: 'dev', secretKey: 'K', secretValue: 'v1' });
    await secrets.setSecret({ appName: 'demo', env: 'dev', secretKey: 'K', secretValue: 'v2' });
    const versions = await secrets.getSecretVersions({ appName: 'demo', env: 'dev', secretKey: 'K' });
    expect(versions[0].version).to.equal(2);
    const rolled = await secrets.rollbackSecret({ appName: 'demo', env: 'dev', secretKey: 'K', version: 1 });
    expect(rolled.version).to.equal(3);
    const resolved = await secrets.resolveForApp({ appName: 'demo', env: 'dev' });
    expect(resolved.K).to.equal('v1');
  });

  it('token 过期时自动刷新一次并重试', async () => {
    await secrets.setSecret({ appName: 'demo', env: 'dev', secretKey: 'K', secretValue: 'v1' });
    upstream.expireTokenOnce();
    const listed = await secrets.listSecrets({ appName: 'demo', env: 'dev', viewSecretValue: true });
    expect(listed.secrets[0].secretValue).to.equal('v1');
    expect(upstream.authCalls).to.have.length(2);
  });

  it('缺少 clientId / clientSecret 时启动报错', async () => {
    const broken = Fastify({ logger: false });
    let error = null;
    try {
      await broken.register(require('..'), {
        backend: 'infisical',
        enableController: false,
        infisical: { siteUrl: upstream.siteUrl, clientId: '', clientSecret: '', projectId: 'proj-1' }
      });
      await broken.ready();
    } catch (err) {
      error = err;
    }
    await broken.close();
    expect(error).to.be.instanceOf(Error);
    expect(error.message).to.include('clientId');
  });
});
