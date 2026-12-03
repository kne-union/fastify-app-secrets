module.exports = ({ DataTypes }) => {
  return {
    name: 'appEnvProfile',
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
      inheritFrom: {
        type: DataTypes.STRING,
        allowNull: true,
        comment: '继承来源环境 slug，null 表示不继承'
      },
      description: {
        type: DataTypes.STRING,
        allowNull: true,
        comment: '环境说明'
      }
    },
    options: {
      comment: '应用环境定义与继承关系',
      indexes: [{ name: 'app_env_profile_uk', unique: true, fields: ['app_name', 'env'] }]
    }
  };
};
