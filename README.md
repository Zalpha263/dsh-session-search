# dsh-session-search

会话内查找（find-in-conversation）：在 DeepSeek Harness Web 客户端中间栏的
**标题行右端、会话菜单 ⋯ 的左侧**放一个胶囊形搜索框（与标题、会话菜单同一行）。
输入关键词回车后，会话正文里所有命中被黄色高亮，视图立即滚动到当前命中；
搜索框右侧出现「上一个 / 下一个」箭头与命中计数（如 `3/17`）。

A Word/PDF-style find widget for the DSH web conversation header: pill-shaped
input in the title row just left of the session menu, case-insensitive literal
matching, yellow highlight of every hit, wrap-around next/previous navigation
with a match counter, and automatic expansion of folded reasoning/tool cards
before jumping.

仓库 / Repository: <https://github.com/Zalpha263/dsh-session-search>

## 位置

搜索框挂在官方扩展点 `conversation.session.header.utilities`（标题行里、会话菜单
⋯ 之前的 list 槽位），注册 `order` 取 100，因此排在官方工具之后，成为工具区最后
一项 —— 视觉上就在 ⋯ 左侧、与标题同一行。

- 槽位包装层是 `display:contents`，座位渲染的 `<span class="dss-host">` 直接成为
  工具区的 flex 子项，不需要向官方 DOM 注入任何节点。
- 不占用右侧栏展开按钮所在的 `corner` 座位，也不替换任何官方控件。
- 空白会话（无正文）时标题行工具区不渲染，搜索框随之不出现；发出第一条消息后
  自动出现。
- 若未来官方调整标题行结构或槽位改名，插件会挂载失败（可在控制台看到
  `slots.inject` 相关错误），而不是悄悄跑到别的位置。

## 交互

| 操作 | 行为 |
|---|---|
| 点击 / 聚焦搜索框 | 进入搜索 |
| 输入后 `Enter` | 首次执行搜索并跳到第 1 条；已搜索过则跳到下一条（到底环绕回第 1 条） |
| `Shift+Enter` | 上一条（到顶环绕到最后一条） |
| 上 / 下箭头按钮 | 同上；无命中时禁用 |
| `Esc` | 清空关键词、清除高亮、失焦 |
| `×` 按钮 | 清空关键词并保持聚焦 |
| 修改关键词 | 旧命中与高亮立即失效，等下一次 `Enter` 重新搜索 |

不接管浏览器 `Ctrl+F`：入口只有这个搜索框（`Ctrl+F` 仍是浏览器原生查找）。

## 匹配语义

- **字面子串、忽略大小写**（Word / PDF 的查找语义）。查询串里的 `+ ( ) [ ]` 等
  正则元字符按字面处理；中文天然可用。
- **不跨块级边界**：段落、列表项、标题、代码块、消息行之间不会拼成一个假命中；
  行内元素（加粗、链接、行内代码）之间可以跨节点命中。
- 计数是「当前序号 / 命中总数」；`0/0` 表示无命中。高亮 Range 注册上限 2000 条，
  超出时计数仍然完整，当前命中永远高亮。

## 搜索范围

- 当前会话**已加载**的正文，包括折叠的思考 / 工具卡片 —— DSH 用
  `hidden="until-found"` 保留这些内容，插件向该祖先派发 `beforematch`，官方
  监听器会把折叠区展开，然后再滚动定位。
- 普通 `hidden`（真正不展示）的子树、`sr-only`、KaTeX 的隐藏 mathml 副本、
  脚本 / 样式等不参与匹配。
- 更早的、尚未「加载更早」的历史不在 DOM 里，因此不在本次搜索范围内。

## 高亮实现

使用浏览器的 **CSS Custom Highlight API**（`CSS.highlights` + `::highlight()`）：
插件只建立 `Range` 并注册两个命名的 Highlight（全部命中 = 黄色，
当前命中 = 琥珀色），**不改造 DOM**，因此对 React 渲染、流式输出、复制粘贴、
文本选择都没有副作用，也不需要撤销任何 `<mark>` 包装。主题跟随
`body[data-ds-dark-theme]` 给深色模式一套更沉的底色。

若运行环境没有该 API（不支持自定义高亮），插件降级为「只计数 + 定位」并在
控制台给出一次提示，功能不中断。

## 平台

| 平台 | 状态 | 说明 |
|---|---|---|
| Windows | 已在本机实测 | 桌面端与 `dsh web` 共用同一份客户端代码 |
| macOS | 代码级适配 | 桌面端标题行整行是窗口拖拽区（`[data-window-drag] { -webkit-app-region: drag }`）；官方已把工具区标成 `no-drag`，插件再对 `.dss-host` 及内部控件显式声明一次 `no-drag`，并且点胶囊空白处会聚焦输入框 —— 不会出现"点搜索框变成拖窗口" |
| Linux | 代码级适配 | 没有窗口拖拽区需要处理；其余全部是标准 DOM/CSS，无平台分支 |

- 插件里没有 `process.platform`、路径或文件系统逻辑，全部是浏览器 API（DOM、`CSS.highlights`、`MutationObserver`、`Event`）。
- 图标是内联 SVG，不依赖系统字体；文案走官方 locale（zh / en）。
- 高亮依赖 CSS Custom Highlight API：Chrome / Edge 105+、Safari 17.2+、Firefox 140+ 支持；更旧的浏览器自动降级为"只计数 + 定位"。
- 关键点按桌面内建运行时 **`0.3.0-rc.1`**（`app.asar`）核对：`conversation.session.header.utilities` 槽位、`display:contents` 槽位包装层（0.3.0 多一层 `[data-slot-item]` 行根，同为布局中性）、`hidden="until-found"` 折叠机制、`data-slot` 正文根均存在；正文根优先 `[data-chat-flow]`，旧版本没有该属性时自动退回 `[data-slot="conversation.chat.flow"]`。与 `0.2.2-rc.3` 做过源码级 diff，结论是一致。
- 未在 macOS / Linux 真机上运行过（开发机只有 Windows），以上结论来自官方源码/样式规则核对，而非实机验证。

## 安装

最省事的方式是直接从 GitHub 装（走默认分支 HEAD）：

```sh
dsh plugin --profile desktop add github:Zalpha263/dsh-session-search
dsh plugin --profile web     add github:Zalpha263/dsh-session-search
```

手动方式（本地开发时）：

1. 把仓库放到任意目录（例如 `D:\DeepseekPlugin\dsh-session-search`）。
2. 在目标 Profile 的 `package.json` 增加依赖（本地链接）：
   `"dsh-session-search": "link:D:/DeepseekPlugin/dsh-session-search"`；
   其 `node_modules` 下建立指向该目录的 junction / 软链。
3. 把 `dsh-session-search` 加入该 Profile 的 `dsh.profile.bundles`。
4. 重启宿主（或由宿主的插件管理面板启用）使其加载新的 bundle 行。

本仓库目前同时装进了两个 profile：`desktop`（桌面应用）与 `web`（`dsh web`），
两边都是 `link:` 依赖 + `dsh.profile.bundles` 条目；`dsh web` 启动的 Web 端
会加载同一份 `lib/client.js`。

`cordis.patch.yml` 负责插入插件行：

```yaml
- insert:
    - id: session-search
      name: dsh-session-search
```

## 开发

```sh
node test/session-search.test.mjs     # 纯逻辑 + 最小 DOM 冒烟（14 项）
node --check lib/client.js
```

`lib/client.js` 是手写的 `window.__ModuleLoader__` bundle（持久客户端模块格式），
不能 `import` 本包其它文件；纯匹配逻辑全部导出在 `exports.__test` 上供测试断言。

## 已知限制与暂缓事项

- **只搜已加载的历史** —— 尚未通过「加载更早」进入 DOM 的更早轮次搜不到；
  先向上滚动加载再搜索。
- **位置依赖官方 utilities 槽位** —— 若官方将来把会话标题行工具区挪走或改名，
  胶囊会随槽位移动或挂载失败（控制台有 `slots.inject` 错误），不会静默跑到
  别的位置。
- **多会话并存时以最后挂载者为准** —— 同一时刻只有一个会话正文可见，控制器
  后挂载的会替换先挂载的（避免出现两个搜索框抢同一段 DOM）。
- **不使用 `Ctrl+F`** —— 需要用户显式点击搜索框；这是刻意的取舍，避免与浏览器
  原生查找和宿主的其他快捷键冲突。

## Model Experience

无。该插件只在浏览器渲染层工作，不注册工具、命令、服务或事件，不向模型请求
注入任何内容，也不改变会话日志的可重建性。

#### KV Cache Impact

无。不构造模型请求，不修改系统提示词或工具清单。


## 更新日志

### v0.3.1
- **放宽兼容范围**：`engines.dsh` 放宽为 **`>=0.2.0-rc.1 <0.4.0-0`**。本插件只碰客户端契约，`conversation.session.header.utilities`、`conversation.input.overlay`、`locale`、`slots` 在 `0.2.0-rc.1` 均已存在；0.2.2-rc.3 → 0.3.0-rc.1 做过源码级 diff，无变化。

### v0.3.0
- **适配 DSH 0.3.0-rc.1**：`engines.dsh` 改为 `>=0.3.0-rc.1 <0.4.0-0`。
- **兼容核对（与 0.2.2-rc.3 源码级 diff，代码零改动）**：`conversation.session.header.utilities` 槽位与空 owner props、`slots.inject` / `register({name,id,order})` 选项、槽位包装层 `display:contents`（0.3.0 多一层 `[data-slot-item]` 行根，同样是布局中性）、`.headerUtilities` 的 flex / gap / 负 order 次序、`[data-chat-flow]` 正文根、`hidden="until-found"` + `beforematch` 折叠机制、locale 四件套，以及 React 19 下只用到的 `createElement` / `useRef` / `useEffect` 子集 —— 全部一致。
- **验证**：`npm test` 14/14；隔离 0.3.0-rc.1 profile 中客户端产物可正常从 `/plugins` 取到。