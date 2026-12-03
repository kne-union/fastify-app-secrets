module.exports = ({ DataTypes }) => {
  return {
    name: 'appSecret',
    model: {
      appName: {
        type: DataTypes.STRING,
        allowNull: false,
        comment: '所属应用 name'
      },
      env: {
        type: DataTypes.STRING,
        allowNull: false,
        defaultValue: 'dev',
        comment: '环境 slug：dev / staging / prod'
      },
      secretKey: {
        type: DataTypes.STRING,
        allowNull: false,
        comment: '密钥名，如 DB_PASSWORD'
      },
      ciphertext: {
        type: DataTypes.TEXT,
        allowNull: false,
        comment: 'AES-256-GCM 密文（base64）'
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
        comment: '被 CMK 包裹的 DEK（base64）'
      },
      dekIv: {
        type: DataTypes.STRING,
        allowNull: false,
        comment: 'DEK 包裹的初始向量（base64）'
      },
      dekAuthTag: {
        type: DataTypes.STRING,
        allowNull: false,
        comment: 'DEK 包裹的认证标签（base64）'
      },
      version: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 1,
        comment: '当前版本号'
      },
      secretComment: {
        type: DataTypes.TEXT,
        allowNull: true,
        comment: '密钥说明'
      },
      actor: {
        type: DataTypes.STRING,
        allowNull: true,
        comment: '最近修改人'
      }
    },
    options: {
      comment: '应用密钥（密文存储，明文不落库）',
      indexes: [
        { name: 'app_secret_active_uk', unique: true, fields: ['app_name', 'env', 'secret_key'], where: { deleted_at: null } },
        { fields: ['app_name', 'env'] }
      ]
    }
  };
};
