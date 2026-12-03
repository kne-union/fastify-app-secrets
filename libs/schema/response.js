/** 响应 schema 仅用于 OpenAPI 文档：字段可空、对象允许额外字段，避免序列化改变实际输出 */

const str = description => ({ type: 'string', nullable: true, description });
const num = description => ({ type: 'number', nullable: true, description });
const bool = description => ({ type: 'boolean', nullable: true, description });
const any = description => ({ description });
const obj = (description, properties) => ({
  type: 'object',
  nullable: true,
  additionalProperties: true,
  description,
  properties: properties || {}
});
const success = (description, schema) => ({
  200: Object.assign({}, schema || { type: 'object', additionalProperties: true }, { description })
});
const empty = description => success(description || '操作成功，返回空对象');

const secret = obj('密钥条目', {
  id: any('密钥 ID'),
  appName: str('应用名称'),
  environment: str('环境 slug'),
  secretKey: str('密钥名'),
  secretValue: str('密钥值，默认掩码为 ********'),
  secretValueHidden: bool('是否隐藏了密钥值'),
  secretComment: str('密钥说明'),
  version: num('当前版本号'),
  actor: str('最后修改人'),
  createdAt: any('创建时间'),
  updatedAt: any('更新时间')
});

const secretList = obj('密钥列表', {
  secrets: { type: 'array', description: '密钥条目列表', items: secret },
  imports: { type: 'array', description: '导入的密钥列表', items: any('导入项') }
});

const version = obj('密钥版本', {
  id: any('版本记录 ID'),
  version: num('版本号'),
  action: str('产生该版本的动作：set / rollback / delete'),
  actor: str('操作人'),
  secretComment: str('该版本的密钥说明'),
  createdAt: any('版本产生时间')
});

module.exports = { str, num, bool, any, obj, success, empty, secret, secretList, version };
