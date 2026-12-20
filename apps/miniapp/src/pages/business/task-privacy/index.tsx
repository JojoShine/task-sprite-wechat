import { TaskNavigation } from '../../../components/business/task-sprite/navigation-bar'
import { Text, View } from '@tarojs/components'
import '../../../components/business/task-sprite/style.css'
export default function Privacy(): JSX.Element {
  return <View className='sprite-page sprite-policy'><TaskNavigation title='服务与隐私' back/><Text className='sprite-kicker'>TASK SPRITE · 2026.11.15</Text><Text className='sprite-title'>服务协议与隐私说明</Text>
    <Text className='sprite-subtitle'>关于这个作品</Text><Text>做 Task Sprite，是希望把临时想到的事及时记下来，把手头的任务一件件做好。让桌面上的小伙伴陪你安排日常、记录投入的时间，也让手机和电脑之间的任务衔接更方便。</Text>
    <Text className='sprite-subtitle'>任务服务与云同步授权</Text><Text>Task Sprite 的电脑端本机任务记录、计时等基础功能可直接使用。手机与电脑间的云同步通过同一授权码启用；小程序不占电脑设备名额。请勿保存违法内容或你无权处理的他人信息。</Text>
    <Text className='sprite-subtitle'>登录与同步的数据</Text><Text>进入小程序时，我们通过微信登录临时代码，由服务端取得微信账号标识，用于确认你的身份，不获取手机号或额外用户资料。确认微信身份并关联授权码后，云端任务数据归属于该授权码对应的工作区；微信账号标识用于登录和关联工作区，持有同一授权码的微信用户可访问同一工作区。你创建或修改的任务内容、优先级、工作/生活标签、截止日期、开始时间、完成时间、任务状态和删除记录会保存到项目同步服务器，用于在该工作区已授权的设备之间同步。同步功能不需要读取通讯录、精确位置、相册或手机号。</Text>
    <Text className='sprite-subtitle'>复制授权码和汇报</Text><Text>点击复制时，小程序会将完整授权码或当前汇报正文写入系统剪贴板，方便你粘贴使用。这两项操作不会读取剪贴板已有内容。授权码可用于访问工作区，请勿分享给他人。</Text>
    <Text className='sprite-subtitle'>汇报分享</Text><Text>确认生成分享卡片后，服务器会保存预览中的标题、正文和你选择展示的统计信息。持有卡片的人（包括转发接收者）无需登录即可阅读。你可在汇报页的「管理分享」中撤销。到期或撤销后卡片无法再次读取，已保存的副本和截图无法收回。选择永久有效时，分享将持续到你撤销为止。</Text>
    <Text className='sprite-subtitle'>智能拆解</Text><Text>仅当你主动点击智能拆解时，输入框中的这段任务内容会经项目同步服务器发送至 DeepSeek，用于生成任务草稿；不会自动发送其他任务或历史记录。你也可使用无需联网的基础拆分。草稿经你确认后才会加入任务清单。</Text>
    <Text className='sprite-subtitle'>自定义桌宠</Text><Text>仅在你主动上传宠物照片时访问你选中的图片。图片上传到服务端存储，并交由火山方舟生成桌宠形象。生成专属动作时会提交对应的桌宠形象。你确认保存的形象和动作会进入工作区宠物库，供已授权的设备使用。</Text>
    <Text className='sprite-subtitle'>本机保存与设备停用</Text><Text>为支持离线使用，任务和待同步修改会保存在当前设备。在小程序领取授权码会自动关联工作区，电脑输入同一码后加入。已有授权码也可以手动关联。可在「授权与设备」页面停用电脑并释放设备名额。停止同步、停用电脑或退出登录不会自动清除本地任务，也不会删除工作区云端任务；使用公共设备后请自行清理。</Text>
    <Text className='sprite-subtitle'>保存、安全与删除</Text><Text>云端数据按授权工作区隔离，本机同步缓存同时按登录用户与工作区隔离，使用 HTTPS 传输，设备凭据可撤销。删除任务后会保留必要的删除标记，防止离线设备恢复旧记录。退出登录不会删除本机未同步修改。你可联系我们申请查阅、更正、导出或删除账号及同步数据；处理前会核验登录身份及工作区授权归属。因法律要求必须保留的数据将限制使用。</Text>
    <Text className='sprite-subtitle'>使用与服务变化</Text><Text>请妥善保管设备和账号，及时导出重要任务。网络、设备或服务维护可能造成暂时不可用；我们会处理反馈，并在涉及数据用途的重大变化时重新告知。未成年人请在监护人指导下使用。</Text>
    <Text className='sprite-subtitle'>联系我们</Text><Text>tbtparent</Text><Text>反馈与隐私联系：tbtparent@163.com</Text><Text>作品网站：https://tbtparent.me/task-sprite</Text>
  </View>
}
