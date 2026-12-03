const { expect } = require('chai');
const Fastify = require('fastify');
const path = require('node:path');
const os = require('node:os');
const fs = require('fs-extra');
const crypto = require('node:crypto');

/** 按《fastify业务插件开发指南》OpenAPI 文档规范检查全部路由 */
describe('@kne/fastify-app-secrets OpenAPI 文档完整性', () => {
  it('should declare tags, summary, response and parameter descriptions for every route', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'app-secrets-openapi-'));
    const fastify = Fastify({ logger: false });
    const routes = [];
    fastify.addHook('onRoute', route => route.method !== 'HEAD' && routes.push(route));

    await fastify.register(require('@kne/fastify-sequelize'), {
      db: { dialect: 'sqlite', storage: path.join(dir, 'test.sqlite'), logging: false }
    });
    await fastify.register(require('..'), {
      cmk: crypto.randomBytes(32).toString('hex'),
      enableController: true
    });
    await fastify.ready();

    const missing = [];
    const checkProps = (where, schema) => {
      if (!schema) return;
      [].concat(schema.oneOf || [], schema.anyOf || [], schema).forEach(item => {
        Object.entries(item.properties || {}).forEach(([key, prop]) => {
          if (!prop.description) missing.push(`${where}.${key}`);
          if (prop.type === 'object') checkProps(`${where}.${key}`, prop);
        });
      });
    };
    routes.forEach(route => {
      const { schema = {} } = route;
      const name = `${route.method} ${route.url}`;
      if (!(schema.tags && schema.tags.length)) missing.push(`${name} tags`);
      if (!schema.summary) missing.push(`${name} summary`);
      if (!(schema.response && schema.response[200] && schema.response[200].description)) missing.push(`${name} response`);
      checkProps(`${name} body`, schema.body);
      checkProps(`${name} query`, schema.querystring || schema.query);
      checkProps(`${name} params`, schema.params);
    });

    await fastify.close();
    await fs.remove(dir);
    expect(routes.length).to.equal(5);
    expect(missing).to.deep.equal([]);
  });
});
