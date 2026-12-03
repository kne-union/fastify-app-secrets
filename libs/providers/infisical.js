/**
 * Infisical 密钥源：以机器身份（Universal Auth）读写外部 Infisical。
 * 与 platform provider 实现同一组接口，上层分发/审计/通知无需感知差异。
 *
 * 已核实的 Infisical API（2026-12）：
 *   POST /api/v1/auth/universal-auth/login  { clientId, clientSecret } -> { accessToken, expiresIn }
 *   GET  /api/v4/secrets?projectId&environment&secretPath&viewSecretValue&expandSecretReferences
 *   POST /api/v4/secrets/{secretName}       { projectId, environment, secretValue, secretPath, secretComment }
 *   PATCH /api/v4/secrets/{secretName}      同创建体（已存在时返回 409，走 PATCH）
 *   DELETE /api/v4/secrets/{secretName}     { projectId, environment, secretPath, type }
 *   GET  /api/v4/secrets/{secretName}?version=n  读取指定版本（用于回滚）
 */

const SECRET_MASK = '********';
const DEFAULT_SITE_URL = 'https://us.infisical.com';

const normalizeConfig = (options = {}) => {
  const cfg = Object.assign({}, options.infisical || {});
  cfg.siteUrl = (cfg.siteUrl || process.env.INFISICAL_SITE_URL || DEFAULT_SITE_URL).replace(/\/$/, '');
  cfg.clientId = cfg.clientId || process.env.INFISICAL_CLIENT_ID || process.env.INFISICAL_UNIVERSAL_AUTH_CLIENT_ID;
  cfg.clientSecret = cfg.clientSecret || process.env.INFISICAL_CLIENT_SECRET || process.env.INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET;
  cfg.projectId = cfg.projectId || process.env.INFISICAL_PROJECT_ID;
  cfg.projects = cfg.projects || {}; // appName -> projectId
  cfg.envMap = cfg.envMap || {}; // 平台环境 -> Infisical environment slug
  cfg.envInherit = cfg.envInherit || {}; // 环境 -> [base, ..., current]（base 优先，current 覆盖）
  cfg.secretPath = cfg.secretPath || '/';
  cfg.cacheTtl = cfg.cacheTtl == null ? 30 : Number(cfg.cacheTtl);
  cfg.timeout = cfg.timeout || 10000;
  cfg.tokenSkew = cfg.tokenSkew || 30;

  const missing = ['clientId', 'clientSecret'].filter(key => !cfg[key]);
  if (missing.length) {
    throw new Error(
      `[fastify-app-secrets] backend=infisical 缺少 ${missing.join('、')}：请在 options.infisical 或环境变量 INFISICAL_CLIENT_ID / INFISICAL_CLIENT_SECRET 中配置`
    );
  }
  return cfg;
};

module.exports = ({ crypto, options, logger }) => {
  const cfg = normalizeConfig(options);

  let accessToken = null;
  let tokenExpiresAt = 0;
  const cache = new Map();

  const getToken = async () => {
    if (accessToken && Date.now() < tokenExpiresAt) {
      return accessToken;
    }
    const response = await fetch(`${cfg.siteUrl}/api/v1/auth/universal-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: cfg.clientId, clientSecret: cfg.clientSecret }),
      signal: AbortSignal.timeout(cfg.timeout)
    });
    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      // 非 JSON 响应统一走下面的错误分支
    }
    if (!response.ok || !data.accessToken) {
      const err = new Error(`Infisical Universal Auth 失败：${data.message || response.statusText || response.status}`);
      err.statusCode = response.ok ? 500 : response.status;
      throw err;
    }
    accessToken = data.accessToken;
    tokenExpiresAt = Date.now() + Math.max(1, (data.expiresIn || 7200) - cfg.tokenSkew) * 1000;
    return accessToken;
  };

  /** 统一请求封装：401 自动刷新一次 token；非 2xx 抛带 statusCode 的错误 */
  const api = async (method, apiPath, { query = null, body = null, retry = true } = {}) => {
    const url = new URL(cfg.siteUrl + apiPath);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null) {
          url.searchParams.set(key, String(value));
        }
      }
    }
    const token = await getToken();
    const response = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json'
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(cfg.timeout)
    });
    if (response.status === 401 && retry) {
      if (logger && typeof logger.warn === 'function') {
        logger.warn('[fastify-app-secrets] Infisical token 失效，刷新后重试');
      }
      accessToken = null;
      tokenExpiresAt = 0;
      return api(method, apiPath, { query, body, retry: false });
    }
    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      // 保留空对象，由 status 决定成功与否
    }
    if (!response.ok) {
      const err = new Error(data.message || `Infisical API ${method} ${apiPath} 失败：${response.status}`);
      err.statusCode = response.status;
      err.response = data;
      throw err;
    }
    return { status: response.status, data };
  };

  const resolveProject = appName => cfg.projects[appName] || cfg.projectId || appName;
  const mapEnv = env => cfg.envMap[env] || env;
  const invalidate = (appName, env) => {
    for (const key of cache.keys()) {
      if (key.startsWith(`${appName}:${env}:`)) {
        cache.delete(key);
      }
    }
  };

  const normalizeSecret = (secret, { appName, env, secretPath = cfg.secretPath }) => ({
    id: secret?.id ? String(secret.id) : null,
    appName,
    environment: env,
    secretPath: secret?.secretPath || secretPath,
    version: secret?.version || 1,
    secretKey: secret?.secretKey,
    secretValue: secret?.secretValueHidden || secret?.secretValue == null ? SECRET_MASK : secret.secretValue,
    secretValueHidden: !!(secret?.secretValueHidden || secret?.secretValue == null),
    secretComment: secret?.secretComment || null,
    actor: secret?.actor?.name || secret?.actor?.actorId || null,
    createdAt: secret?.createdAt || null,
    updatedAt: secret?.updatedAt || null
  });

  const listSecretsCached = async ({ appName, env = 'dev', viewSecretValue = false, expandSecretReferences = false, secretPath = cfg.secretPath }) => {
    const key = `${appName}:${env}:${secretPath}:${viewSecretValue}:${expandSecretReferences}`;
    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.value;
    }
    const { data } = await api('GET', '/api/v4/secrets', {
      query: {
        projectId: resolveProject(appName),
        environment: mapEnv(env),
        secretPath,
        viewSecretValue: String(!!viewSecretValue),
        expandSecretReferences: String(!!expandSecretReferences),
        includeImports: 'false'
      }
    });
    const value = {
      secrets: (data.secrets || []).map(secret => normalizeSecret(secret, { appName, env, secretPath })),
      imports: data.imports || []
    };
    if (cfg.cacheTtl > 0) {
      cache.set(key, { value, expiresAt: Date.now() + cfg.cacheTtl * 1000 });
    }
    return value;
  };

  const listSecrets = async ({ appName, env = 'dev', viewSecretValue = false, expandSecretReferences = false, secretPath = cfg.secretPath } = {}) =>
    listSecretsCached({ appName, env, viewSecretValue, expandSecretReferences, secretPath });

  /** 按 envInherit 配置合并多个 Infisical 环境，再做 ${KEY} 引用展开 */
  const resolveForApp = async ({ appName, env = 'dev', expandReferences = true } = {}) => {
    const envs = cfg.envInherit[env] && cfg.envInherit[env].length ? cfg.envInherit[env] : [env];
    const resolved = {};
    for (const envName of envs) {
      const { secrets } = await listSecretsCached({ appName, env: envName, viewSecretValue: true });
      for (const secret of secrets) {
        if (secret.secretValue !== SECRET_MASK) {
          resolved[secret.secretKey] = secret.secretValue;
        }
      }
    }
    return expandReferences ? crypto.expandReferences(resolved) : resolved;
  };

  const writeSecret = async ({ appName, env = 'dev', secretKey, secretValue, secretComment = null }) => {
    const body = {
      projectId: resolveProject(appName),
      environment: mapEnv(env),
      secretPath: cfg.secretPath,
      secretValue: String(secretValue),
      secretComment: secretComment || ''
    };
    const apiPath = `/api/v4/secrets/${encodeURIComponent(secretKey)}`;
    let response;
    try {
      response = await api('POST', apiPath, { body });
    } catch (err) {
      if (err.statusCode !== 409) {
        throw err;
      }
      response = await api('PATCH', apiPath, { body });
    }
    invalidate(appName, env);
    return normalizeSecret(response.data.secret || {}, { appName, env });
  };

  const setSecret = async ({ appName, env = 'dev', secretKey, secretValue, secretComment = null, actor = null } = {}) => {
    if (!appName || !secretKey || secretValue == null) {
      const err = new Error('appName、secretKey、secretValue 必填');
      err.statusCode = 400;
      throw err;
    }
    return writeSecret({ appName, env, secretKey, secretValue, secretComment });
  };

  const setSecrets = async ({ appName, env = 'dev', secrets = [], actor = null } = {}) => {
    const results = [];
    for (const item of secrets) {
      results.push(await writeSecret({ appName, env, secretKey: item.secretKey, secretValue: item.secretValue, secretComment: item.secretComment }));
    }
    return results;
  };

  const getSecretVersions = async ({ appName, env = 'dev', secretKey } = {}) => {
    const { data } = await api('GET', `/api/v4/secrets/${encodeURIComponent(secretKey)}`, {
      query: {
        projectId: resolveProject(appName),
        environment: mapEnv(env),
        secretPath: cfg.secretPath,
        viewSecretValue: 'false'
      }
    });
    const secret = data.secret;
    if (!secret) {
      return [];
    }
    return [{
      id: String(secret.id || ''),
      version: secret.version || 1,
      action: 'current',
      actor: secret.actor?.name || secret.actor?.actorId || null,
      secretComment: secret.secretComment || null,
      createdAt: secret.createdAt || null,
      note: 'Infisical 完整版本历史请在控制台查看'
    }];
  };

  /** 读取目标版本的值再 PATCH 回当前值：Infisical 回滚语义同样是"新增一个版本" */
  const rollbackSecret = async ({ appName, env = 'dev', secretKey, version, actor = null } = {}) => {
    const { data } = await api('GET', `/api/v4/secrets/${encodeURIComponent(secretKey)}`, {
      query: {
        projectId: resolveProject(appName),
        environment: mapEnv(env),
        secretPath: cfg.secretPath,
        version,
        viewSecretValue: 'true',
        expandSecretReferences: 'false'
      }
    });
    const value = data.secret?.secretValue;
    if (value == null) {
      const err = new Error(`版本 ${version} 不存在或不可读`);
      err.statusCode = 404;
      throw err;
    }
    return writeSecret({
      appName,
      env,
      secretKey,
      secretValue: value,
      secretComment: data.secret.secretComment
    });
  };

  const deleteSecret = async ({ appName, env = 'dev', secretKey, actor = null } = {}) => {
    await api('DELETE', `/api/v4/secrets/${encodeURIComponent(secretKey)}`, {
      body: {
        projectId: resolveProject(appName),
        environment: mapEnv(env),
        secretPath: cfg.secretPath,
        type: 'shared'
      }
    });
    invalidate(appName, env);
    return { success: true };
  };

  const toPublicSecret = secret => normalizeSecret(secret, { appName: secret?.appName || '', env: secret?.environment || 'dev' });

  return {
    backend: 'infisical',
    setSecret,
    setSecrets,
    listSecrets,
    resolveForApp,
    getSecretVersions,
    rollbackSecret,
    deleteSecret,
    toPublicSecret,
    /** 供宿主排查：清除 token 与读取缓存 */
    clearCache: () => {
      accessToken = null;
      tokenExpiresAt = 0;
      cache.clear();
    }
  };
};

module.exports.normalizeConfig = normalizeConfig;
