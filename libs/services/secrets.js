const fp = require('fastify-plugin');
const cryptoUtil = require('../utils/crypto');
const createProvider = require('../providers');

/**
 * 统一密钥服务门面：
 * - 密钥源由 options.backend 决定（platform / infisical），上层只依赖这一组接口
 * - 写操作统一触发审计与变更通知，两个 provider 行为一致
 */

module.exports = fp(async (fastify, options) => {
  const namespace = fastify[options.name];
  const backend = options.backend || 'platform';
  const cmk = backend === 'platform' ? cryptoUtil.resolveCmk(options.cmk) : null;

  const provider = createProvider({
    backend,
    models: namespace.models,
    crypto: cryptoUtil,
    cmk,
    options,
    logger: fastify.log
  });

  const emitAudit = async entry => {
    const auditNs = options.auditNamespace || 'appEnvAudit';
    const audit = fastify[auditNs]?.services?.audit;
    if (audit && typeof audit.record === 'function') {
      await audit.record({ ...entry, details: { ...(entry.details || {}), backend } });
    }
  };

  const emitNotify = async payload => {
    const notifyNs = options.notifyNamespace || 'appEnvNotify';
    const notify = fastify[notifyNs]?.services?.notify;
    if (notify && typeof notify.publish === 'function') {
      await notify.publish({ ...payload, backend });
    }
  };

  /** 包装写操作：结果不变，只补审计与通知 */
  const withWriteEffects = (method, buildEntry) => async args => {
    const result = await provider[method](args);
    const { appName, env = 'dev', secretKey, actor = null } = args || {};
    const entry = buildEntry({ appName, env, secretKey, actor, result, args });
    await emitAudit(entry);
    await emitNotify({ appName, env, secretKey, version: result?.version, action: method });
    return result;
  };

  const setSecret = withWriteEffects('setSecret', ({ appName, env, secretKey, actor, result }) => ({
    action: 'secret:set', appName, env, key: secretKey, actor, version: result?.version
  }));

  const setSecrets = withWriteEffects('setSecrets', ({ appName, env, actor, result }) => ({
    action: 'secret:set-batch', appName, env, actor, count: Array.isArray(result) ? result.length : 0
  }));

  const rollbackSecret = withWriteEffects('rollbackSecret', ({ appName, env, secretKey, actor, args, result }) => ({
    action: 'secret:rollback', appName, env, key: secretKey, actor,
    fromVersion: args.version, version: result?.version
  }));

  const deleteSecret = withWriteEffects('deleteSecret', ({ appName, env, secretKey, actor }) => ({
    action: 'secret:delete', appName, env, key: secretKey, actor
  }));

  /** 供 env-distribution 调用：按 scope 过滤后返回明文 env（两种后端共用） */
  const resolveEnvForToken = async ({ appName, env = 'dev', scopes = [] } = {}) => {
    if (!Array.isArray(scopes) || !scopes.includes(`app:${appName}:env:${env}:read`)) {
      const err = new Error(`无权读取 ${appName}/${env} 的环境变量`);
      err.statusCode = 403;
      throw err;
    }
    return provider.resolveForApp({ appName, env });
  };

  Object.assign(namespace.services, {
    secrets: {
      backend,
      setSecret,
      setSecrets,
      listSecrets: provider.listSecrets,
      resolveForApp: provider.resolveForApp,
      resolveEnvForToken,
      getSecretVersions: provider.getSecretVersions,
      rollbackSecret,
      deleteSecret,
      toPublicSecret: provider.toPublicSecret,
      clearCache: provider.clearCache || (() => {})
    }
  });
});
