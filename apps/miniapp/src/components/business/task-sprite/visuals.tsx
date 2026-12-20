import { useEffect, useRef, useState } from 'react'
import { Image, Text, View } from '@tarojs/components'
import ghost from '../../../assets/task-sprite/ghost-idle-ios.png'
import report from '../../../assets/task-sprite/ghost-report-ios.png'
import cat from '../../../assets/task-sprite/cat-sleeping-ios.png'
import floating from '../../../assets/task-sprite/ghost-floating-ios.png'
import sitting from '../../../assets/task-sprite/cat-sitting-ios.png'
import link from '../../../assets/task-sprite/device-link-ios.png'
import { iconAssets } from './icon-assets'
export type IconName=keyof typeof iconAssets
export function Icon({name,color='ink',size=20,active=false}:{name:IconName;color?:'green'|'muted'|'ink'|'white'|'danger';size?:number;active?:boolean}) {
  return <Image className='sprite-icon' src={(active?iconAssets[name].active:undefined)||iconAssets[name][color]||iconAssets[name].ink} mode='aspectFit' style={{width:`${size*2}rpx`,height:`${size*2}rpx`}}/>
}
const art={floating:{src:floating,width:1378,height:1142,bounds:[176,71,1293,1045]},sitting:{src:sitting,width:1303,height:1207,bounds:[306,378,949,818]},ghost:{src:ghost,width:1196,height:1315,bounds:[206,277,985,1010]},report:{src:report,width:1292,height:1217,bounds:[105,211,1176,1014]},cat:{src:cat,width:1683,height:935,bounds:[334,163,1351,740]},link:{src:link,width:1774,height:887,bounds:[148,192,1629,722]}} as const
export interface RasterArt {src:string;width:number;height:number;bounds:readonly[number,number,number,number]}
export function Mascot({kind='ghost',width=44,className='',asset}:{kind?:keyof typeof art;width?:number;className?:string;asset?:RasterArt}) {
  const [reacting,setReacting]=useState(false),timer=useRef<ReturnType<typeof setTimeout>>()
  useEffect(()=>()=>{if(timer.current)clearTimeout(timer.current)},[])
  const image=asset??art[kind],box=image.bounds,scale=width*2/(box[2]-box[0]+1)
  return <View className={`sprite-art ${reacting?'is-reacting':''} ${className}`} style={{width:`${width*2}rpx`,height:`${(box[3]-box[1]+1)*scale}rpx`}} onClick={()=>{setReacting(true);if(timer.current)clearTimeout(timer.current);timer.current=setTimeout(()=>setReacting(false),650)}}><Image src={image.src} mode='aspectFit' className='sprite-art-image' style={{width:`${image.width*scale}rpx`,height:`${image.height*scale}rpx`,left:`${-box[0]*scale}rpx`,top:`${-box[1]*scale}rpx`}}/></View>
}
export function PageHeading({title,subtitle,kind='ghost',width,mascot}:{title:string;subtitle?:string;kind?:'ghost'|'report'|'floating';width?:number;mascot?:RasterArt}) {
  return <View className={`sprite-detail-heading heading-${kind}`}><Mascot kind={kind} asset={mascot} width={width??(kind==='report'?60:38)}/><View><Text className='sprite-title'>{title}</Text>{subtitle?<Text className='sprite-muted'>{subtitle}</Text>:null}</View></View>
}
