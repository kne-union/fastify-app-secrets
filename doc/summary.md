### 项目概述

`@kne/fastify-app-secrets` 是应用中心的密钥服务插件，把「密钥存哪里」抽象成可插拔后端：同一套 `services.secrets` 接口既能走自建平台的加密存储，也能直接对接 Infisical，上层的环境变量分发、审计与变更通知无需感知差异。

### 核心特性

- **双后端**：`platform`（Sequelize + AES-256-GCM 信封加密，密钥不明文落库）与 `infisical`（Universal Auth 机器身份调用 Infisical v4 API）。
- **环境维度**：平台模式用 `appEnvProfile` 定义继承关系；Infisical 模式用 `envMap` 映射环境 slug、`envInherit` 声明多环境合并顺序。
- **版本与回滚**：每次写入产生版本快照；回滚产生新版本，不破坏历史。
- **密钥引用**：`${KEY}` 形式跨密钥引用，带循环与缺失检测。
- **统一治理**：写操作统一触发 `fastify-app-env-audit` 审计与 `fastify-app-env-notify` 变更通知，审计详情带 `backend` 字段。

### platform 模式

```javascript
await fastify.register(require('@kne/fastify-sequelize'), {
  db: { dialect: 'sqlite', storage: './data.sqlite' }
});
await fastify.register(require('@kne/fastify-app-secrets'), {
  backend: 'platform',
  cmk: process.env.APP_SECRETS_CMK        // 32 字节 hex / base64 / Buffer
});

const { secrets } = fastify.appSecrets.services;
await secrets.setSecret({ appName: 'demo', env: 'prod', secretKey: 'DB_PASSWORD', secretValue: 'xxx' });
const env = await secrets.resolveForApp({ appName: 'demo', env: 'prod' });
```

密钥以独立 DEK 加密后入库，AAD 绑定 `appName:env:secretKey`，密文不能跨上下文重放。

### infisical 模式

```javascript
await fastify.register(require('@kne/fastify-app-secrets'), {
  backend: 'infisical',
  infisical: {
    siteUrl: 'https://us.infisical.com',
    clientId: process.env.INFISICAL_CLIENT_ID,
    clientSecret: process.env.INFISICAL_CLIENT_SECRET,
    projectId: process.env.INFISICAL_PROJECT_ID,
    envMap: { staging: 'stage' },
    envInherit: { prod: ['dev', 'staging', 'prod'] },
    cacheTtl: 30
  }
});
```

该模式不需要 Sequelize 与 CMK；token 自动缓存并在 401 时刷新一次；写入走 `POST /api/v4/secrets/{name}`，已存在时转 `PATCH`。

### 使用场景

1. 宿主平台给子应用分发密钥：与 `@kne/fastify-app-env-distribution` 配套，子应用按 env + scope 拉取。
2. 平台自建密钥中心：本地加密存储、版本回滚、环境继承，避免 `.env` 落盘。
3. 平滑迁移到 Infisical：只切换 `backend`，管理端与分发链路不变。
