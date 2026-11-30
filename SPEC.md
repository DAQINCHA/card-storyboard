# 手机端查看与参考体验优化方案（Mobile View-Only Optimization Spec）

## 1. 背景与定位

「卡片分镜」在电脑端承担完整的分镜编排、拖拽排序、多选编组、协作管理与 PDF 导出；而在**手机端（视口宽度 `<= 768px`）**，核心场景是**片场/外出时的快速查看与画面参考**，基本不参与内容修改。

当前手机端存在的核心问题：
1. **顶栏与工具严重占屏**：主页顶栏和分镜页 `.project-header` 在窄屏下折成 4～6 行且 `position: sticky`，吃掉近半屏高度；编辑控件（撤销/重做、画幅、多选、协作、添加分镜、导出 PDF 等）全部暴露在屏幕上。
2. **会误抢编辑锁与误触编辑**：有编辑权限的账号在手机打开项目时会自动调用 `acquireCurrentProjectLock()` 抢占编辑锁，导致电脑端或协作者被顶掉，并弹出占屏提示条；点击图片会误弹系统相册上传，点击文字/标题会误弹软键盘。
3. **分镜卡片编辑噪音多、空占位冗余**：每张卡都显示拖拽把手、删除按钮、调色盘、`−/+` 时长步进、未勾选的 `VFX`、4 个单选框（含 3 个未选中项）、空景别/运镜下拉箭头与斜体占位文字、空画面内容/备注占位行；镜头组非首卡在只读时会留出空白顶栏，单列下换行斜线带会左右出界。
4. **Rundown 入口隐藏过深且难以手机阅读**：「拍摄 Rundown」藏在「导出 PDF」旁边的下拉箭头里；进入后未安排镜头池占 `55vh` 挡在日程前面，且日程表是 `min-width: 1120px` 的 8 列横滚宽表，并堆满禁用的 `<input>` 表单框。

### 核心设计原则
- **少即是多**：手机端聚焦「找项目 → 看分镜 → 放大参考图 → 查拍摄 Rundown」四条纯查看动线，果断隐藏绝大多数编辑、管理与空占位信息。
- **零误触、零锁冲突**：手机端自动进入**移动查看模式（Mobile View-Only Mode）**，不申请编辑锁、不弹键盘、不触发上传。
- **保持品牌视觉语言**：延续现有的纸面编辑风格（Cream Editorial Theme 与深色模式），但在窄屏下收紧厚重阴影与留白，提升文字可读性与信息密度。
- **桌面端与 PDF 导出 100% 零回归**：桌面端（`> 768px`）与 `@media print` 逻辑与样式保持完全不变。

---

## 2. 全局断点与移动查看模式（JS + CSS 统一机制）

### 2.1 断点与状态同步
- 统一断点：`const MOBILE_VIEW_QUERY = '(max-width: 768px)';`
- 在 `public/index.html` 中将 `<meta name="viewport">` 更新为：
  `content="width=device-width, initial-scale=1.0, viewport-fit=cover"`（用于安全区 `env(safe-area-inset-*)` 适配）。
- 在 `public/script.js` 初始化时通过 `window.matchMedia(MOBILE_VIEW_QUERY)` 计算 `isMobileView`，并同步给 `document.documentElement.classList.toggle('is-mobile-view', isMobileView)`。
- 监听 `matchMedia` 的 `change` 事件：
  - 更新 `isMobileView` 与 `html.is-mobile-view`；
  - 切入手机模式时关闭多选、隐藏浮动面板/调色盘/下拉菜单；
  - 调用 `applyEditorAccess()`、`scheduleSyncProjectHeaderWidth(true)`、`scheduleSyncShotGroupFrames()`；
  - 若当前正在项目中且从手机态拉宽切回桌面态（`!isMobileView`），且 `currentCapabilities.canEdit && !editLeaseToken && !isShareMode && !saveConflictActive`，则自动补调 `acquireCurrentProjectLock(false)`；若从桌面态缩窄到手机态，保持安全只读显示（不强行破坏桌面已保存状态）。

### 2.2 防抢编辑锁与只读行为
- 在 `openProject()` 中：
  - 若 `isMobileView` 为 `true`：**跳过 `acquireCurrentProjectLock(false)`**，不向服务端申请编辑锁，彻底避免手机看一眼把桌面端/同事的编辑权顶掉。
  - 同时不展示常规的 `#edit-lock-banner` 提示条（如“你对该项目拥有只读权限” / “匿名只读分享” / “你正在编辑此项目”）。
- 在 `applyEditorAccess()` 中：
  - 将可编辑判定改为：`const canEdit = Boolean(!isMobileView && currentCapabilities.canEdit && editLeaseToken && !saveConflictActive);`
  - 手机模式下自动设置 `editorReadOnly = true`，所有 `contenteditable`、`<input>`、`<select>`、`Sortable` 拖拽排序均处于只读/禁用态，`rundownController.setReadOnly(true)`。
- `setLockBanner()`：手机查看模式下常规编辑锁横幅保持隐藏（仅桌面端显示，或通过 CSS `html.is-mobile-view .edit-lock-banner { display: none !important; }` 确保不占屏）。

---

## 3. 各视图详细改造规格

### 3.1 登录页（`#auth-view`）
- 保留完整登录与注册功能（手机端可能需要登录账号）。
- 移动适配：
  - `.auth-view` 内边距收紧为 `1rem`；`.auth-card` 内边距收紧为 `1.35rem 1.2rem`，阴影收轻。
  - 表单 `<input>` 字号 `16px`（防止 iOS Safari 聚焦时自动放大页面），主按钮高度 `>= 44px`。

### 3.2 主页（`#home-view`）
**隐藏元素（`<= 768px`）：**
- `.brand-heading span`（副标题“我的分镜本”）
- `.home-controls`（排序标签与下拉框，沿用默认按修改时间+置顶排序）
- `#account-name`（账户名文本）
- `#account-btn`（账户设置弹窗入口）
- `#admin-accounts-btn`（管理员账户管理入口）
- `.new-project-card`（`+ 创建新项目` 卡片）
- `.project-duplicate-btn`、`.project-delete-btn`、未置顶卡片的 `.project-pin-btn`
- 管理员分组里的 `.account-project-online-dot`（在线绿点）

**保留与重构：**
- **紧凑顶栏（`.home-header`）**：
  - 改为紧贴顶部的轻量吸顶栏（`top: 0` 或极小外距，圆角与硬阴影收轻），不再折成 4 行：
    - 第一行：左侧 Logo（`30px`）+ `卡片分镜` 标题，右侧仅保留紧凑的 `#logout-btn`（「退出」）。
    - 第二行：通栏精简搜索框 `#project-search`（高度 `38px`，`font-size: 16px` 防 iOS 缩放）。
- **项目卡片网格（`.projects-grid` / `.account-project-grid`）**：
  - 2 列清晰网格（`grid-template-columns: repeat(2, minmax(0, 1fr))`, `gap: 0.75rem`）。
  - 封面容器 `.project-card-cover` 缩小内边距（`padding: 0.42rem`）与阴影（`3px 3px 0`），让封面缩略图面积最大化；取消悬浮位移和 hover 按钮动画。
  - 已置顶卡片（`.project-card.pinned .project-pin-btn`）：保留右上角小星标视觉标识，但设为 `pointer-events: none` 防误触取消置顶。
  - **禁止行内改名**：在 `public/script.js` 绑定 `.project-card-title` 点击事件时，如果 `isMobileView` 为 `true`，**不调用 `startInlineProjectRename`**，改为直接 `openProject(project.id)`（点击封面或标题都能顺畅打开分镜本）。
  - 管理员分组（`.account-project-group`）：保留点击折叠/展开功能，精简标签最大宽度适配窄屏；在手机端隐藏冗长 `@username` 或自然截断，保持单行整洁。
- **底部版权（`.home-footer`）**：大幅减小顶部留白（`padding: 1.25rem 0.5rem 0.5rem`）。

### 3.3 分镜查看页（`#editor-view`）

#### A. 极简吸顶顶栏（`.project-header`）
**隐藏元素（`<= 768px`）：**
- `.project-header::before`（左侧 14px 彩条）
- `#project-access-badge`（所有者/管理员/只读角标）
- `.header-label`（`PROJECT 项目`、`SCENE 场景` 两个大标签）
- 桌面端 `.header-group.flex-1` 中的原始两个输入框（通过下方手机端精简抬头块替代展示，或保留 DOM 仅样式重排，避免影响桌面脚本读写 `projectInput.value` / `sceneInput.value`）
- `.history-btn-group`（撤销 / 重做）
- `.aspect-ratio-group`（画幅下拉框）
- `#multi-select-toggle-btn`（多选）
- `#manage-sharing-btn`（协作）
- `.add-btn-group`（添加分镜及下拉，注意排除 `.export-btn-group` 或分别精确控制）
- `#export-pdf-btn`、`#export-dropdown-toggle`、`#export-dropdown-menu`（导出 PDF 按钮组）

**手机端顶栏结构（单行紧凑吸顶，高度 ~54px）：**
在 `public/index.html` 的 `.project-header` 中新增一个桌面隐藏、仅手机端显示的轻量容器 `.mobile-project-bar`（不影响桌面任何 DOM 与样式），包含：
1. 左侧：复用或联动返回主页动作的按钮 `#mobile-back-to-home-btn`（分享模式下同样隐藏），紧凑 36×36 图标按钮。
2. 中间（`flex: 1; min-width: 0`）：
   - 主行：`#mobile-project-title`（当前项目名，单行 `text-overflow: ellipsis`）。
   - 副行（紧凑元信息行）：
     - `#mobile-scene-jump-btn`：显示当前视口所在场次名（跟随 `syncSceneHeaderInputByViewport()` 实时同步）；若项目有 `>= 2` 个场次，显示小下拉符号 `▾` 并可点击弹出「场次快速跳转」底部抽屉；仅有 1 个默认场次且无自定义场名时自动隐藏该场次胶囊。
     - `#mobile-total-duration`：显示总时长（如 `1m 24s`，跟随 `updateTotalDuration()` 同步，时长为 0 时可显示 `0s` 或精简隐藏）。
3. 右侧：直达按钮 `#mobile-open-rundown-btn`（文字「日程」或带极简日历图标 +「日程」），点击直接调用 `openRundownView()`，把原先藏在 PDF 下拉菜单里的 Rundown 提升为手机端一级高频入口！

> 注：原有的 `#back-to-home-btn`、`projectInput`、`sceneInput`、`#project-total-duration`、`#open-rundown-btn` 均原封不动保留在 DOM 中（手机端隐藏桌面态外层容器即可），保证桌面端和所有已有逻辑零改动。

#### B. 场次分割线（`.scene-divider`）
- **隐藏**：`.scene-divider-trigger`（"+ 添加场分割线"）、`.scene-divider-delete-btn`（删除按钮）、`.card-insert-layer`（卡片间插入按钮层）。
- **优化**：
  - 增大 `.scene-divider` 上下间距与触控热区（`min-height: 36px`），字号提升至 `0.82rem`。
  - 手机端点击 `.scene-divider-label` 或整条 `.scene-divider`（只读态下）也能触发该场的折叠/展开，方便片场单手折起已拍完的场次。

#### C. 分镜卡片（`.shot-card`）信息极简化与可读性重构
**1. 网格单列铺满：**
- 手机端 `.storyboard-grid` 强制单列铺满可用宽度：`grid-template-columns: minmax(0, 1fr)`，`gap: 0.9rem`，消除桌面 `--shot-card-width: 285px` 居中导致的两侧大白边。
- `editor-view` 外边距收紧为 `padding: 0.65rem 0.7rem calc(1.5rem + env(safe-area-inset-bottom))`。

**2. 卡片状态标记（`syncShotCardDisplayState(card)`）：**
在 `public/script.js` 中增加轻量的 `syncShotCardDisplayState(card)` 辅助函数（在 `addShot` 末尾、数据填充后、以及字段变化/恢复快照时调用），为每张 `.shot-card` 同步以下 `data-*` 属性与只读展示节点：
- `card.dataset.hasTime`：`Boolean(shotTimeInput.value.trim())`（同时同步 `.shot-header` 内供手机只读展示的时长文本，或复用 `.shot-time-value` 纯文本样式）
- `card.dataset.hasVfx`：`Boolean(vfxCheckbox.checked)`
- `card.dataset.hasSize`：`Boolean(shotSizeSelect.value)`
- `card.dataset.hasMovement`：`Boolean(cameraMovementSelect.value)`
- `card.dataset.hasAction`：`Boolean(getEditablePlainText(actionField).trim())`
- `card.dataset.hasDialogue`：`Boolean(getEditablePlainText(dialogueField).trim())`
- 并在每张卡的 `.shot-details` 顶部（或通过 `.shot-camera-move` + `.shot-select-row` 样式）确保只读参数清晰展示。

**3. 卡片顶栏（`.shot-header`）：**
- 高度增至 `34px`，内边距 `0 0.75rem`，字号增至 `0.78rem`。
- **隐藏**：
  - `.drag-handle`（拖拽把手）
  - `.shot-time-decrement` / `.shot-time-increment`（`−`/`+` 步进按钮）
  - `.color-picker-wrapper`（颜色选择器圆点）
  - `.delete-shot-btn`（删除按钮）
  - 当 `data-has-time="false"` 时，隐藏 `.header-center-actions`（不显示空框和“时长”占位词）
  - 当 `data-has-vfx="false"` 时，隐藏 `.shot-vfx`（未勾 VFX 不显示空圆圈）
- **保留与样式精修**：
  - 左侧：`SHOT #N` 清晰加粗。
  - 右侧自然流式排列（取消 `.header-center-actions` 的绝对居中，改为右对齐与 VFX 并列）：
    - 若有 VFX（`data-has-vfx="true"`）：隐藏 `.vfx-circle`，以紧凑反白/边框小徽标显示 `VFX`。
    - 若有时长（`data-has-time="true"`）：隐藏 `.shot-time-control` 边框背景，直接以清晰的 `3.5s` 文本显示（字号 `0.76rem`，tabular-nums）。
- **镜头组非首卡（`.shot-grouped:not(.is-group-first)`）**：
  - 手机端其顶栏内无可显示信息时，直接 `display: none` 隐藏空顶栏，避免出现无意义的空白彩色横条。

**4. 画面参考图区（`.shot-image-container`）：**
- **有图时（`.has-image`）**：
  - 隐藏 `.image-hover-actions`（更换图片 / 删除）。
  - **点击交互**：在 `imageContainer` 点击事件中判断：若 `editorReadOnly`（含手机查看模式或桌面只读模式）：
    - **禁止**调用 `fileInput.click()`！
    - 若当前卡片有图，则打开**全屏看图灯箱（Lightbox）**定位到当前卡片！
  - 可在图片右下角给一个极克制、半透明的小放大镜角标（或保持画面纯净不遮挡构图，直接全图可点即可，优先保持画面 100% 纯净无遮挡）。
- **无图时（`:not(.has-image)`）**：
  - 隐藏上传图标 SVG 与两行上传提示文字 `.image-placeholder-hint`。
  - 压缩占位区高度（`aspect-ratio: auto; min-height: 64px`），使用极淡底色与小号柔和文字 `暂无参考图`（通过 `.image-placeholder::after` 呈现），避免无图文字分镜占用半屏空白。

**5. 拍摄参数条（器材支撑 + 景别 + 运镜）：**
- **消除未选中噪音**：
  - 在 `.shot-camera-move` 中：手机端隐藏未选中的 `.radio-label`（CSS `:has(input:not(:checked))` 或 JS 同步 `.is-selected` 类名——为最大浏览器兼容性，**推荐在 `syncShotCardDisplayState(card)` 中给选中 radio 对应的 `.radio-label` 加 `.is-selected` 类**，CSS 隐藏 `.radio-label:not(.is-selected)` 并隐藏 `.radio-custom` 圆圈）。
  - 在 `.shot-select-row` 中：隐藏 `.shot-select-field::after` 下拉箭头；当 `data-has-size="false"` 时隐藏景别字段，当 `data-has-movement="false"` 时隐藏运镜字段；当两者不同时存在时隐藏 `.shot-select-divider`；当两者都为空时整行隐藏。
- **紧凑标签化排布**：
  - 让手机端已选的「支撑方式」（如 `手持`）与已选的「景别」（如 `特写`）、「运镜」（如 `推进`）呈现为干净的圆角小标签/紧凑元数据行（清晰字号 `0.78rem`，高对比度），一目了然，不再像填表表单。

**6. 文本内容区（`.text-action` & `.text-dialogue`）：**
- 字号提升至 `0.9rem`，行高 `1.55`，`text-align: left`，舒适内边距 `0.55rem 0.78rem`。
- **彻底隐藏空字段与占位符**：
  - 手机端隐藏 `.auto-resize-textarea[data-placeholder]:empty::before`；
  - 当 `data-has-action="false"` 时隐藏 `.text-action` 及其对应的 `.divider`；
  - 当 `data-has-dialogue="false"` 时隐藏 `.text-dialogue` 及其对应的 `.divider`；
  - 当画面内容和备注都为空时，不渲染多余底部分割线和空白块。
- 保留用户标红/标色等富文本内容，禁用 `contenteditable`（不会弹键盘）。

**7. 镜头组（Shot Group）手机单列专属适配：**
- 在 `public/script.js` 的 `renderShotGroupFrames(grid)` 中：
  - 当检测到单列布局（`isMobileView` 或 `--grid-columns === 1`）时：
    - **不要绘制**左右伸出的 `.shot-group-wrap-band`（防止窄屏出现横向溢出或画面边缘奇怪断条）。
    - 将同组内垂直连续的卡片合并成一个整体的外框 `.shot-group-frame-seg`（`left = min(left)`, `top = min(top)`, `right = max(right)`, `bottom = max(bottom)`），外框自带斜线背景会自然填满卡片间的垂直间隙，清晰传达“这是一组连续组合镜头”。
    - 首张卡给上方圆角、末张卡给下方圆角，中间卡直角贴合外框内沿。
    - 卡片阴影收轻（`3px 3px 0`）避免在窄屏边缘显得臃肿。

---

### 3.4 拍摄日程页（`#rundown-view`）

**隐藏元素（`<= 768px`）：**
- `.rundown-kicker`（“拍摄计划”小字）
- `#rundown-save-state`（“已保存”状态）
- `.rundown-topbar .history-btn-group`（撤销/重做）
- `#rundown-add-day-btn`（添加拍摄日）
- `#rundown-export-btn`（导出 Rundown PDF）
- `#rundown-readonly-banner`（只读提示横幅）
- `.rundown-pool-panel`（**整块未安排镜头池**，不再占据 `55vh` 挡在日程上方）
- `#rundown-validation-summary`（编辑校验警告条）
- 桌面宽表 `.rundown-table-wrap`（手机端替换为纵向时间轴卡片列表）

**保留与手机端时间轴卡片重构（`public/js/rundown.js` + `public/style.css`）：**
1. **紧凑吸顶顶栏（`.rundown-topbar`）**：
   - 单行排布：`←` 返回分镜按钮 + 项目名称（单行省略）。
2. **精简概览与多日快跳栏**：
   - 保留精简的 `#rundown-summary`（如 `2 个拍摄日 · 18/20 个镜头已安排 · 3 个现场事项`）。
   - 当存在 `>= 2` 个拍摄日时，在 `#rundown-days` 上方渲染一个仅手机端可见的横向滚动日期导航胶囊条（`.rundown-mobile-day-nav`），列出 `DAY 1 · 11-30`、`DAY 2 · 12-01` 等，点击平滑滚动到对应拍摄日卡片。
3. **拍摄日卡片（`.rundown-day-card`）**：
   - 头部 `.rundown-day-header`：在 `rundown.js` 中为每日头部保留桌面控件的同时，增加一个仅手机端展示的静态摘要头（`.rundown-day-header-mobile`：`DAY 1` + 静态日期 `2026-11-30` + `12 项`），手机端隐藏 `<input type="date">`、「添加事项」、「删除拍摄日」。
   - 日程内容：在 `rundown.js` 的 `renderDays()` 中，在每个 `.rundown-day-card` 内除保留原有 `.rundown-table-wrap`（桌面端使用）外，同步输出面向移动查看的 `.rundown-mobile-list`（桌面端 `display: none`，手机端 `display: flex; flex-direction: column`）：
     - **空拍摄日**：简洁提示 `本日暂无安排`。
     - **现场事项卡片（`.rundown-mobile-event-card`）**：
       - 柔和底色横条，显示静态时间段（如 `12:00 – 13:00` + 时长 `1 小时`，未填时间则不显示“请填写有效时段”报错）+ 事项名称（静态文本，无输入框）。
     - **镜头条目卡片（`.rundown-mobile-shot-card`）**：
       - **顶行**：左侧时间段（如 `08:30 – 09:00` + 柔和时长小字）+ 右侧场景色点 + `SHOT #N`。
       - **画面区**：若有图，清晰展示缩略图（多图镜头组横向并排），且图片带有 `data-lightbox-src` / 索引信息，**点击可直接唤起全屏 Lightbox 放大查看**；若无图则不占大块空白（可省略大图区或仅留极小“无图”文字）。
       - **参数与场次行**：紧凑内联标签展示 `场次` + 已有参数（器材 / 景别 / 运镜 / 时长 / VFX），空项自动跳过。
       - **文字区**：画面内容（主色）与备注（主题强调色），仅在有内容时渲染，字号 `0.86rem`，行高 `1.5`。
     - **镜头缺失条目**：优雅降级显示 `关联镜头已不存在`。

---

### 3.5 手机端专属查看利器

#### A. 全屏大图灯箱（Shot Image Lightbox）
- 适用于分镜页（`#editor-view`）与拍摄日程页（`#rundown-view`）的所有有图镜头（在只读 / 手机查看模式下点击图片触发）。
- 实现方式：在 `public/script.js` 中创建单例轻量 DOM `#shot-lightbox`（挂载于 `document.body`，并通过回调注入给 `createRundownController` 以便 Rundown 缩略图也能复用同一套灯箱！）。
- **结构与交互**：
  - 深色全屏背景（`position: fixed; inset: 0; z-index: 6500; background: rgba(16, 17, 15, 0.94)`），打开时给 `body` 加 `overflow: hidden` 锁住底层滚动。
  - **顶栏**（含 `env(safe-area-inset-top)`）：左侧 `SHOT #N` + 时长徽标（如有），中间 `当前序号 / 总图数`，右侧关闭按钮 `×`（44×44 触控区）。
  - **画布区**：居中完整展示 `object-fit: contain` 大图（最大占满屏幕宽/高）；点击图片空白/本体可切换隐藏或显示上下文字信息层（纯净看画面模式）。
  - **底栏**（含 `env(safe-area-inset-bottom)`）：紧凑展示该镜头的场次名、参数标签（支撑/景别/运镜/VFX）、画面内容与备注摘要（超过 4 行内部可滚，避免遮挡画面）。
  - **切换导航**：
    - 左右半透明切换按钮（`‹` / `›`），首尾可禁用或循环提示；
    - 支持触摸左右轻扫（`touchstart` / `touchend`，横向位移 `>= 42px` 且横向明显大于纵向位移时切换上一张/下一张）；
    - 支持键盘 `ArrowLeft` / `ArrowRight` / `Escape`。

#### B. 场次快速跳转底部抽屉（Scene Quick-Jump Sheet）
- 当分镜本存在 `>= 2` 个场次时，点击手机顶栏中的 `#mobile-scene-jump-btn` 弹出底部抽屉 `#mobile-scene-sheet`（带半透明遮罩，点遮罩或关闭按钮收起）。
- 列出所有场次：场次标题 + 该场镜头数（如 `6 镜`），当前视口所在场次高亮标记。
- 点击任意场次后：
  - 若该场当前处于折叠状态，先自动展开；
  - 关闭抽屉，平滑滚动到该场分割线（自动预留手机吸顶顶栏高度 `scroll-margin-top` 或手动偏移）。

---

## 4. 涉及文件与边界约束

### 预计修改文件
1. `public/index.html`：
   - 更新 `<meta name="viewport">` 增加 `viewport-fit=cover`；
   - 在 `.project-header` 内新增 `.mobile-project-bar` 结构；
   - 保持桌面所有既有 ID / class 与 `<template>` 结构完整兼容。
2. `public/style.css`：
   - 在 **Cream Editorial Theme 和 Dark Mode 之后、`@media print` 之前** 新增结构清晰的移动端查看模式样式区块（`@media screen and (max-width: 768px)`），同时兼容浅色与深色模式（优先使用 CSS 变量，并在深色模式下做好适配）；
   - 新增全屏灯箱（`.shot-lightbox`）与场次跳转抽屉（`.mobile-scene-sheet`）样式；
   - **严禁改动 `@media print` 区域**。
3. `public/script.js`：
   - 新增 `MOBILE_VIEW_QUERY` / `isMobileView` 状态与 `matchMedia` 监听；
   - 手机模式下跳过 `acquireCurrentProjectLock`、强制 `editorReadOnly = true`、点击项目标题直接打开项目、点击场次分割线支持折叠/展开；
   - 新增 `syncShotCardDisplayState(card)` 维护 `data-has-*` 与 `.radio-label.is-selected`；
   - 同步 `#mobile-project-title`、`#mobile-scene-jump-btn`、`#mobile-total-duration` 及 `#mobile-open-rundown-btn` / `#mobile-back-to-home-btn`；
   - 适配单列下 `renderShotGroupFrames` 合并垂直同组外框且不绘制横向出界斜线带；
   - 新增全屏大图灯箱（Lightbox）与场次快速跳转抽屉（Scene Quick-Jump Sheet），并将灯箱打开回调传给 `createRundownController`。
4. `public/js/rundown.js`：
   - `createRundownController` 支持可选回调 `onPreviewImages(items, startIndex)` 用于点击缩略图打开灯箱；
   - 在 `renderDays()` 中同步输出手机端日期快捷导航（`.rundown-mobile-day-nav`）、手机端静态日头部（`.rundown-day-header-mobile`）与纵向时间轴卡片列表（`.rundown-mobile-list`）；
   - 保持桌面端表格、拖拽排序、校验与 PDF 导出完全不变。

### 严格红线
- **零新增外部依赖**（不改 `package.json` 依赖，纯原生 HTML/CSS/ES Modules）。
- **不新建任何测试脚本或临时文件**。
- **不改动后端 `server.js` / `lib/*` / 数据库逻辑**。
- **不改动桌面端（`> 768px`）的视觉与编辑行为**，**不改动 PDF 打印导出（`@media print`）**。
- **不要擅自执行 `git commit` 或 `git push`**，完成后执行 `npm run check` 与 `npm test` 验证并汇报改动详情。

---

## 5. 验收清单

1. **语法与测试**：`npm run check` 与 `npm test` 全部通过。
2. **登录页（390×844）**：布局紧凑，输入框不触发 iOS 缩放，登录正常。
3. **主页（390×844）**：顶栏精简无臃肿换行，无排序/账户/管理/新建项目卡片/卡片编辑按钮；2 列封面清晰，点击标题或封面直接进项目。
4. **分镜页（390×844）**：
   - 手机端打开可编辑项目时**不发出编辑锁申请**，不显示编辑锁横幅，无法弹出键盘或触发图片上传；
   - 顶栏单行紧凑，包含返回、项目名+场次+总时长、「日程」直达按钮；所有编辑/协作/导出控件隐藏；
   - 分镜卡单列铺满，无拖拽把手/删卡/调色盘/时长加减按钮/未选单选框/未勾 VFX/空字段占位符；
   - 镜头组在单列下外框垂直完整包裹，无横向溢出和空白非首卡顶栏；
   - 点击有图卡片弹出全屏灯箱并支持左右切换与滑动；
   - 多场次项目点击顶栏场次可弹出底部抽屉并平滑跳转。
5. **Rundown 页（390×844）**：
   - 顶栏极简，隐藏未安排镜头池、保存态、撤销/重做、添加日、导出按钮、校验条；
   - 无 1120px 横滚宽表，日程以清晰纵向时间轴卡片呈现（含时间段、缩略图、参数、内容、备注及现场事项）；
   - 点击日程内缩略图同样弹出全屏灯箱。
6. **深色模式 & 桌面端 & PDF 打印**：浅色/深色主题下手机端对比度正常；桌面端（`>= 1024px`）所有编辑、拖拽、镜头组、Rundown 表格与 PDF 打印均无回归。
