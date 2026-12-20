export function deviceDisplayName(name: string, installationId: string): string {
  const number = (parseInt(installationId.replace(/-/g,'' ).slice(0,8),16) % 10000).toString().padStart(4,'0')
  const platform = /windows/i.test(name) ? 'Windows' : /mac/i.test(name) ? 'Mac' : '电脑'
  return `${platform} · ${number}`
}
