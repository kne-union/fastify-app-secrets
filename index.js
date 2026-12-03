const fp = require('fastify-plugin');
const path = require('node:path');

module.exports = fp(
  async (fastify, options) => {
    options = Object.assign(
      {},
      {
        dbTableNamePrefix: 't_app_secrets_',
        name: 'appSecrets',
        prefix: '/api/v1/app-secrets',
        /**
         * 密钥源：
         * - platform：自建平台存储（Sequelize + 信封加密，需 cmk）
         * - infisical：外部 Infisical（Universal Auth，无需 cmk / 数据库）
         */
        backend: 'platform',
        infisical: {},
        /** 审计 / 通知插件挂载的 namespace（默认对应本套插件的 name） */
        auditNamespace: 'appEnvAudit',
        notifyNamespace: 'appEnvNotify',
        /** 主密钥：32 字节 Buffer / base64 / hex，或由 APP_SECRETS_CMK 环境变量提供（仅 platform 模式） */
        cmk: null,
        /** 是否注册管理端密钥 CRUD 路由（宿主已有权限体系时传入 createAuthenticate） */
        enableController: true,
        createAuthenticate: () => []
      },
      options
    );

    if (!['platform', 'infisical'].includes(options.backend)) {
      throw new Error(`[fastify-app-secrets] backend 必须为 platform 或 infisical，收到 ${options.backend}`);
    }
    if (options.backend === 'platform' && !fastify.sequelize) {
      throw new Error('[fastify-app-secrets] backend=platform 需要先注册 @kne/fastify-sequelize');
    }

    const controllersDir = options.enableController === false
      ? path.resolve(__dirname, './libs/controllers/_disabled')
      : path.resolve(__dirname, './libs/controllers');

    const models = options.backend === 'platform'
      ? await fastify.sequelize.addModels(path.resolve(__dirname, './libs/models'), {
        prefix: options.dbTableNamePrefix
      })
      : {};

    fastify.register(require('@kne/fastify-namespace'), {
      options,
      name: options.name,
      modules: [
        ['controllers', controllersDir],
        ['models', models],
        ['services', path.resolve(__dirname, './libs/services')]
      ]
    });
  },
  { name: 'fastify-app-secrets' }
);
