# fastify-app-secrets

### 描述

应用中心密钥服务插件：双后端（自建加密存储 / Infisical），环境继承、版本回滚、审计与变更通知

### 安装

```shell
npm i --save @kne/fastify-app-secrets
```

### 概述

#### 项目概述

`@kne/fastify-app-secrets` 是应用中心的密钥服务插件，把「密钥存哪里」抽象成可插拔后端：同一套 `services.secrets` 接口既能走自建平台的加密存储，也能直接对接 Infisical，上层的环境变量分发、审计与变更通知无需感知差异。

#### 核心特性

- **双后端**：`platform`（Sequelize + AES-256-GCM 信封加密，密钥不明文落库）与 `infisical`（Universal Auth 机器身份调用 Infisical v4 API）。
- **环境维度**：平台模式用 `appEnvProfile` 定义继承关系；Infisical 模式用 `envMap` 映射环境 slug、`envInherit` 声明多环境合并顺序。
- **版本与回滚**：每次写入产生版本快照；回滚产生新版本，不破坏历史。
- **密钥引用**：`${KEY}` 形式跨密钥引用，带循环与缺失检测。
- **统一治理**：写操作统一触发 `fastify-app-env-audit` 审计与 `fastify-app-env-notify` 变更通知，审计详情带 `backend` 字段。

#### platform 模式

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

#### infisical 模式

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

#### 使用场景

1. 宿主平台给子应用分发密钥：与 `@kne/fastify-app-env-distribution` 配套，子应用按 env + scope 拉取。
2. 平台自建密钥中心：本地加密存储、版本回滚、环境继承，避免 `.env` 落盘。
3. 平滑迁移到 Infisical：只切换 `backend`，管理端与分发链路不变。


### 示例

### API

#### 配置项

| 属性名 | 类型 | 必填 | 默认值 | 说明 |
|--------|------|------|--------|------|
| `name` | string | 否 | `'appSecrets'` | 命名空间，挂载为 `fastify[name]` |
| `prefix` | string | 否 | `'/api/v1/app-secrets'` | 管理 API 前缀 |
| `dbTableNamePrefix` | string | 否 | `'t_app_secrets_'` | Sequelize 表名前缀（仅 platform 模式） |
| `backend` | string | 否 | `'platform'` | 密钥源：`platform`（自建加密存储）或 `infisical`（外部 Infisical） |
| `cmk` | Buffer / string | platform 必填 | `null` | 主密钥，32 字节 Buffer / hex / base64；也可用 `APP_SECRETS_CMK` |
| `infisical` | object | infisical 必填 | `{}` | 见下方「Infisical 配置」 |
| `enableController` | boolean | 否 | `true` | 是否注册管理端 HTTP 路由；宿主自建管理界面时设 `false` |
| `createAuthenticate` | function | 否 | `() => []` | 返回管理路由的 `onRequest` 钩子数组 |
| `auditNamespace` | string | 否 | `'appEnvAudit'` | 审计插件挂载的 namespace |
| `notifyNamespace` | string | 否 | `'appEnvNotify'` | 变更通知插件挂载的 namespace |

##### Infisical 配置（`options.infisical`）

| 属性名 | 类型 | 默认值 | 说明 |
|--------|------|--------|------|
| `siteUrl` | string | `'https://us.infisical.com'` | 实例地址，可用 `INFISICAL_SITE_URL` |
| `clientId` | string | — | Universal Auth 机器身份 ID，可用 `INFISICAL_CLIENT_ID` |
| `clientSecret` | string | — | Universal Auth 机器身份密钥，可用 `INFISICAL_CLIENT_SECRET` |
| `projectId` | string | — | 默认 Infisical 项目 ID，可用 `INFISICAL_PROJECT_ID` |
| `projects` | object | `{}` | `appName → projectId` 映射，优先于 `projectId` |
| `envMap` | object | `{}` | 平台环境 → Infisical environment slug |
| `envInherit` | object | `{}` | 环境 → `[base, ..., current]`，base 优先，current 覆盖 |
| `secretPath` | string | `'/'` | Infisical secret path |
| `cacheTtl` | number | `30` | 读取缓存秒数，`0` 关闭 |
| `timeout` | number | `10000` | 单次 HTTP 超时（毫秒） |
| `tokenSkew` | number | `30` | token 提前刷新秒数 |

#### 插件接口

`fastify.appSecrets.services.secrets`：

| 方法 | 说明 |
|------|------|
| `setSecret({ appName, env, secretKey, secretValue, secretComment, actor })` | 写入单条密钥，版本 +1，触发审计与通知 |
| `setSecrets({ appName, env, secrets, actor })` | 批量写入（platform 模式为单事务） |
| `listSecrets({ appName, env, viewSecretValue, expandSecretReferences, secretPath })` | 列出密钥，结构对齐 Infisical `GET /api/v4/secrets` |
| `resolveForApp({ appName, env, expandReferences })` | 按继承链解析并返回 `{ key: value }` 明文映射 |
| `resolveEnvForToken({ appName, env, scopes })` | 校验 scope 后调用 `resolveForApp`，供分发插件使用 |
| `getSecretVersions({ appName, env, secretKey })` | platform 返回完整版本；infisical 仅返回当前版本 |
| `rollbackSecret({ appName, env, secretKey, version, actor })` | 回滚到指定版本，产生新版本 |
| `deleteSecret({ appName, env, secretKey, actor })` | 删除密钥 |
| `toPublicSecret(record, options)` | 转为对外结构，默认掩码 |
| `clearCache()` | 清除 Infisical token 与读取缓存；platform 为空操作 |
| `backend` | 当前后端名：`platform` / `infisical` |

#### HTTP 接口

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `{prefix}/secrets` | 列出密钥；`viewSecretValue=true` 返回明文，需管理权限 |
| `POST` | `{prefix}/secrets` | 批量写入密钥 |
| `GET` | `{prefix}/secrets/:secretKey/versions` | 查看版本历史 |
| `POST` | `{prefix}/secrets/:secretKey/rollback` | 回滚到指定版本 |
| `DELETE` | `{prefix}/secrets/:secretKey` | 删除密钥 |

所有路由均声明 `tags`、`summary`、参数 `description` 与 `response[200]`；可用 `npm test` 中的文档完整性用例校验。

#### 数据模型（platform 模式）

| 表 | 关键字段 |
|----|----------|
| `appSecret` | `appName`, `env`, `secretKey`, `version`, `ciphertext`, `iv`, `authTag`, `encryptedDek`, `dekIv`, `dekAuthTag` |
| `appSecretVersion` | 同上密文字段 + `action`、`actor` |
| `appEnvProfile` | `appName`, `env`, `inheritFrom` |

infisical 模式不注册任何本地模型。
