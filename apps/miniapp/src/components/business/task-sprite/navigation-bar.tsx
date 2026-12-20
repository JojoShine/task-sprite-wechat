import { type ReactNode, useCallback, useEffect, useState } from 'react'
import Taro, { useDidShow } from '@tarojs/taro'
import { Button, Text, View } from '@tarojs/components'
import { TASK_LIST_PATH } from '../../../core/navigation/routes'
import { Icon } from './visuals'
import './style.css'

type Capsule = {top:number;height:number;left:number}
export function navigationGeometry(statusBarHeight:number,windowWidth:number,capsule:Capsule) {
  const status = Math.max(0,statusBarHeight)
  const valid = capsule.height>0 && capsule.top>=status && capsule.left>windowWidth/2
  return {
    statusBarHeight:status,
    navigationHeight:valid ? Math.max(44,(capsule.top-status)*2+capsule.height) : 44,
    titleInset:valid ? Math.max(60,windowWidth-capsule.left+12) : 96,
  }
}
function readGeometry() {
  try {
    const info=Taro.getWindowInfo()
    return navigationGeometry(info.statusBarHeight??20,info.windowWidth,Taro.getMenuButtonBoundingClientRect())
  } catch {
    return navigationGeometry(20,375,{top:0,height:0,left:0})
  }
}
export async function navigateTaskBack():Promise<void> {
  if(Taro.getCurrentPages().length>1) await Taro.navigateBack({delta:1})
  else await Taro.redirectTo({url:TASK_LIST_PATH})
}
export function TaskNavigation({title,back=false,backdrop,children}:{title:string;back?:boolean;backdrop?:ReactNode;children?:ReactNode}):JSX.Element {
  const [geometry,setGeometry]=useState(readGeometry)
  const update = useCallback(() => {
    const next = readGeometry()
    setGeometry(current =>
      current.statusBarHeight === next.statusBarHeight &&
      current.navigationHeight === next.navigationHeight &&
      current.titleInset === next.titleInset ? current : next)
  }, [])
  useDidShow(update)
  useEffect(() => {
    Taro.onWindowResize(update)
    return () => Taro.offWindowResize(update)
  }, [update])
  const height=geometry.statusBarHeight+geometry.navigationHeight
  return <View className='sprite-top-navigation-space' style={{height:`${height}px`}}>
    {backdrop?<>
      <View className='sprite-scenery-nav' style={{height:`${height}px`}}>{backdrop}</View>
      <View className='sprite-scenery-clip'>
        <View className='sprite-scenery-fixed' style={{height:`${height}px`}}>{backdrop}{children}</View>
      </View>
    </>:null}
    <View className='sprite-top-navigation' style={{height:`${height}px`,paddingTop:`${geometry.statusBarHeight}px`}}>
      <View className='sprite-top-navigation-row' style={{height:`${geometry.navigationHeight}px`}}>
        {back?<Button className='sprite-nav-back' ariaLabel='返回' onClick={()=>void navigateTaskBack()}><Icon name='left' size={22}/></Button>:null}
        <Text className='sprite-nav-title' style={{left:`${geometry.titleInset}px`,right:`${geometry.titleInset}px`}}>{title}</Text>
      </View>
    </View>
  </View>
}
