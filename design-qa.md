# Task Sprite 小程序：确认稿还原与后续七项优化

final result: passed

## 视觉目标与最新范围

原始确认图：`docs/design/approved-pixel-journal/tasks.png`、`stats.png`、`reports.png`。
2026-11-15 用户追加的七项要求优先于图中的旧表现：顶部沉浸式融合、任务卡片增加留白、单日历连选日期、制作初衷与隐私联系信息、汇报保留具体日期、固定新增入口、放大页脚文字。

## 对照证据与归一化

- 微信开发者工具中的真实页面：`docs/design/approved-pixel-journal/qa/native-home.png`、`docs/design/approved-pixel-journal/qa/native-stats.png`、`docs/design/approved-pixel-journal/qa/native-report.png`。
- 日期连选和列表底部：`docs/design/approved-pixel-journal/qa/new-range-final.png`、`docs/design/approved-pixel-journal/qa/native-footer.png`。
- 旧隐私截图（仅记录上一轮迭代，不代表最终文案）：`docs/design/approved-pixel-journal/qa/privacy-v2-before-copy.png`。
- 320 宽屏检查：`docs/design/approved-pixel-journal/qa/small-home.png`、`docs/design/approved-pixel-journal/qa/small-stats.png`、`docs/design/approved-pixel-journal/qa/small-report.png`。
- 同一输入中的原图／实现对照：`docs/design/approved-pixel-journal/qa/compare-home.png`、`docs/design/approved-pixel-journal/qa/compare-stats.png`、`docs/design/approved-pixel-journal/qa/compare-report.png`。
- 早期同状态虚构数据对照保留于 `docs/design/approved-pixel-journal/qa/fixture-*.png`，未连接用户账号或同步服务。

微信模拟器为 iPhone 12/13，逻辑视口约 390×844。应用截图来自 4544×2696 的工具画面，取手机区域 776×1688，归一化至 390×848。原图分别按手机内容边缘裁切再归一化至相同宽度；设备边框、原生状态栏、胶囊和安全区不属于还原内容。不同设备硬件留白不视为页面偏移。实时任务为 8 项，1 项完成；原图中的数量为示例，未硬编码。

## 必需视觉面

1. 字体与字号：中文采用系统 PingFang SC 等回退，导航标题固定 18PX。任务正文、元数据、数字与单位采用稳定层级；三列统计共用数值基线。页脚调整为 26rpx，小屏至少 13PX。汇报完整日期使用不可拆分的内联文字，复制仍为标准 YYYY-MM-DD。
2. 间距与布局：三个主页面的插画均延伸至页面边缘，原纸框背景仅取淡网格中心，取消独立横幅边缘。任务卡片上下内边距 25/22rpx、卡片间距 24rpx，长内容自然增长。新增入口固定在导航上方，页面预留底部空间。320 宽时入口底边约 688.80，导航顶边约 688.59，仅边线舍入重合，没有遮挡操作。
3. 色彩与表面：暖纸色 #f8f6ee、森林绿 #405f3e、鼠尾草绿辅助色；状态保持语义颜色。纸纹、细边框和克制的偏移阴影一致。三个导航的选中图标为实心绿色，未选为灰色线框；周期选中线统一在文字下方。
4. 插画与图像：三组头图、三种任务插画、纸纹、笔刷、胶带日期签和回形针便签均为独立真实位图，已放入项目并保留透明通道。橘猫与紫色幽灵的配色、描边和场景统一；未用代码图形代替人物。顶部人物没有拉伸，背景裁取不影响主体。
5. 文案与内容：完整任务文字可换行。统计使用真实完成日期与计时记录；月视图为七列日历，保留整月日期。汇报按周期生成，保留周几/相对日期原描述并补 YYYY-MM-DD；隐私说明仅介绍制作初衷，不再出现个人作品或商业属性标签；联系邮箱为 tbtparent@163.com，作品网站为 https://tbtparent.me/task-sprite；保留实际登录、同步、AI 与数据管理说明。

## 对照迭代

- 初次比对：统计面板偏高、汇报标题偏小。调整 border-box、字号、行高、纸张标签与插画位置；保留 `compare-*-v1.png`。
- 用户追加七项要求：改为沉浸式顶部、舒展卡片和固定新增入口；全部日期范围使用同一底部日历，取消双原生日期弹窗；同步修改隐私说明和页脚字号。
- 最后发现：长汇报中的绝对日期可能在年份与月日之间断行。改为不可拆分的日期文字片段；`docs/design/approved-pixel-journal/qa/report-before-date-wrap.png` 与 `docs/design/approved-pixel-journal/qa/native-report.png` 为修复前后证据。复制内容未加入特殊连字符，标准日期保持不变。

- 用户最后指出弹窗底部留白过大：移除日期日历固定 780rpx 高度，改为内容自然撑开、最大 65vh；去掉额外底部内边距，只保留设备安全区（无安全区设备留 12rpx）。以用户相同的 11月4日—20日范围核对，确认与清除按钮完整可见。最后截图 `docs/design/approved-pixel-journal/qa/new-range-final.png`，并排证据 `docs/design/approved-pixel-journal/qa/range-spacing-before-after.png`。

## 行为与数据核验

- 微信实际预览：关键词 Apple 检索到原有完成任务；连选 11月9日—14日确认后检索到原有 8 项，重置恢复完整列表。没有修改、完成或删除真实任务。
- 固定新增按钮可直接进入空白任务编辑页；滚动到列表底部仍可见，页脚隐私与退出文字清晰。
- 隐私文案按用户最新要求更新为制作初衷、新邮箱与作品路径。源文件与最终打包 JavaScript 已核对新邮箱和完整网址；原公司、备案与个人作品标签均不在该页。
- 隔离预览验证跨月连选 11月29日—12月2日、一次确认关闭、取消不应用。没有第二个原生日期弹窗。
- 隔离预览验证复制文本同时含「下周一」与「2026-11-16」，以及所选完整周期；编辑、完成编辑、重新进入与复制保留草稿。
- 暂停、插入另一项、单任务进行中限制与历史保留有交互和回归覆盖。
- 320 宽三个页面 document.scrollWidth 均为 320，日期范围保持单行，没有横向溢出。
- 182 个小程序测试、TypeScript 检查及微信构建通过。主包 2,082,055 / 2,097,152 字节，编辑页分包 477,336 字节，11 个页面产物齐全。
- 长时间联调出现过一次令牌到期 401，原有刷新流程随后恢复；最终真实首页显示「已同步」，8 项任务和原授权保留。截图期间用户继续正常开始任务，状态按当时实际数据展示，未为视觉对照改写任务状态。没有修改认证、授权或同步机制，没有触发 Mac 登录密码。

## 剩余轻微差异与覆盖范围

- 生成图中的笔触和小图标与真实系统文字/Phosphor 图标有轻微光学差异；原生设备胶囊与安全区以运行环境为准。
- 真实汇报任务更多且保留完整日期，正文较长时自然滚动，复制按钮在正文后方可访问；没有固定高度空白或内嵌滚动条。
- 原图数量、任务状态、示例日期与当前真实数据不同；未伪造用户数据来匹配图片。
- 屏幕阅读器未单独实机验收。旧的 scroll-view padding 提示不影响本次可见布局。主包接近 2MiB，新增较大资源前需继续关注体积。

不存在待处理的 P0/P1/P2 视觉或主流程问题；未部署、未提交、未修改原小程序模板或桌宠代码。

## 2026-11-15 后续卡片调整

用户要求已完成卡片再高一些：正文最小高度从 104rpx 调至 136rpx，增加 32rpx 留白；保留其余内边距、完整标题与底部操作布局。微信开发者工具已在真实已完成列表核对，11 页构建通过。桌宠正在做卡片的对应按钮下移在独立桌宠项目中完成，未改变小程序状态逻辑。
