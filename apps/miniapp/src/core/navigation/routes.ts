export const TASK_STATS_PATH = '/pages/business/task-statistics/index'
export const TASK_REPORT_PATH = '/pages/business/task-report/index'
export const TASK_REPORT_SHARE_PATH = '/pages/business/task-report-share/index'
export const TASK_BREAKDOWN_PATH = '/pages/business/task-breakdown/index'
export const TASK_LIST_PATH = '/pages/business/task-list/index'
export const TASK_EDIT_PATH = '/pages/business/task-edit/index'
export const TASK_BIND_PATH = '/pages/business/task-bind/index'
export const TASK_PRIVACY_PATH = '/pages/business/task-privacy/index'
export const PORTAL_PATH = '/pages/portal/index'
export const LOGIN_PATH = '/pages/login/index'
export const PROFILE_PATH = '/pages/profile/index'
export const DEMO_PAYMENT_PATH = '/pages/demo-payment/index'
export const WEBVIEW_APPS_PATH = '/pages/webview-apps/index'
export const WEBVIEW_PAGE_PATH = '/pages/webview/index'

export function enabledPages(includeDemo: boolean): string[] {
  return [TASK_LIST_PATH, TASK_STATS_PATH, TASK_REPORT_PATH, TASK_REPORT_SHARE_PATH, TASK_BREAKDOWN_PATH, TASK_EDIT_PATH, TASK_BIND_PATH, TASK_PRIVACY_PATH, LOGIN_PATH, PROFILE_PATH, WEBVIEW_APPS_PATH, WEBVIEW_PAGE_PATH, ...(includeDemo ? [DEMO_PAYMENT_PATH] : [])].map((path) => path.slice(1))
}
