module.exports = ({ DataTypes }) => {
  return {
    name: 'appSecretVersion',
    model: {
      appName: {
        type: DataTypes.STRING,
        allowNull: false,
        comment: '所属应用 name'
      },
      env: {
        type: DataTypes.STRING,
        allowNull: false,
        comment: '环境 slug'
      },
      secretKey: {
        type: DataTypes.STRING,
        allowNull: false,
        comment: '密钥名'
      },
      version: {
        type: DataTypes.INTEGER,
        allowNull: false,
        comment: '版本号'
      },
      ciphertext: {
        type: DataTypes.TEXT,
        allowNull: false,
        comment: '密文快照（base64）'
      },
      iv: {
        type: DataTypes.STRING,
        allowNull: false,
        comment: '初始向量（base64）'
      },
      authTag: {
        type: DataTypes.STRING,
        allowNull: false,
        comment: '认证标签（base64）'
      },
      encryptedDek: {
        type: DataTypes.TEXT,
        allowNull: false,
        comment: 'DEK 包裹（base64）'
      },
      dekIv: {
        type: DataTypes.STRING,
        allowNull: false,
        comment: 'DEK 包裹 iv'
      },
      dekAuthTag: {
        type: DataTypes.STRING,
        allowNull: false,
        comment: 'DEK 包裹 authTag'
      },
      secretComment: {
        type: DataTypes.TEXT,
        allowNull: true,
        comment: '密钥说明快照'
      },
      actor: {
        type: DataTypes.STRING,
        allowNull: true,
        comment: '操作人'
      },
      action: {
        type: DataTypes.STRING,
        allowNull: false,
        defaultValue: 'set',
        comment: '动作：set / delete / rollback'
      }
    },
    options: {
      comment: '密钥版本快照，支持时间点回滚',
      indexes: [
        { name: 'app_secret_version_uk', unique: true, fields: ['app_name', 'env', 'secret_key', 'version'] },
        { fields: ['app_name', 'env', 'secret_key'] }
      ]
    }
  };
};
