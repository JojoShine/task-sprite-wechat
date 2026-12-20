import { enabledPages } from './core/navigation/routes'

const editorRoot='pages/business/task-edit'
const pages=enabledPages(process.env.TARO_APP_DEMO_PAYMENTS_ENABLED === 'true')
export default defineAppConfig({
  entryPagePath: 'pages/business/task-list/index',
  pages: pages.filter(page=>!page.startsWith(editorRoot+'/')),
  subPackages: [{root:editorRoot,pages:['index']}],
  window: {
    navigationBarTitleText: 'Task Sprite',
    navigationBarBackgroundColor: '#f8f6ee',
    backgroundColor: '#f8f6ee',
    navigationBarTextStyle: 'black'
  }
})
