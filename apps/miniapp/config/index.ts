import { defineConfig } from '@tarojs/cli'

export default defineConfig({
  projectName: 'wechat-miniapp-template',
  date: '2026-09-27',
  designWidth: 750,
  deviceRatio: { 750: 1 },
  sourceRoot: 'src',
  outputRoot: 'dist',
  framework: 'react',
  compiler: 'webpack5',
  env: {
    TARO_APP_API_BASE_URL: JSON.stringify(process.env.TARO_APP_API_BASE_URL || 'https://tbtparent.me/task-sprite/api'),
    TARO_APP_DEMO_PAYMENTS_ENABLED: JSON.stringify(process.env.TARO_APP_DEMO_PAYMENTS_ENABLED || 'false')
  },
  mini: {},
  h5: {}
})
