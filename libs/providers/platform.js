/**
 * 自建平台密钥源：Sequelize + 信封加密（AES-256-GCM）
 * 与 infisical provider 实现同一组接口，由 services/secrets.js 统一代理。
 */

const SECRET_MASK = '********';

module.exports = ({ models, crypto, cmk }) => {
  const toCipherFields = (encrypted, { secretComment = null, actor = null } = {}) => ({
    ciphertext: encrypted.ciphertext,
    iv: encrypted.iv,
    authTag: encrypted.authTag,
    encryptedDek: encrypted.encryptedDek,
    dekIv: encrypted.dekIv,
    dekAuthTag: encrypted.dekAuthTag,
    secretComment,
    actor
  });

  const createVersion = async (row, action, actor) => {
    await models.appSecretVersion.create({
      appName: row.appName,
      env: row.env,
      secretKey: row.secretKey,
      version: row.version,
      ciphertext: row.ciphertext,
      iv: row.iv,
      authTag: row.authTag,
      encryptedDek: row.encryptedDek,
      dekIv: row.dekIv,
      dekAuthTag: row.dekAuthTag,
      secretComment: row.secretComment,
      actor: actor || row.actor,
      action
    });
  };

  const toPublicSecret = (row, { viewSecretValue = false } = {}) => {
    const json = typeof row.toJSON === 'function' ? row.toJSON() : row;
    return {
      id: json.id ? String(json.id) : null,
      appName: json.appName,
      environment: json.env,
      secretKey: json.secretKey,
      secretValue: viewSecretValue ? crypto.envelopeDecrypt(json, cmk) : SECRET_MASK,
      secretValueHidden: !viewSecretValue,
      secretComment: json.secretComment || null,
      version: json.version,
      actor: json.actor || null,
      createdAt: json.createdAt || null,
      updatedAt: json.updatedAt || null
    };
  };

  const setSecret = async ({ appName, env = 'dev', secretKey, secretValue, secretComment = null, actor = null } = {}) => {
    if (!appName || !secretKey || secretValue == null) {
      const err = new Error('appName、secretKey、secretValue 必填');
      err.statusCode = 400;
      throw err;
    }
    const existing = await models.appSecret.findOne({ where: { appName, env, secretKey } });
    const version = existing ? existing.version + 1 : 1;
    const encrypted = crypto.envelopeEncrypt({ value: String(secretValue), cmk, appName, env, secretKey });
    const fields = toCipherFields(encrypted, { secretComment, actor });

    const row = existing
      ? await existing.update({ ...fields, version })
      : await models.appSecret.create({ appName, env, secretKey, version, ...fields });

    await createVersion(row, 'set', actor);
    return toPublicSecret(row, { viewSecretValue: false });
  };

  const setSecrets = async ({ appName, env = 'dev', secrets = [], actor = null } = {}) => {
    const transaction = await models.appSecret.sequelize.transaction();
    const results = [];
    try {
      for (const item of secrets) {
        const existing = await models.appSecret.findOne({ where: { appName, env, secretKey: item.secretKey }, transaction });
        const version = existing ? existing.version + 1 : 1;
        const encrypted = crypto.envelopeEncrypt({
          value: String(item.secretValue),
          cmk,
          appName,
          env,
          secretKey: item.secretKey
        });
        const fields = toCipherFields(encrypted, { secretComment: item.secretComment || null, actor });
        const row = existing
          ? await existing.update({ ...fields, version }, { transaction })
          : await models.appSecret.create({ appName, env, secretKey: item.secretKey, version, ...fields }, { transaction });
        await models.appSecretVersion.create({
          appName,
          env,
          secretKey: item.secretKey,
          version,
          ciphertext: row.ciphertext,
          iv: row.iv,
          authTag: row.authTag,
          encryptedDek: row.encryptedDek,
          dekIv: row.dekIv,
          dekAuthTag: row.dekAuthTag,
          secretComment: row.secretComment,
          actor,
          action: 'set'
        }, { transaction });
        results.push(toPublicSecret(row, { viewSecretValue: false }));
      }
      await transaction.commit();
    } catch (err) {
      await transaction.rollback();
      throw err;
    }
    return results;
  };

  /** 对齐 Infisical GET /api/v4/secrets 的响应结构 */
  const listSecrets = async ({ appName, env = 'dev', viewSecretValue = false, expandSecretReferences = false, secretPath = '/' } = {}) => {
    const rows = await models.appSecret.findAll({ where: { appName, env }, order: [['secretKey', 'ASC']] });
    let values = {};
    if (viewSecretValue || expandSecretReferences) {
      for (const row of rows) {
        values[row.secretKey] = crypto.envelopeDecrypt(row.toJSON(), cmk);
      }
    }
    if (expandSecretReferences) {
      values = crypto.expandReferences(values);
    }
    return {
      secrets: rows.map(row => ({
        id: row.id ? String(row.id) : null,
        appName,
        environment: env,
        secretPath,
        version: row.version,
        secretKey: row.secretKey,
        secretValue: viewSecretValue ? values[row.secretKey] : SECRET_MASK,
        secretValueHidden: !viewSecretValue,
        secretComment: row.secretComment || null,
        actor: row.actor || null,
        createdAt: row.createdAt || null,
        updatedAt: row.updatedAt || null
      })),
      imports: []
    };
  };

  /** 按环境继承链解析最终 env：base 优先，子环境覆盖 */
  const resolveForApp = async ({ appName, env = 'dev', expandReferences = true } = {}) => {
    const profiles = await models.appEnvProfile.findAll({ where: { appName } });
    const profileMap = new Map(profiles.map(item => [item.env, item.inheritFrom]));
    const chain = [];
    const visited = new Set();
    let current = env;
    while (current && !visited.has(current)) {
      visited.add(current);
      chain.unshift(current);
      current = profileMap.get(current) || null;
    }

    const resolved = {};
    for (const envName of chain) {
      const rows = await models.appSecret.findAll({ where: { appName, env: envName } });
      for (const row of rows) {
        resolved[row.secretKey] = crypto.envelopeDecrypt(row.toJSON(), cmk);
      }
    }
    return expandReferences ? crypto.expandReferences(resolved) : resolved;
  };

  const getSecretVersions = async ({ appName, env = 'dev', secretKey } = {}) => {
    const rows = await models.appSecretVersion.findAll({
      where: { appName, env, secretKey },
      order: [['version', 'DESC']]
    });
    return rows.map(row => ({
      id: String(row.id),
      version: row.version,
      action: row.action,
      actor: row.actor || null,
      secretComment: row.secretComment || null,
      createdAt: row.createdAt
    }));
  };

  /** 回滚到指定版本：把快照密文复制回主表，版本 +1 */
  const rollbackSecret = async ({ appName, env = 'dev', secretKey, version, actor = null } = {}) => {
    const snapshot = await models.appSecretVersion.findOne({ where: { appName, env, secretKey, version } });
    if (!snapshot) {
      const err = new Error(`版本 ${version} 不存在`);
      err.statusCode = 404;
      throw err;
    }
    const current = await models.appSecret.findOne({ where: { appName, env, secretKey } });
    const nextVersion = current ? current.version + 1 : 1;
    const fields = {
      ciphertext: snapshot.ciphertext,
      iv: snapshot.iv,
      authTag: snapshot.authTag,
      encryptedDek: snapshot.encryptedDek,
      dekIv: snapshot.dekIv,
      dekAuthTag: snapshot.dekAuthTag,
      secretComment: snapshot.secretComment,
      actor,
      version: nextVersion
    };
    const row = current
      ? await current.update(fields)
      : await models.appSecret.create({ appName, env, secretKey, ...fields });
    await createVersion(row, 'rollback', actor);
    return toPublicSecret(row, { viewSecretValue: false });
  };

  const deleteSecret = async ({ appName, env = 'dev', secretKey, actor = null } = {}) => {
    const row = await models.appSecret.findOne({ where: { appName, env, secretKey } });
    if (!row) {
      const err = new Error('密钥不存在');
      err.statusCode = 404;
      throw err;
    }
    await createVersion(row, 'delete', actor);
    await row.destroy();
    return { success: true };
  };

  return {
    backend: 'platform',
    setSecret,
    setSecrets,
    listSecrets,
    resolveForApp,
    getSecretVersions,
    rollbackSecret,
    deleteSecret,
    toPublicSecret
  };
};
