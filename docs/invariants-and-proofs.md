# Card Storyboard 工程瘦身、核心不变量形式化证明与属性测试闭环台账

> **工程定位**：零第三方运行时依赖（纯 Node.js 标准库 + 原生 HTML/CSS/ESM），在不损失任何业务功能的前提下完成全栈瘦身、关键热路径提速、37 组历史真实缺陷属性测试化，以及 42 条隐式不变量全闭环验证。

---

## 第 1 章：总览与四项工程成果

### 1.1 运行代码瘦身 53.5%

在不移除任何业务特性、不引入外部框架或构建器的约束下，运行时代码总量从基线 **22,110 行**精简至 **10,286 行**（净删 **11,824 行**，降幅 **53.5%**）：

| 层次 | 包含文件 | 基线行数 | 最终行数 | 变化量 | 说明 |
| --- | --- | ---: | ---: | ---: | --- |
| 后端服务与数据层 | `server.js` (1,315) + `lib/schema.js` (511) + `lib/security.js` (163) | 3,183 | 1,989 | -37.5% | 合并重复路由与 SQL 准备语句、引入摘要/解析缓存与增量 SSE |
| 前端主控与模块 JS | `public/script.js` (7,629 → 3,599) + 14 个子模块/库 (3,879 → 2,364) | 11,508 | 5,963 | -48.2% | 抽取状态共享、消除冗余克隆与重复 DOM 重排 |
| 样式表 | `public/style.css` | 6,911 | 1,980 | -71.4% | 拍平冗余覆盖规则，保留全部 390 个活跃类名、仅移除 8 个死类 |
| HTML 模板 | `public/index.html` | 508 | 354 | -30.3% | 扁平化容器结构并修复语义嵌套缺陷 (`I-C34`) |
| **运行时总计** | **20 个运行时文件** | **22,110** | **10,286** | **-53.5%** | **零功能损失、零第三方运行时依赖** |

### 1.2 核心热路径实测提速与减重（Stage 1 基线 vs Stage 6/7 最终）

以下基准均由仓库内零依赖压测脚本 `scripts/perf-baseline.mjs` 实测得到：

| 基准编号 | 压测场景 | Stage 1 基线 | Stage 6/7 最终 | 实测收益 |
| --- | --- | ---: | ---: | --- |
| `B1_listProjects` | 50 个项目 × 100 张卡片列表查询 | 9.11 ms | 0.715 ms | **12.7× 提速** |
| `B2_patchSingleCardOp` | 200 卡 100 图项目单卡编辑保存 | SSE 帧 117.48 KB / 2.80 ms | SSE 帧 0.80 KB / 1.343 ms | **SSE 缩小 146.9×**，HTTP **2.1× 提速** |
| `B3_computeProjectDiffOps` | 200 卡项目增量 Diff 计算 | 1.091 ms | 0.0671 ms | **16.3× 提速** |
| `B4_historyRecord50` | 200 卡 50 步记录 + 20 步撤重 | 总 53.36 ms / 单步 0.692 ms / 堆 +24.12 MB | 总 7.81 ms / 单步 0.061 ms / 堆 +3.98 MB | **总 6.8×、单步 11.3× 提速**，内存 **-83.5%** |
| `B5_normalizeSingleIdShotUnits` | 210 项镜头打组规范化 | 0.1938 ms | 0.0148 ms | **13.1× 提速** |
| `B6_rundownBuildShotUnits` | 200 卡 50 组拍摄日程聚合 | 0.2018 ms | 0.0404 ms | **5.0× 提速** |
| `B7_colorContrast1000` | 1,000 次 WCAG 白字可读性计算 | 9.557 ms | 0.789 ms | **12.1× 提速** |
| `B8_staticAssetsTransfer` | `/style.css` 与 `/script.js` 传输 | 154.58 KB / 310.62 KB | 23.22 KB / 53.23 KB (gzip)；二次 `304 / 0 KB` (0.17 / 0.14 ms) | **首包 -85.0% / -82.9%**，二次零流量 |
| `B9_imageRefetch` | 20 KB PNG 重复拉取 | `200 / 20 KB` | 二次 `304 / 0 KB` (0.165 ms) | **零带宽重传**（保留 `Cache-Control: private, no-store`） |

### 1.3 37 组历史 Bug 全部属性测试化

对仓库全部 94 个历史 commit 做全量考古（其中 `#4 adcc933` 经 `git show --stat` 核验为空提交），提炼出 37 组真实历史缺陷（`#1`–`#38` 剔除 `#4`），全部转化为 `test/pbt-history-bugs.test.mjs` 中的 21 条综合回归与属性测试（PBT），涵盖端到端 HTTP/SSE 协同、权限与并发锁，以及 Schema `v0..v9 -> v10` 全矩阵无损迁移。

### 1.4 42 条隐式不变量全闭环

`test/pbt-invariants.test.mjs` 收敛了 **6 条核心数学不变量**（`I-M1`–`I-M6`）与 **36 条基线可复现反例**（`I-C1`–`I-C35`，含拆分项 `I-C15a/b`、`I-C27a/b`）。在 Stage 2–Stage 6 逐一根治后，42 条不变量已全部翻转并锁定为永久回归守卫（`42 / 42` 全绿）。

---

## 第 2 章：8 条核心不变量的形式化证明

### 2.1 $\mathcal{I}_{\text{admin}}$：单管理员存活与项目所有权原子移交

- **(a) 一句话白话直觉**：不管怎么新建、注册、修改或删账号，系统里永远只活一个叫 `admin` 的管理员，而且任何一个项目永远都有且只有一个负责人，删人时名下项目会一口气全转给管理员，绝不会变成“无主孤儿”或“两个老板”。
- **(b) 形式化陈述**：设数据库状态为 $(U, M, P)$，其中 $U$ 为用户表、`M` 为 `project_members` 关系、`P` 为项目表。定义全局不变量：
  $$\mathcal{I}_{\text{admin}}(U, M, P) \iff \Big|\{u \in U : u.\text{username} = \text{'admin'} \land u.\text{is\_admin} = 1 \land u.\text{is\_active} = 1\}\Big| = 1 \;\land\; \forall u \in U\,(u.\text{is\_admin} = 1 \implies u.\text{username} = \text{'admin'})$$
  $$\land\; \forall p \in P,\;\Big|\{m \in M : m.\text{project\_id} = p.\text{id} \land m.\text{role} = \text{'owner'}\}\Big| = 1.$$
- **(c) 严谨证明**（初始基态 + 四种转移的结构归纳 + `BEGIN IMMEDIATE` 原子性）：
  1. **初始基态与启动自检**：`setupDatabase` 初始化唯一活跃管理员 `'admin'`；`createStoryboardStore` 打开数据库时先查 `getActiveAdmin`（缺席则拒绝启动），若存在历史遗留的 `username <> 'admin' AND is_admin = 1` 记录（`getExtraAdmins`），则在 `BEGIN IMMEDIATE` 事务内执行 `demoteExtraAdmin` 将其全部降权。故初始状态满足 $\mathcal{I}_{\text{admin}}$。
  2. **数据库约束守卫**：`lib/schema.js` 在 `project_members` 上建立部分唯一索引 `project_one_owner_idx ON project_members(project_id) WHERE role = 'owner'`（保证至多 1 个 owner）与外键 `user_id REFERENCES users(id) ON DELETE RESTRICT`（阻止绕过所有权移交直接删用户）。
  3. **四类用户生命周期转移的归纳保持**：
     - `createUser` / `registerUser`：`insertUser` SQL 硬编码 `is_admin = 0, is_active = 1`，不新增管理员，也不修改任何项目成员关系，保持 $\mathcal{I}_{\text{admin}}$。
     - `updateUser`：显式拒绝 `payload.isAdmin !== undefined`（HTTP 409 `admin_status_fixed`）、`payload.isActive !== undefined`（HTTP 409 `account_status_fixed`），以及当前操作者修改自身 `username` / `displayName`（HTTP 409 `cannot_edit_self_identity`）。由于管理员入口要求 `actor.username === 'admin'`，故 `'admin'` 既不可被改名、降权或停用，其他账号也不可被提权为管理员。
     - `deleteUser`：先校验 `target.id !== admin.id && target.id !== actor.id && target.username !== 'admin'`（否则抛 HTTP 409 `admin_account_protected`），确保管理员账号永不被删。对任意被删非管理员 $v$，在 `BEGIN IMMEDIATE` 独占写事务中依次执行：对 $v$ 拥有的每个项目 $p \in P_v$，先 `deleteMember(p, admin.id)` 清除管理员在该项目上可能已存在的非 owner 成员行（避免 `(project_id, user_id)` 主键冲突），再执行 `transferOwnerRow` 将 `(p, v, 'owner')` 原地更新为 `(p, admin.id, 'owner')`——原地更新保证事务外及提交前后 `owner` 计数恒为 $1$（绝不经历 $0$ 或 $2$）；随后删除 $v$ 的其余成员关系与项锁并执行 `deleteUser(v)`。若中途任一步失败，事务 `ROLLBACK`，状态退回操作前。$\blacksquare$
- **(d) 源码与 PBT 守卫**：[`server.js`](file:///mnt/ssd/services/card-storyboard/server.js) (`createStoryboardStore`, `createUser`, `registerUser`, `updateUser`, `deleteUser`)、[`lib/schema.js`](file:///mnt/ssd/services/card-storyboard/lib/schema.js) (`project_one_owner_idx`)；PBT 守卫见 [`test/pbt-history-bugs.test.mjs`](file:///mnt/ssd/services/card-storyboard/test/pbt-history-bugs.test.mjs) `#5`（随机操作序列检验单管理员与零孤儿项目）。

---

### 2.2 $\mathcal{I}_{\text{group}}$：单 ID 镜头打组规范化的幂等性与同场极大连续划分

- **(a) 一句话白话直觉**：清理旧版遗留的打组字段后，把“同一场次里紧挨着、同属一个镜头的卡片”归为一组（共享同一个 `shotUnitId`）；要是不小心跨场次或中间插了别的卡，就自动拆成各自连续的新小组；而且清理一遍后再清理第二遍，结果一模一样。
- **(b) 形式化陈述**：设输入序列 $S = (s_0, \dots, s_{n-1})$，由 `scene-divider` 划分为连续分场 $S^{(0)}, \dots, S^{(m-1)}$。令非分隔卡片集合为 $C(S)$，记规范化算子 $N(S) = \text{normalizeSingleIdShotUnits}(S, \{\text{preferredUnitIds}, \text{enforceStructure}: \text{true}, \text{preserveGroupId}: \text{false}\}).\text{shots}$。则对任意 $S$ 均有：
  1. **旧字段彻底消除**：$\forall x \in N(S),\; \neg \text{hasOwn}(x, \text{'groupId'})$；
  2. **合法标识符**：$\forall c \in C(N(S)),\; c.\text{shotUnitId} \in \Sigma_{\text{id}}$（匹配 `STABLE_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/`）；
  3. **同场极大连续性**：若 $c_i, c_j \in C(N(S))$（$i \le j$）满足 $c_i.\text{shotUnitId} = c_j.\text{shotUnitId}$，则 $c_i, c_j$ 必属于同一分场 $S^{(k)}$，且下标区间 $[i, j]$ 内所有元素均为同场卡片并具有相同的 `shotUnitId`；
  4. **引用不饥饿**：当多个卡片组竞争同一旧 `shotUnitId` 时，包含多卡且该 ID 属于 `preferredUnitIds` 的组优先保留之；
  5. **严格幂等性**：$N(N(S)) = N(S)$（且第二次调用返回 `changed: false`）。
- **(c) 严谨证明**：
  1. **性质 1 与 2**：当输入不满足快速路径 `clean === true` 时，`normalizedShots` 对每个 `scene-divider` 执行 `delete next.groupId`，对每张卡片赋以由 `unitIdByOwner` 映射出的合法非空 ID（或 `createUniqueUnitId()` 生成的 UUID），并 `delete next.groupId`。从而性质 1、2 成立。
  2. **性质 4**：`unitIdByOwner` 按两轮 `for (const wantGroup of [true, false])` 分配 ID：第一轮仅处理 `owner.isGroup || owner.cards.length > 1` 的多卡组，并在候选中优先选择 `preferred.has(c) && !usedUnitIds.has(c)`。因此任何后序或前序单卡都无法抢占已被排班（`preferredUnitIds`）引用的多卡镜头 ID。
  3. **性质 3**：当 `enforceStructure && !preserveGroupId` 为真时，第二阶段按分场号 `sceneIndex` 与场内位置 `positionInScene` 遍历卡片，对每个 `shotUnitId` 将出现位置切分为极大连续游程 `runs`（仅当 `card.sceneIndex === prev.sceneIndex && card.positionInScene === prev.positionInScene + 1` 时并入当前游程）。游程 $r = 0$ 保留原 `shotUnitId`，所有分裂游程 $r \ge 1$ 分配互不相同的全新 `createUniqueUnitId()`。于是每个 `shotUnitId` 在 $N(S)$ 中仅对应唯一分场内的唯一极大连续区间。
  4. **性质 5（幂等性）**：将 $S' = N(S)$ 再次传入 $N$ 时，顶部快速扫描逐项验证：无 `groupId` 属性、每张卡的 `uid` 匹配 `STABLE_ID_PATTERN`，且对任意重复出现的 `uid` 均满足 `prev.sIdx === sIdx && prev.pos === pos - 1`（由性质 3 保证）。因此必有 `clean === true`，函数直接返回 `{ shots: source.slice(), changed: false }`，满足 $N(N(S)) = N(S)$。$\blacksquare$
- **(d) 源码与 PBT 守卫**：[`lib/schema.js`](file:///mnt/ssd/services/card-storyboard/lib/schema.js) (`normalizeSingleIdShotUnits`)；PBT 守卫见 [`test/pbt-invariants.test.mjs`](file:///mnt/ssd/services/card-storyboard/test/pbt-invariants.test.mjs) (`I-C6`, `I-M5`) 与 [`test/pbt-history-bugs.test.mjs`](file:///mnt/ssd/services/card-storyboard/test/pbt-history-bugs.test.mjs) (`#13 & #38c`)。

---

### 2.3 $\mathcal{I}_{\text{page}}$：打印分页完备性、容量上界与无损双射

- **(a) 一句话白话直觉**：打印分镜时，哪怕某个镜头组里塞了超过一页容量的十几张卡，分页器也会按顺序一张不落、每页不超过上限地切好页，既不会把卡吞掉，也不会出现空白废页。
- **(b) 形式化陈述**：设单页容量 $C = \text{columnCount} \times \text{rowCount} \in \mathbb{Z}^+$（默认 $5 \times 2 = 10$），输入卡片序列 $S = (c_0, c_1, \dots, c_{N-1})$（长度 $N \ge 0$）。令输出页序列为 $P = \text{paginatePrintCards}(S, \text{columnCount}, \text{rowCount}) = (P_0, \dots, P_{K-1})$。则：
  1. **页数精确公式**：$K = \lceil N / C \rceil$（当 $N = 0$ 时 $K = 0$）；
  2. **容量上界与非空性**：$\forall i \in \{0, \dots, K-1\},\; 1 \le |P_i| \le C$，且第 $i$ 页第 $j$ 项满足 $P_i[j].\text{slotIndex} = j$；
  3. **保序无损双射**：展平序列 $\bigsqcup_{i=0}^{K-1} (e.\text{card} : e \in P_i) = S$，映射 $k \mapsto (\lfloor k/C \rfloor, k \bmod C)$ 为 $\{0,\dots,N-1\}$ 到页内槽位集合的双射。
- **(c) 严谨证明**：
  - 若 $N = 0$，循环体不执行，尾部 `flushPage()` 检查 `pageEntries.length > 0` 为假，返回空数组 `[]`，$K = 0 = \lceil 0/C \rceil$，展平仍为空序列。
  - 若 $N \ge 1$，记处理第 $k$ 张卡（$0 \le k < N$）前的状态为 `(pages.length, nextSlot)`。归纳断言：处理完前 $k$ 张卡后，`pages` 已有 $\lfloor k/C \rfloor$ 个满页（每页 $C$ 项），当前未刷新的 `pageEntries` 长度为 $k \bmod C$（当 $k > 0$ 且 $C \mid k$ 时为 $C$，待下一张卡触发刷新）。
    - **归纳步**：当处理第 $k$ 张卡时，若 `nextSlot >= C`（恰当 $k > 0$ 且 $C \mid k$），先执行 `flushPage()` 将满页（长度 $C$）压入 `pages` 并重置 `nextSlot = 0`，再压入 `{ card: S[k], slotIndex: nextSlot++ }`。若 `nextSlot < C`，直接压入并自增 `nextSlot`。
    - **循环结束**：末尾 `flushPage()` 将最后非空的 `pageEntries`（长度为 $((N - 1) \bmod C) + 1 \in [1, C]$）压入 `pages`。
  - 于是总页数为 $\lfloor (N - 1)/C \rfloor + 1 = \lceil N / C \rceil$；每页均非空且长度 $\le C$；每张卡片被原封不动按递增下标 $k$ 写入一次且仅一次，构成精确的双射。即使存在长度 $> C$ 的超大镜头组，也不会因强制整组不拆分而溢出或死循环。$\blacksquare$
- **(d) 源码与 PBT 守卫**：[`public/script.js`](file:///mnt/ssd/services/card-storyboard/public/script.js) (`paginatePrintCards`)；PBT 守卫见 [`test/pbt-history-bugs.test.mjs`](file:///mnt/ssd/services/card-storyboard/test/pbt-history-bugs.test.mjs) (`#22, #35f & #23`)。

---

### 2.4 $\mathcal{I}_{\text{color}}$：WCAG 2.1 白字可读性的单调性、二分最优性与必停性

- **(a) 一句话白话直觉**：给场次色条调色时，只要色相和饱和度固定，把颜色越调越亮，三个 RGB 通道就只会往上升不会往下降，白字对比度也就严格往下降；因此直接用二分法最多猜 7 次，就能精准找到“既够深能让白字看清（对比度 $\ge 3.8$）、又尽量接近原色亮度的最大整数亮度”，哪怕遇到纯白、亮黄也必定兜底达标。
- **(b) 形式化陈述**：设任意合法 Hex 颜色经 `parseHexPacked` 解析为 $(R_0, G_0, B_0) \in \{0,\dots,255\}^3$，转换至 HSL 为 $(H, S, l_0)$（其中 $H \in [0, 359]$，$S \in [0, 100]$，$l_0 = \text{round}(\frac{\max+\min}{2}\cdot 100)$）。定义 sRGB 相对亮度 $Y(\text{rgb})$ 与白字对比度 $C_w(\text{rgb}) = \frac{1.05}{Y(\text{rgb}) + 0.05}$。则 `ensureWhiteTextReadableHex(inputHex, minContrast = 3.8)`：
  1. 在至多 $\lceil \log_2 93 \rceil = 7$ 次二分迭代内必然终止；
  2. 输出合法 `#rrggbb` 且满足 $C_w(\text{out}) \ge 3.8$（除非原色本身 $l_0 \le 8$，此时已满足 $C_w > 14.1 > 3.8$）。
- **(c) 严谨证明**：
  1. **通道对亮度 $L$ 的分段单调性**：固定 $h \in [0, 360)$ 与 $s \in [0, 1]$，令 $l \in [0, 1]$。在 `hslToRgbPacked` 中：
     $$C(l) = (1 - |2l - 1|)s, \quad X(l) = C(l)\cdot \alpha \;\;(\alpha = 1 - |(h/60 \bmod 2) - 1| \in [0, 1]), \quad m(l) = l - \frac{C(l)}{2}.$$
     各归一化通道 $v(l) \in \{r_1 + m, g_1 + m, b_1 + m\}$ 必为以下三者之一：$v_{\max}(l) = l + \frac{C(l)}{2}$、$v_{\text{mid}}(l) = l + (\alpha - \tfrac{1}{2})C(l)$、$v_{\min}(l) = l - \frac{C(l)}{2}$。对 $l$ 逐段求导：
     - 当 $l \in (0, \tfrac{1}{2})$ 时，$C(l) = 2sl$，$C'(l) = 2s$：
       $$v_{\max}'(l) = 1 + s \ge 1 > 0, \quad v_{\text{mid}}'(l) = 1 + (2\alpha - 1)s \ge 1 - s \ge 0, \quad v_{\min}'(l) = 1 - s \ge 0.$$
     - 当 $l \in (\tfrac{1}{2}, 1)$ 时，$C(l) = 2s(1 - l)$，$C'(l) = -2s$：
       $$v_{\max}'(l) = 1 - s \ge 0, \quad v_{\text{mid}}'(l) = 1 - (2\alpha - 1)s \ge 1 - s \ge 0, \quad v_{\min}'(l) = 1 + s \ge 1 > 0.$$
     三者在 $l = \tfrac{1}{2}$ 处均连续，故 $R(l), G(l), B(l)$ 在 $[0, 1]$ 上全部**单调不减**。
  2. **对比度 $C_w(L)$ 的单调不增性**：`Math.round(255 * v)` 保单调；WCAG 2.1 分段线性化函数 $\phi(c) = \begin{cases} c/12.92, & c \le 0.03928 \\ ((c+0.055)/1.055)^{2.4}, & c > 0.03928 \end{cases}$ 在 $[0, 1]$ 上严格单调递增；相对亮度 $Y = 0.2126\phi(R/255) + 0.7152\phi(G/255) + 0.0722\phi(B/255)$ 系数全正，故 $Y(L)$ 对整数亮度 $L$ 单调不减，从而 $C_w(L) = \frac{1.05}{Y(L) + 0.05}$ 在 $[0, 100]$ 上**单调不增**。
  3. **二分最优性与 7 步必停**：若原色已满足 $C_w \ge 3.8$，直接返回；否则若 $l_0 \le 8$，由于 $\text{round}(\frac{\max+\min}{2}\cdot 100) \le 8 \implies \max < 0.17$，8-bit 通道上界 $\le 43$，即便取最亮灰 $(43, 43, 43)$ 其白字对比度仍有 $C_w = 14.1590 > 3.8$（实际不可能触发 $< 3.8$ 分支）。当 $l_0 \ge 9$ 时，二分在整数闭区间 $[8, l_0 - 1] \subseteq [8, 99]$（长度至多 $92$，最多不超过 $[8, 100]$ 的 $93$ 个整数）上执行 `lo = mid + 1` 或 `hi = mid - 1`，每次将搜索空间减半，故至多 $\lceil \log_2 93 \rceil = 7$ 步必终止，且依据 $C_w(L)$ 单调不增性精确找到 $[8, l_0 - 1]$ 内满足 $C_w(L) \ge 3.8$ 的最大整数亮度 $L^*$。
  4. **兜底安全界**：若 $L = 8\%$（即 $nl = 0.08$），对任意 $(H, S)$ 有 $C(0.08) = 0.16s \le 0.16$，最大通道 $v_{\max}(0.08) \le 0.08 + 0.08 = 0.16$，量化后每通道至多 $\text{round}(0.16 \times 255) = 41$。取最不利全通道上限 $(41, 41, 41)$，线性化值 $\phi(41/255) \approx 0.022174$，故 $C_w(8) \ge \frac{1.05}{0.022174 + 0.05} = 14.5482 > 3.8$。因此即使二分未命中，兜底 `hslToRgbPacked(h, s, 8)` 也恒满足 $C_w \ge 3.8$。$\blacksquare$
- **(d) 源码与 PBT 守卫**：[`public/js/color-utils.js`](file:///mnt/ssd/services/card-storyboard/public/js/color-utils.js) (`ensureWhiteTextReadableHex`, `hslToRgbPacked`, `whiteContrastPacked`)；PBT 守卫见 [`test/pbt-invariants.test.mjs`](file:///mnt/ssd/services/card-storyboard/test/pbt-invariants.test.mjs) (`I-M1`) 与 [`test/pbt-history-bugs.test.mjs`](file:///mnt/ssd/services/card-storyboard/test/pbt-history-bugs.test.mjs) (`#9`)。

---

### 2.5 $\mathcal{I}_{\text{undo}}$：可逆增量补丁的并发交换律与顺序一致性

- **(a) 一句话白话直觉**：多人协同的时候，你在改卡片 A、同事在改卡片 B，哪怕同事刚同步了一轮新状态过来，你按 Ctrl+Z 撤销时，只把卡片 A 退回原样，绝不会把同事刚改好的卡片 B 顺带抹掉；删卡或排序后按撤销，卡片也总能精确回到原位置。
- **(b) 形式化陈述**：设项目快照空间为 $\mathcal{S}$，每张卡片由唯一 `cardId` 标识。记本地编辑产生的增量补丁为 $\Delta_L = (\text{fields}_L, \text{upserts}_L, \text{inserts}_L, \text{deletes}_L, \text{order}_L)$，其涉及的卡片 ID 集合为 $L$、顶层字段键集合为 $F_L$；远程协作者同期产生的状态变更记为 $\Delta_R$，涉及卡片集 $R$ 与顶层字段集 $F_R$。若二者作用域不相交，即：
  $$L \cap R = \emptyset \;\land\; F_L \cap F_R = \emptyset,$$
  且记 $\text{apply}(S, \Delta, \text{dir})$ 为 `applyPatch(S, \Delta, \text{dir})`。则：
  1. **逆运算完备性（无并发干扰时）**：对任意由 `computePatch(S_0, S_1)` 生成的 $\Delta$，有 $\text{apply}(S_1, \Delta, \text{'undo'}) = S_0$ 且 $\text{apply}(S_0, \Delta, \text{'redo'}) = S_1$；
  2. **并发交换律**：先合入远程基线（`syncRemoteBase`）再本地撤销，等价于先本地撤销再合入远程修改：
     $$\text{apply}\big(\text{apply}(S, \Delta_R, \text{'redo'}),\, \Delta_L,\, \text{'undo'}\big) = \text{apply}\big(\text{apply}(S, \Delta_L, \text{'undo'}),\, \Delta_R,\, \text{'redo'}\big).$$
- **(c) 严谨证明**：
  1. **逆运算完备性（含 `order` 与锚点恢复顺序）**：在 `computePatch(prev, next)` 中，保留卡片集合为 $K = \text{ids}(\text{prev}) \cap \text{ids}(\text{next})$。`order.prevIds` 与 `order.nextIds` 仅记录 $K$ 在前后快照中的相对次序；对于 `inserts`（属于 $\text{next} \setminus \text{prev}$）与 `deletes`（属于 $\text{prev} \setminus \text{next}$），`anchorsFor` 记录的 `afterCardId` 与 `beforeCardId` 均仅从保留集 $K$ 中选取（`retainedMap.has(nid)`）。
     执行 `applyPatch(base, patch, direction)` 时遵循严格的五步管线：
     - (1) 按 `patch.fields` 恢复顶层字段；
     - (2) 移除反方向的增量卡片（撤销时删 `inserts`，重做时删 `deletes`），此时剩余卡片恰好为 $K$（无并发时）；
     - (3) 按 `cardId` 替换 `upserts` 中的卡片内容；
     - (4) **先于插入重排**：仅在匹配 `targetSet`（即 $K$）的槽位上把卡片按 `prevIds`（撤销）或 `nextIds`（重做）顺序回填；
     - (5) **再按锚点恢复**：遍历待恢复列表（撤销时为 `deletes`，重做时为 `inserts`），调用 `insertCard` 依据处于正确次序的锚点 `afterCardId` / `beforeCardId`（或受限于 `[0, shots.length]` 的后备下标）插回列表。
     因为锚点卡片已在第 (4) 步恢复至目标顺序，第 (5) 步逐个回插后，整个序列的元素内容与全局次序完全还原为 $S_0$（或 $S_1$）。
  2. **并发交换律**：`syncRemoteBase(S_remote)` 更新 `currentBase` 时不清空 `past`/`future` 历史栈（修复了 `I-C1`）。由于 $F_L \cap F_R = \emptyset$，步骤 (1) 对顶层字段的操作相互独立可交换；由于 $L \cap R = \emptyset$，步骤 (2)(3) 仅按 `cardId` 匹配 $L$ 中的卡片，对 $R$ 中卡片是恒等映射；步骤 (4) 仅重排 `targetSet` $\subseteq L$ 所在槽位，不改动任何非 `targetSet` 卡片（包括 $R$ 中新增卡片）在序列中的相对槽位归属；步骤 (5) 通过 `cardId` 锚点定位插入，只要锚点仍在序列中，插入位置仅取决于 $L$ 的局部邻接关系。因此两路补丁作用域完全正交，满足严格交换律。此外，`public/script.js` 的 `performUndo`/`performRedo` 在提交前会对照 `lastSyncedSnapshot` 与 `remoteItemLocks` 检查是否存在 $L \cap R \ne \emptyset$（`I-C2`），从而在有真正冲突时拒绝静默覆盖。$\blacksquare$
- **(d) 源码与 PBT 守卫**：[`public/js/history.js`](file:///mnt/ssd/services/card-storyboard/public/js/history.js) (`createProjectHistory`, `applyPatch`, `syncRemoteBase`)、[`public/script.js`](file:///mnt/ssd/services/card-storyboard/public/script.js) (`performUndo`, `performRedo`)；PBT 守卫见 [`test/pbt-invariants.test.mjs`](file:///mnt/ssd/services/card-storyboard/test/pbt-invariants.test.mjs) (`I-C1`, `I-C2`) 与 [`test/pbt-history-bugs.test.mjs`](file:///mnt/ssd/services/card-storyboard/test/pbt-history-bugs.test.mjs) (`#35a-e`)。

---

### 2.6 $\mathcal{I}_{\text{overlap}}$：拍摄日程时间冲突的精确两遍 $O(K)$ 充要定理

- **(a) 一句话白话直觉**：以前只拿“当前项和上一项”比时间，结果如果第 1 项占了一整上午（09:00–12:00），第 2 项（10:00–10:30）和第 3 项（11:00–11:30）都插在中间，第 3 项就会漏报冲突。改成左到右扫一遍记录“前面最晚几点结束”、右到左再扫一遍记录“后面最早几点开始”，只用两次线性扫描就能做到和两两全检一模一样、零漏报。
- **(b) 形式化陈述**：设日程某天有效时间区间序列（已过滤非法时段，满足 $\forall k,\; s_k < e_k$）为 $V = [(s_0, e_0), \dots, (s_{K-1}, e_{K-1})]$。定义两遍扫描算法 `overlapItemIds(day)` 返回集合：
  $$O(V) = \Big\{ p \in \{0,\dots,K-1\} \;\Big|\; s_p < \max_{i < p} e_i \;\lor\; \min_{j > p} s_j < e_p \Big\}.$$
  若日程项按开始时间非降序排列（$s_0 \le s_1 \le \dots \le s_{K-1}$），则对任意项 $p$：
  $$p \in O(V) \iff \exists q \ne p,\; \max(s_p, s_q) < \min(e_p, e_q) \quad \text{（与 } O(K^2) \text{ 全对碰撞检测完全等价）}.$$
  且即使在表行任意排列下，$O(V)$ 也精确识别全部满足 $\exists i < p,\, s_p < e_i$ 或 $\exists j > p,\, s_j < e_p$ 的重叠或时间倒序冲突项，时间复杂度 $\Theta(K)$、额外空间 $O(K)$（不含输出仅 $O(1)$ 标量）。
- **(c) 严谨证明**：
  - **($\Rightarrow$) 充分性**：设 $p \in O(V)$，且 $s_0 \le \dots \le s_{K-1}$。
    - 情形 1：$s_p < \max_{i < p} e_i$，则存在 $i < p$ 使得 $s_p < e_i$。由单调性及区间合法性有 $s_i \le s_p < e_p$。从而 $\max(s_i, s_p) = s_p < \min(e_i, e_p)$，即 $(s_i, e_i)$ 与 $(s_p, e_p)$ 真重叠。
    - 情形 2：$\min_{j > p} s_j < e_p$，则存在 $j > p$ 使得 $s_j < e_p$。由单调性及合法性有 $s_p \le s_j < e_j$。从而 $\max(s_p, s_j) = s_j < \min(e_p, e_j)$，即 $(s_p, e_p)$ 与 $(s_j, e_j)$ 真重叠。
  - **($\Leftarrow$) 必要性**：设存在 $q \ne p$ 使 $(s_p, e_p)$ 与 $(s_q, e_q)$ 重叠，即 $s_p < e_q \land s_q < e_p$。
    - 若 $q < p$，则 $s_p < e_q \le \max_{i < p} e_i$，故第一遍扫描（左→右）必将 $p$ 加入 $O(V)$；
    - 若 $q > p$，则 $\min_{j > p} s_j \le s_q < e_p$，故第二遍扫描（右→左）必将 $p$ 加入 $O(V)$。
  - **复杂度**：两层 `for` 循环各遍历 `valid` 一次，仅维护两个标量 `maxEnd` 与 `minStart`，总耗时严格为 $\Theta(K)$。若行序被手动拖乱（出现 $i < j$ 但 $s_j < s_i < e_i$），第一遍扫描仍满足 $s_j < e_i$，同时对表内时间倒挂给出警告。$\blacksquare$
- **(d) 源码与 PBT 守卫**：[`public/js/rundown.js`](file:///mnt/ssd/services/card-storyboard/public/js/rundown.js) (`overlapItemIds`)；PBT 守卫见 [`test/pbt-invariants.test.mjs`](file:///mnt/ssd/services/card-storyboard/test/pbt-invariants.test.mjs) (`I-C21`)。

---

### 2.7 $\mathcal{I}_{\text{rate}}$：登录限流 `Retry-After` 完备性与活性定理

- **(a) 一句话白话直觉**：以前算重试等待秒数时错误地拿“账号窗口”和“IP 窗口”里更早过期的那个时间算，导致用户老老实实等完 `Retry-After` 秒后再次登录还是被挡在门外。改成取两个被触发封禁窗口里“最晚解封”的那个时间后，只要按提示等够秒数再来，下一次一定能放行。
- **(b) 形式化陈述**：设限流窗口为 $W = \text{windowMs} > 0$，账号维度与 IP 维度窗口起始时间及失败计数分别为 $(t_a, f_a)$ 与 $(t_{ip}, f_{ip})$，阈值分别为 $L_a, L_{ip}$。在时刻 $t$ 调用 `LoginRateLimiter.check(ip, username, t)`：
  - 账号超限谓词：$B_a(t) \iff (t - t_a < W) \land (f_a \ge L_a)$，其解封时刻 $u_a = t_a + W$；
  - IP 超限谓词：$B_{ip}(t) \iff (t - t_{ip} < W) \land (f_{ip} \ge L_{ip})$，其解封时刻 $u_{ip} = t_{ip} + W$。
  若 $B_a(t) \lor B_{ip}(t)$ 为真，算法令：
  $$\text{retryAt} = \max\big(B_a(t) ? u_a : 0,\;\; B_{ip}(t) ? u_{ip} : 0\big), \qquad \text{retryAfterSeconds} = \max\Big(1,\; \Big\lceil \frac{\text{retryAt} - t}{1000} \Big\rceil\Big).$$
  **活性定理**：假设期间无新失败写入，客户端等待 `retryAfterSeconds` 秒后在时刻 $t' = t + 1000 \cdot \text{retryAfterSeconds}$ 重试，必有 `check(ip, username, t').allowed === true`。
- **(c) 严谨证明**：
  由 $B_a(t) \lor B_{ip}(t)$ 为真可知至少一个活跃封禁窗口存在，设实际生效的解封上界为 $U_{\max} = \max(\{u_a \mid B_a(t)\} \cup \{u_{ip} \mid B_{ip}(t)\}) = \text{retryAt} > t$。
  根据上取整不等式 $\lceil x \rceil \ge x$ 与 $\text{retryAfterSeconds} \ge \lceil (\text{retryAt} - t)/1000 \rceil$：
  $$t' = t + 1000 \cdot \text{retryAfterSeconds} \ge t + 1000 \cdot \frac{\text{retryAt} - t}{1000} = \text{retryAt} = U_{\max}.$$
  于是对每个曾处于封禁态的维度 $d \in \{a, ip\}$（满足 $B_d(t)$），都有：
  $$t' \ge U_{\max} \ge u_d = t_d + W \implies t' - t_d \ge W.$$
  在 `peekActive(key, t')` 中，条件 `t' - entry.startedAt < this.windowMs` 为假，返回 `null`；至于原本未触发封禁的维度（$\neg B_d(t)$），失败次数本身低于阈值且期间无新失败，`peekActive` 若存在仍不超限。因此 $B_a(t') = \text{false} \land B_{ip}(t') = \text{false}$，`check` 必然返回 `{ allowed: true, retryAfterSeconds: 0 }`，彻底消除了原 `Math.min(accountEntry.startedAt, ipEntry.startedAt)` 导致的 `I-C14` 假解封死锁反例。$\blacksquare$
- **(d) 源码与 PBT 守卫**：[`lib/security.js`](file:///mnt/ssd/services/card-storyboard/lib/security.js) (`LoginRateLimiter.check`)；PBT 守卫见 [`test/pbt-invariants.test.mjs`](file:///mnt/ssd/services/card-storyboard/test/pbt-invariants.test.mjs) (`I-C14`)。

---

### 2.8 $\mathcal{I}_{\text{lru}}$ 与 $\mathcal{I}_{\text{wal}}$：图片恢复缓存内存上界与 SQLite WAL 恢复一致性

- **(a) 一句话白话直觉**：（1）浏览器本地图片恢复缓存像一个有硬性容量锁的储物柜，单件超大件和非图片根本进不来，每放一件就按顺序淘汰最老的，内存占用永远锁死在上限以内；（2）恢复 SQLite 备份时，必须先把旧库残留的 `-wal` 和 `-shm` 日志文件清干净再落盘，防止 SQLite 打开新库时把旧事务日志回放上去把刚恢复的备份搞坏。
- **(b) 形式化陈述**：
  1. **$\mathcal{I}_{\text{lru}}$（`createImageRecoveryCache`）**：设 `maxBytes = Math.max(1024 * 1024, Number(options.maxBytes) || 64 MiB)`，缓存映射为有序表 $E$（键为规范化字符串 $k$，值为 $(v, b)$，其中 $b = 2 \cdot v.\text{length}$ 为 UTF-16 精确字节数）。对任意操作序列 $\sigma \in \{\text{set}, \text{get}, \text{delete}, \text{clear}\}^*$，定义状态不变量：
     $$\mathcal{I}_{\text{lru}}(E, \text{totalBytes}) \iff \Big(\text{totalBytes} = \sum_{(v,b) \in E} 2|v| \le \text{maxBytes}\Big) \;\land\; \Big(\forall (v, b) \in E,\; v.\text{startsWith}(\text{'data:image/'})\Big).$$
  2. **$\mathcal{I}_{\text{wal}}$（`restoreDatabase`）**：设备份文件 $B$ 与目标数据库路径 $D$，若 `restoreDatabase({ databasePath: D, backupPath: B })` 成功返回，则：
     - 若存在 `${B}.sha256`，则 $\text{SHA256}(B)$ 与其一致且 `PRAGMA integrity_check` 返回唯一 `'ok'`；
     - 覆盖 $D$ 之前，旧旁路文件 `${D}-wal` 与 `${D}-shm` 已被原子移除，打开恢复后的 $D$ 不会重放任何恢复前残留在旧 `-wal` 中的事务帧，且数据指纹与 $B$ 完全一致。
- **(c) 严谨证明**：
  1. **对操作迹 $\sigma$ 归纳证明 $\mathcal{I}_{\text{lru}}$**：
     - 初始态：$E = \emptyset$，$\text{totalBytes} = 0 \le \text{maxBytes}$，成立。
     - `set(imageId, dataUrl)`：先校验非空规范化 `key`、类型及 `dataUrl.startsWith('data:image/')`，且拒绝单条 `bytes = dataUrl.length * 2 > maxBytes` 的超限数据（直接返回 `false`，状态不变）。通过后先执行 `deleteKey(key)` 扣除旧值字节（保证不重复计费），插入新条目并累加 `totalBytes += bytes`；随后按 `Map` 插入顺序（即 LRU 最久未用序）逐个弹出队头条目直到 `totalBytes <= maxBytes`（跳过刚插入的 `key` 本身，因 `bytes <= maxBytes`，最终最多仅剩新条目一条时必有 `totalBytes = bytes <= maxBytes`）。
     - `get(imageId)`：命中时通过 `entries.delete(key); entries.set(key, entry)` 将该键移至队尾刷新最近使用序，不改变 `totalBytes` 与条目集合。
     - `delete(imageId)` / `clear()`：分别精确扣除对应 `existing.bytes` 或归零。故 $\mathcal{I}_{\text{lru}}$ 对任意长度随机操作序列恒成立。
  2. **证明 $\mathcal{I}_{\text{wal}}$**：在 `restoreDatabase` 中，先计算并比对 `${backupPath}.sha256`，再以只读模式跑 `PRAGMA integrity_check` 验证备份自身无损坏；随后通过 `createBackup`（内部执行 `VACUUM INTO`，自动将当前库的 `-wal` 已提交页合并进安全冷备）保护现状；接着将备份拷贝至临时文件 `temporaryPath`，重命名原库至 `replacedPath`，并在 `renameSync(temporaryPath, resolvedDatabase)` **之前**对 `-wal`、`-shm` 强制执行 `unlinkSync`（忽略 `ENOENT`）。由于新库文件落位时不存在任何同前缀 `-wal`/`-shm` 旁路文件，SQLite 下次打开 `resolvedDatabase` 时无旧日志可重放，从而保证恢复态与经校验的备份文件比特级一致；若中间步骤抛错，异常分支回滚恢复 `replacedPath`。$\blacksquare$
- **(d) 源码与 PBT 守卫**：[`public/js/image-recovery-cache.js`](file:///mnt/ssd/services/card-storyboard/public/js/image-recovery-cache.js) (`createImageRecoveryCache`)、[`lib/schema.js`](file:///mnt/ssd/services/card-storyboard/lib/schema.js) (`restoreDatabase`)；PBT 守卫见 [`test/pbt-invariants.test.mjs`](file:///mnt/ssd/services/card-storyboard/test/pbt-invariants.test.mjs) (`I-M4`) 与 [`test/pbt-history-bugs.test.mjs`](file:///mnt/ssd/services/card-storyboard/test/pbt-history-bugs.test.mjs) (`#20 & #21`, `#28`)。

---

## 第 3 章：全部 42 条隐式不变量与 36 个基线反例闭环台账

下表逐条记录 [`test/pbt-invariants.test.mjs`](file:///mnt/ssd/services/card-storyboard/test/pbt-invariants.test.mjs) 中的全部 42 条不变量守卫（6 条核心数学不变量 `I-M1..I-M6` + 36 条基线可执行反例 `I-C1..I-C35`），当前均为 `已验证通过`：

| 编号 | 所属模块 | 不变量说明 | 修复阶段与提交 | 状态 |
| --- | --- | --- | --- | --- |
| `I-M1` | `public/js/color-utils.js` | `ensureWhiteTextReadableHex` 在 200 组随机 hex 与极值色上保证对比度 $\ge 3.8$ 且必停 | Stage 1 基线建立 (`9f57f7b`) | 已验证通过 |
| `I-M2` | `lib/security.js` | `normalizeUsername` 与 `validatePassword`（Unicode 字符数与 UTF-8 字节上限）边界不变量 | Stage 1 基线建立 (`9f57f7b`) | 已验证通过 |
| `I-M3` | `lib/security.js` | `parseCookies` / `serializeCookie` 编解码往返一致不变量 | Stage 1 基线建立 (`9f57f7b`) | 已验证通过 |
| `I-M4` | `public/js/image-recovery-cache.js` | 100 组随机操作序列下 `totalBytes === sum(2 * v.length) <= maxBytes` 严格成立 | Stage 1 基线建立 (`9f57f7b`) | 已验证通过 |
| `I-M5` | `lib/schema.js` | `normalizeSingleIdShotUnits` 幂等、无 `groupId`、同场极大连续划分不变量 | Stage 1 基线建立 (`9f57f7b`) | 已验证通过 |
| `I-M6` | `public/js/router.js` | `normalizeProjectId` 严格正整数解析与非法输入拒收不变量 | Stage 1 基线建立 (`9f57f7b`) | 已验证通过 |
| `I-C1` | `public/js/history.js` | 撤销后保留远程同步基线（`syncRemoteBase` 后 `undo` 不误重置 `currentBase`） | Stage 3 (`8c657cc`) | 已验证通过 |
| `I-C2` | `public/script.js` | 个人撤销不仅查实时远程锁，还需校验目标卡片是否已被远程改写 | Stage 5 (`fd78e45`) | 已验证通过 |
| `I-C3` | `server.js` | 旧版整项目 `PUT` 锁与协同项锁 `PATCH /ops` 双向互斥 | Stage 2 (`d74f818`) | 已验证通过 |
| `I-C4` | `public/js/collab.js` + `server.js` | 超过 200 张卡片的批量操作分片持久化（`sendOps` 分批不超限） | Stage 2 (`d74f818`) | 已验证通过 |
| `I-C5` | `server.js` | `reorder-items` 重排不得静默拆分或篡改他人锁定卡片的 `shotUnitId` | Stage 2 (`d74f818`) | 已验证通过 |
| `I-C6` | `lib/schema.js` | `normalizeSingleIdShotUnits` 拆分非连续分组时保留尾段极大连续子组（如 `[B, C]`） | Stage 2 (`d74f818`) | 已验证通过 |
| `I-C7` | `public/script.js` | `claimCardLock` 与释放定时器按 `itemKey` 独立追踪，禁止单标量 `focusReleaseTimer` 互相覆盖 | Stage 5 (`fd78e45`) | 已验证通过 |
| `I-C8` | `public/js/collab.js` | `claimLock` 异步返回前若已切换项目，不得将旧项目锁写入新项目 `heldLocks` | Stage 3 (`8c657cc`) | 已验证通过 |
| `I-C9` | `public/script.js` | `saveState().finally()` 不得以 `lockBlockedItemKeys.size === 0` 阻断未锁脏卡重试保存 | Stage 5 (`fd78e45`) | 已验证通过 |
| `I-C10` | `server.js` | SSE 锁状态广播不得把请求者局部视角 `isMine: true` 广播给其他协作者 | Stage 2 (`d74f818`) | 已验证通过 |
| `I-C11` | `public/script.js` | `handleCollabInit` 必须检测 `data.version > currentProject.version` 并重拉漏掉的更新 | Stage 5 (`fd78e45`) | 已验证通过 |
| `I-C12` | `public/script.js` | `applyRemoteProjectUpdate` 在 Rundown 视图打开时必须同步刷新日程控制器状态 | Stage 5 (`fd78e45`) | 已验证通过 |
| `I-C14` | `lib/security.js` | `LoginRateLimiter.check` 的 `Retry-After` 保证等满提示秒数后必然解封 | Stage 2 (`d74f818`) | 已验证通过 |
| `I-C15a` | `public/js/collab.js` | `computeProjectDiffOps` 图像比较（`data:` vs `/api/...`）左右对称 | Stage 3 (`8c657cc`) | 已验证通过 |
| `I-C15b` | `public/js/collab.js` | `computeProjectDiffOps` 生成的 `beforeCardId` 锚点必须指向服务端已存在的卡片 | Stage 3 (`8c657cc`) | 已验证通过 |
| `I-C16` | `public/script.js` | `buildCardInsertTriggers` 场尾 `+` 插入触发器不得锚定到下一场首张卡片 | Stage 5 (`fd78e45`) | 已验证通过 |
| `I-C17` | `public/script.js` | 场次/全片总时长汇总不得重复计入同组隐藏的非首张卡片 | Stage 5 (`fd78e45`) | 已验证通过 |
| `I-C18` | `public/script.js` | `removeOnlyLeadingSceneDividerIfNeeded` 扫描网格子元素时排除 `.card-insert-layer` | Stage 5 (`fd78e45`) | 已验证通过 |
| `I-C19` | `public/script.js` | `applyEditorAccess` 只读模式下不得禁用分场折叠开关 `.scene-divider-toggle-btn` | Stage 5 (`fd78e45`) | 已验证通过 |
| `I-C20` | `public/js/rundown.js` | `renderPool` 计算未排班镜头数过滤悬空 ID，永不为负且已排数 $\le$ 总镜头数 | Stage 4 (`933a05e`) | 已验证通过 |
| `I-C21` | `public/js/rundown.js` | `overlapItemIds` 两遍线性扫描捕获非相邻/嵌套区间冲突 | Stage 4 (`933a05e`) | 已验证通过 |
| `I-C22` | `public/js/rundown.js` | `addEvent` 不使用 `.rundown-event-title:last-of-type`，重复日期检测忽略空日期 | Stage 4 (`933a05e`) | 已验证通过 |
| `I-C23` | `public/script.js` | 新建空项目自动预填 5 张初始卡且未保存时打开 Rundown 必须反映这 5 张卡 | Stage 5 (`fd78e45`) | 已验证通过 |
| `I-C24` | `public/script.js` | `handleMobileViewChange` 切回桌面端时重置 `rundownLockHeld`/`orderLockHeld` 并恢复协同状态条 | Stage 5 (`fd78e45`) | 已验证通过 |
| `I-C25` | `public/js/image-utils.js` | 透明 PNG 转码 JPEG 前先铺白底 `#ffffff`，避免透明通道变纯黑 | Stage 3 (`8c657cc`) | 已验证通过 |
| `I-C26` | `public/vendor/sortable-lite.js` | `onDragOver` 避免无意义的 `insertBefore` 重排且不再跨 X/Y 轴使用 `\|\|` | Stage 3 (`8c657cc`) | 已验证通过 |
| `I-C27a` | `server.js` | `backupDatabase` 同秒内连续调用不因文件名碰撞导致 `VACUUM INTO` 失败 | Stage 2 (`d74f818`) | 已验证通过 |
| `I-C27b` | `server.js` | 用户更新 `displayName` / `avatar` 后实时同步到活跃 SSE 协作者列表 | Stage 2 (`d74f818`) | 已验证通过 |
| `I-C28` | `public/style.css` | 暗色模式 `.home-search:focus` 覆盖浅底背景，且 `.pinned.no-preview` 优先级胜过亮色规则 | Stage 6 (`280be20`) | 已验证通过 |
| `I-C29` | `public/style.css` | `.rundown-mobile-day-chip` 胶囊圆角选择器优先级 $\ge$ `.rundown-view button` | Stage 6 (`280be20`) | 已验证通过 |
| `I-C30` | `public/style.css` | `.shot-card.is-remote-locked` 不与多选 `::after` 冲突且 `z-index > 40`（高于 `.shot-header`） | Stage 6 (`280be20`) | 已验证通过 |
| `I-C31` | `public/style.css` | 响应式 `@media (max-width)` 限定 `screen and`，`@media print` 隐藏 `.rundown-view` 与弹窗遮罩 | Stage 6 (`280be20`) | 已验证通过 |
| `I-C32` | `public/style.css` | 移动端 `.home-main` 与 `.clipboard-toast` 适配 `env(safe-area-inset-bottom)` 安全区 | Stage 6 (`280be20`) | 已验证通过 |
| `I-C33` | `public/script.js` | `addShot(true)` 入场动画完成后清理内联 `opacity`/`transform`/`transition` | Stage 5 (`fd78e45`) | 已验证通过 |
| `I-C34` | `public/index.html` | HTML 中不存在 `<img src="">` 空属性，且 `<button>` 内不嵌套 `<div>` | Stage 6 (`280be20`) | 已验证通过 |
| `I-C35` | `public/js/rundown.js` + `public/script.js` | `setReadOnly(same)` 幂等空操作；`addShot` 避免逐字段 `requestAnimationFrame` 瀑布重排 | Stage 5 (`fd78e45`) | 已验证通过 |

---

## 第 4 章：37 组历史 Bug 属性测试覆盖索引

仓库 94 个历史 commit 中经考古确认存在 37 组独立历史缺陷（`#4 adcc933` 经核验为空提交），全部对应至 [`test/pbt-history-bugs.test.mjs`](file:///mnt/ssd/services/card-storyboard/test/pbt-history-bugs.test.mjs) 中的 **21 条测试**：

| 序号 | 覆盖历史 Bug 编号与源 Commit | 测试用例名称（`test/pbt-history-bugs.test.mjs`） | 所在行号 | 核心验证方法 |
| ---: | --- | --- | ---: | --- |
| 1 | `#1` (`650c8ea`), `#16a` (`7e15956`) | CSS 背景网格由 `body` 单一持有，`.home-main` 与 `.rundown-view` 保持透明 | L205 | CSS AST/规则静态校验 |
| 2 | `#2` (`88a7d5e`), `#3` (`5cb0778`) | 卡片时长输入与控件圆角在屏幕主题与 `@media print` 下保持一致 | L238 | CSS 媒体块属性校验 |
| 3 | `#5` (`2070a28`, `47ba4dc`) | 单管理员存活、提权/停用/删管理员防护与项目所有权原子移交 | L261 | 随机操作序列 `forAllAsync` PBT |
| 4 | `#6` (`99018fa`), `#10c` (`588b5fe`) | 休眠/节流后未易手过期租约自动续租；被抢占锁返回 423 及持锁人信息 | L370 | 真实 HTTP 租约竞争测试 |
| 5 | `#7` (`99e374a`) | 管理员列表界面通过 `!user.isAdmin` 过滤管理员账号 | L431 | `public/js/auth.js` 契约校验 |
| 6 | `#8` (`d9afecf`) | 按归属者隔离的默认项目命名精准取 $\text{mex}(\ge 1)$ | L439 | 随机已占名集合 `forAllAsync` PBT |
| 7 | `#9` (`566e70d`) | `normalizeSceneHeaderColor` 幂等、`#64748b -> #fffdf8` 迁移与 WCAG $\ge 3.8$ | L506 | 随机颜色 `forAll` PBT |
| 8 | `#10a-b` (`588b5fe`), `#11` (`5b6f30d`), `#12` (`d6f6e72`) | 悬停 `isConnected` 守卫、图片粘贴气泡、只读控件、顶栏边框 | L539 | 前端源码与样式契约校验 |
| 9 | `#13` (`ff7049f`), `#38c` (`884a93a`) | `normalizeSingleIdShotUnits` 消 `groupId`、同场连续、取消 3 卡上限、幂等 | L567 | 随机分镜序列 `forAll` PBT |
| 10 | `#14` (`cbd4234`) | Rundown 保留富文本颜色并转义纯文本（不以 `/` 错误拼接） | L672 | 随机文本与颜色 `forAll` PBT |
| 11 | `#15` (`2ff99ea`), `#16b` (`7e15956`), `#17` (`71fd7e3`) | 保存状态可见性、Rundown 暗色模式、镜头字段顺序、全幅 SVG 图标 | L713 | HTML/CSS/JS 契约校验 |
| 12 | `#18` (`bb5128a`) | 实时 HTTP `Origin`/代理 Host 校验与前端 403/401 区分处理 | L759 | HTTP 服务 `forAllAsync` PBT |
| 13 | `#19` (`7138b68`), `#27` (`74357dd`), `#29` (`865ce0b`) | 启动脚本检测监听套接字 `-nP -sTCP:LISTEN` 与 `STORYBOARD_ALLOWED_ORIGINS` | L850 | 运维/部署配置契约校验 |
| 14 | `#20` (`424e0c8`), `#21` (`1c6a8a9`) | SQLite `WAL` + 外键开启，`restoreDatabase` 清除旧 `-wal`/`-shm` 防脏回放 | L863 | 随机数据与 WAL 恢复 `forAllAsync` PBT |
| 15 | `#22` (`f98b23f`), `#35f` (`2441a78`), `#23` (`3d3e9f7`) | 网格查询排除浮层节点与 `paginatePrintCards` 分页完备性 | L933 | 随机卡组与行列 `forAll` PBT |
| 16 | `#24` (`b4faa1d`), `#25` (`d923392`), `#26` (`3263bac`), `#31` (`701c643`) | 组框亚像素几何、`is-group-first` 序、`2*(R-1)` 折行带、`ResizeObserver` 集合 | L981 | 几何与 DOM 观察契约校验 |
| 17 | `#28` (`1b9a88b`) | 图片恢复缓存 LRU 淘汰、UTF-16 字节核算、`get()` 刷新与非图载荷拒收 | L1032 | 随机容量 Trace `forAll` PBT |
| 18 | `#30` (`018a015`), `#32` (`6d74f04`), `#33` (`354c8eb`), `#34` (`40e95f0`), `#36` (`0994c31`), `#37` (`6bbeb39`) | 移动端自适应、UI 交互与协同头像排序（当前用户置顶） | L1104 | 多文件契约校验 |
| 19 | `#35a-e` (`2441a78`) | 个人撤销跨远程同步隔离局部编辑、`computeProjectDiffOps` 防假重排/换图、`script.js` 守卫 | L1170 | 随机并发编辑 `forAll` PBT |
| 20 | `#38a-b` (`884a93a`) | Safari PDF 冻结守卫（`beforeprint`、`pauseStream`/`resumeStream`、`computeUploadImageSize`） | L1321 | 前端守卫与上传尺寸缩放校验 |
| 21 | `#38a-b` & 历史 Schema 矩阵 | `v0..v9 -> v10` 全版本无损迁移、空外键检查与零图片漂移 | L1399 | 10 版本全矩阵独立迁移实测 |

---

## 第 5 章：阶段提交记录与可复现验证命令

### 5.1 阶段本地提交记录

| 阶段 | Commit Hash | 摘要 | 关键里程碑 |
| --- | --- | --- | --- |
| Stage 1 | `9f57f7b` | 建立零依赖 PBT 引擎、37 组历史 Bug 回归、42 条隐式不变量与性能基线 | 基线建档（`6/42` 数学不变量通过，36 条反例可执行复现） |
| Stage 2 | `d74f818` | 后端反例根治、缓存与 SQL 提速及代码精简 38% | 修复 8 条后端反例（`I-C3..I-C6, I-C10, I-C14, I-C27a/b`），后端 `3,183 -> 1,989` |
| Stage 3 | `8c657cc` | 优化 history / collab / color / image / sortable 引擎并修复 6 条不变量 | 修复 6 条前端引擎反例（`I-C1, I-C8, I-C15a/b, I-C25, I-C26`） |
| Stage 4 | `933a05e` | 优化 rundown / auth / sharing / router / api / perf 并修复 3 条不变量 | 修复 3 条 Rundown 反例（`I-C20, I-C21, I-C22`） |
| Stage 5 | `fd78e45` | `script.js` 减半、默认增量 SSE、修复 13 条编辑器不变量 | `script.js` `7,629 -> 3,599`，修复 `I-C2, I-C7, I-C9, I-C11, I-C12, I-C16..I-C19, I-C23, I-C24, I-C33, I-C35` |
| Stage 6 | `280be20` | CSS/HTML 扁平化减重 70%，修复最后 6 条不变量 | 修复 `I-C28..I-C32, I-C34`，实现 **42 / 42 全绿** |
| Stage 7 | *当前工作区* | 增强 `test/helpers/pbt.mjs` 环境扩展率并沉淀本证明与台账文档 | `PBT_RUNS=500` 实测放大验证与形式化文档归档 |

### 5.2 可复现零依赖验证命令

以下命令在仓库根目录执行（需确保 Node v26 位于 `PATH` 中，零第三方依赖）：

```bash
# 1. 全量语法静态检查（覆盖 server.js、lib/* 与全部前端模块）
npm run check

# 2. 标准全套单元测试 + 历史 Bug PBT + 不变量基线检查
npm test

# 3. 强制全量 42 条隐式不变量严格通过（不允许任何 knownBrokenInBaseline 跳过）
CHECK_ALL_INVARIANTS=1 npm test

# 4. 高强度 500 次属性抽样放大验证（63 条 PBT 回归与不变量守卫）
PBT_RUNS=500 CHECK_ALL_INVARIANTS=1 node --test test/pbt-history-bugs.test.mjs test/pbt-invariants.test.mjs

# 5. 核心热路径与静态资源压缩传输压测（需 --expose-gc 以采集精确堆增量）
node --expose-gc scripts/perf-baseline.mjs
```
