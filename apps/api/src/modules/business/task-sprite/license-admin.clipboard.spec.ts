import{runInNewContext}from'node:vm'
import{adminClipboardScript}from'./license-admin.page.js'
it('starts the clipboard write in the click gesture before the code response resolves',async()=>{
 let resolve!:(value:string)=>void;const code=new Promise<string>(r=>{resolve=r});let copied='';const write=vi.fn(async(items:any[])=>{const blob=await items[0].data['text/plain'];copied=await blob.text()});const scope:any={navigator:{clipboard:{write}},ClipboardItem:class{constructor(public data:unknown){}},Blob};runInNewContext(adminClipboardScript,scope);const result=scope.copyAuthorization(code,vi.fn());expect(write).toHaveBeenCalledTimes(1);resolve('test-only-code');expect(await result).toBe(true);expect(copied).toBe('test-only-code')
})
it('provides selectable text when the browser denies clipboard access',async()=>{
 const fallback=vi.fn(),scope:any={navigator:{clipboard:{writeText:vi.fn(async()=>{throw Error('denied')})}},Blob};runInNewContext(adminClipboardScript,scope);expect(await scope.copyAuthorization(Promise.resolve('test-only-code'),fallback)).toBe(false);expect(fallback).toHaveBeenCalledWith('test-only-code')
})
