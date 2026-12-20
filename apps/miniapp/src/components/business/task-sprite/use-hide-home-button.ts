import Taro, { useDidShow } from '@tarojs/taro'
export function useHideHomeButton(): void {
  useDidShow(() => { void Taro.hideHomeButton().catch(() => undefined) })
}
