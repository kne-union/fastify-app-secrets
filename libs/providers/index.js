/** 密钥源工厂：platform（自建加密存储） / infisical（外部 Infisical） */

const createProvider = ({ backend = 'platform', ...deps } = {}) => {
  if (backend === 'platform') {
    return require('./platform')(deps);
  }
  if (backend === 'infisical') {
    return require('./infisical')(deps);
  }
  const err = new Error(`[fastify-app-secrets] 不支持的 backend: ${backend}（可选 platform / infisical）`);
  err.statusCode = 500;
  throw err;
};

module.exports = createProvider;
