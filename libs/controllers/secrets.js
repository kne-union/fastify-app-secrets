const fp = require('fastify-plugin');
const { success, obj, secret, secretList, version, bool } = require('../schema/response');

const str = description => ({ type: 'string', description });

module.exports = fp(async (fastify, options) => {
  const { services } = fastify[options.name];
  const prefix = options.prefix || '/api/v1/app-secrets';
  const auth = typeof options.createAuthenticate === 'function' ? options.createAuthenticate() : [];

  fastify.get(
    `${prefix}/secrets`,
    {
      onRequest: auth,
      schema: {
        tags: ['应用中心-密钥管理'],
        summary: '列出应用密钥（参考 Infisical GET /api/v4/secrets）',
        description: '密钥值默认掩码；viewSecretValue=true 时返回明文（需管理权限）。密钥来源由插件 backend 决定。',
        query: {
          type: 'object',
          required: ['appName'],
          properties: {
            appName: str('应用 name'),
            env: { type: 'string', description: '环境 slug，默认 dev' },
            viewSecretValue: { type: 'boolean', description: '是否返回明文，默认 false' },
            expandSecretReferences: { type: 'boolean', description: '是否展开 ${KEY} 引用' }
          }
        },
        response: success('密钥列表，密钥值默认掩码', obj('响应', { data: secretList }))
      }
    },
    async request => {
      const { appName, env, viewSecretValue, expandSecretReferences } = request.query;
      return {
        data: await services.secrets.listSecrets({
          appName,
          env: env || 'dev',
          viewSecretValue: !!viewSecretValue,
          expandSecretReferences: !!expandSecretReferences
        })
      };
    }
  );

  fastify.post(
    `${prefix}/secrets`,
    {
      onRequest: auth,
      schema: {
        tags: ['应用中心-密钥管理'],
        summary: '批量设置应用密钥',
        description: '每条密钥写入后版本号 +1，并触发审计日志与变更通知',
        body: {
          type: 'object',
          required: ['appName', 'secrets'],
          properties: {
            appName: str('应用 name'),
            env: str('环境 slug，默认 dev'),
            secrets: {
              type: 'array',
              description: '待写入的密钥列表',
              items: {
                type: 'object',
                description: '单条密钥',
                required: ['secretKey', 'secretValue'],
                properties: {
                  secretKey: str('密钥名'),
                  secretValue: str('密钥值'),
                  secretComment: str('说明')
                }
              }
            }
          }
        },
        response: success('批量写入结果', obj('响应', {
          data: { type: 'array', description: '逐条写入结果', items: secret }
        }))
      }
    },
    async request => {
      const { appName, env, secrets } = request.body;
      const actor = request.userInfo?.username || request.userInfo?.id || null;
      return { data: await services.secrets.setSecrets({ appName, env: env || 'dev', secrets, actor }) };
    }
  );

  fastify.get(
    `${prefix}/secrets/:secretKey/versions`,
    {
      onRequest: auth,
      schema: {
        tags: ['应用中心-密钥管理'],
        summary: '查看密钥版本历史',
        description: 'platform 后端返回完整版本历史；infisical 后端仅返回当前版本，完整历史需在 Infisical 控制台查看',
        query: {
          type: 'object',
          required: ['appName'],
          properties: { appName: str('应用 name'), env: str('环境 slug') }
        },
        params: {
          type: 'object',
          required: ['secretKey'],
          properties: { secretKey: str('密钥名') }
        },
        response: success('版本列表，按版本号倒序', obj('响应', {
          data: { type: 'array', description: '版本列表', items: version }
        }))
      }
    },
    async request => ({
      data: await services.secrets.getSecretVersions({
        appName: request.query.appName,
        env: request.query.env || 'dev',
        secretKey: request.params.secretKey
      })
    })
  );

  fastify.post(
    `${prefix}/secrets/:secretKey/rollback`,
    {
      onRequest: auth,
      schema: {
        tags: ['应用中心-密钥管理'],
        summary: '回滚密钥到指定版本',
        description: '回滚会产生一个新版本，而不是删除后续版本；infisical 后端通过读取目标版本再写回实现',
        query: {
          type: 'object',
          required: ['appName'],
          properties: { appName: str('应用 name'), env: str('环境 slug') }
        },
        params: { type: 'object', required: ['secretKey'], properties: { secretKey: str('密钥名') } },
        body: {
          type: 'object',
          required: ['version'],
          properties: { version: { type: 'integer', description: '目标版本号' } }
        },
        response: success('回滚结果，返回新版本密钥', obj('响应', { data: secret }))
      }
    },
    async request => ({
      data: await services.secrets.rollbackSecret({
        appName: request.query.appName,
        env: request.query.env || 'dev',
        secretKey: request.params.secretKey,
        version: request.body.version,
        actor: request.userInfo?.username || request.userInfo?.id || null
      })
    })
  );

  fastify.delete(
    `${prefix}/secrets/:secretKey`,
    {
      onRequest: auth,
      schema: {
        tags: ['应用中心-密钥管理'],
        summary: '删除密钥（写 delete 版本快照后移除）',
        description: '删除后仍保留版本快照，platform 后端可回滚恢复',
        query: {
          type: 'object',
          required: ['appName'],
          properties: { appName: str('应用 name'), env: str('环境 slug') }
        },
        params: { type: 'object', required: ['secretKey'], properties: { secretKey: str('密钥名') } },
        response: success('删除结果', obj('响应', {
          data: obj('删除状态', { success: bool('是否删除成功') })
        }))
      }
    },
    async request => ({
      data: await services.secrets.deleteSecret({
        appName: request.query.appName,
        env: request.query.env || 'dev',
        secretKey: request.params.secretKey,
        actor: request.userInfo?.username || request.userInfo?.id || null
      })
    })
  );
});
