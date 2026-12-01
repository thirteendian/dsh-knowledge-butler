# 学习面板与学习脉络图

## 边界与验收口径

`47-learning.js` 仍是**纯展示组件**：它只吃 DTO、只抛回调，不读 `KBApi`、不发请求、不自己推算掌握状态。所有网络请求、状态管理和错误/部分失败处理都在 `30-data.js` 的 `KBViews.Learning` 与 `46-agent.js` 的 Dock 学习浮层里。

- `client/src/47-learning.js`：公开 `KBLearning.Graph`。
- `client/src/47-learning.css`：主题、焦点、折叠网格与基本移动布局。
- `client/src/30-data.js`：`KBViews.Learning` 学习视图（真实 `/learning/*` API）。
- `client/src/46-agent.js`：对话页 Dock 的「学习」入口（Host `/learning/bind|unbind`）。
- `client/src/40-shell.js`：导航与路由 `learning` → `KBViews.Learning`。
- `scripts/build-client.mjs`：`47-learning.js` / `47-learning.css` 已进 JS/CSS 片段清单，`client/index.js` 由它生成（不要手改）。

`rolling_back` 不在这里：撤销是真实 `POST /learning/trainings/{id}/revert` 补偿事件，成功后该行显示 `rolled_back`；组件只显示调用方给的结果，不假装事务完成。

## 接入状态

已接入并进入构建：

- 主面板新增「学习」导航；视图挂载时并发请求 `GET /learning/domains|concepts|resume|events|graph`，逐个 `safe()` 包裹，失败只进「部分数据加载失败」横幅，不拖垮整页。
- 新建/选择/续学：`POST /collections/{c}/lines` + `PUT /learning/lines/{id}` 建学习项目；`GET /learning/resume` 的 `ok` 直接续学，`ambiguous` 必须点候选线（平台不替用户挑），`empty` 给新建表单。
- Domain/Concept/关系编辑：`POST /learning/domains`、`POST /learning/concepts`、`POST /learning/edges`、`POST /learning/concepts/{id}/domains`。
- 联合训练：勾选多个学习域后**逐域串行** `POST /learning/trainings`（`scope_type: "domain"`、`kind: "practice"`、每个域一条原子 `event_id`），逐域显示 `from → to`、事件 ID、失败原因；只要有一个域失败就是 `partial`，不会被折叠成成功。
- 撤销：`POST /learning/trainings/{event_id}/revert`，成功后该行变 `rolled_back` 并显示补偿事件 ID。
- 证据：笔记证据走 `GET /notes/{id}` 打开笔记；PDF 证据走 `KBReader.open`，阅读器再取 `GET /docs/{id}/pdfinfo` 做书页→PDF 页换算。
- Dock：`GET /session/{id}/state` 的 `learning` 字段决定是否已绑定；「学习」浮层用 `POST /learning/bind` / `POST /learning/unbind`，不另造确认路径。

## API → UI DTO 映射

| 真实 API DTO | UI 字段 | 说明 |
| --- | --- | --- |
| `Domain {domain_id,title,parent_id}` | `id / label` | 图谱节点与域卡。 |
| `DomainProgress {domain_id,derived_score}` | `status / progressLabel` | `KBLearning.statusFromScore`：`<0.25` not_started、`<0.75` learning、`<0.95` review、`≥0.95` mastered；进度显示 `30% · N 个知识点`。 |
| `Concept {concept_id,title,kind,domains,metadata}` | 成员列表 + `evidence` | `metadata.note_id` → 笔记证据；`doc_id/book_page/pdf_page` → PDF 证据。 |
| `Resume {status,line,current_domain,current_concept,candidates}` | 续学区 | `ok` 直接续；`ambiguous` 必须点选；`empty/not_found` 走新建。 |
| `TrainingEvent {event_id,effects[].before_score/after_score}` | `changes[]` | 每域一行：`from → to`、`eventId`、`message`；失败行保留错误文本。 |
| `GET /learning/graph {domain_progress[]}` | 图谱域进度 | 一次 `max_nodes=500` 拉全图，按域取派生进度。 |
| Host `/session/{id}/state.learning` | Dock 绑定态 | `line_id` 优先，兼容 `line.line_id`；`needs_choice` 显示候选。 |

## 测试命令

```bash
node tests/test_learning_ui.js
node tests/learning_ui.mjs
node tests/client.mjs
node tests/learning_host.mjs
```

`tests/test_learning_ui.js` 与 `tests/learning_ui.mjs` 是沙箱/静态契约；`tests/client.mjs` 用 mock fetch 覆盖 `/learning/*` 的装配、部分失败与撤销；`tests/learning_host.mjs` 用假 cordis ctx 起真实 daemon。**它们都不是 live DSH 的视觉、交互或真机验收**：实际布局、键盘、移动端、PDF 打开和真实库写入仍需在装好的 DSH 里点一遍。

## 组件能力

- 以一个 `practical pattern` 为中心连接 Partimento、Counterpoint、Solfeggio，也支持其它学习域。
- 学习状态：`not_started`（未开始）、`learning`（学习中）、`review`（待复习）、`mastered`（已掌握）。状态同时有文字，不只靠颜色区分。
- `progressSource` 区分 `direct`（直接训练进度）和 `derived`（派生进度）；组件不会自行推算掌握状态。
- 边显示 `relation.label`；`relation.type: "derived"` 或派生进度使用虚线。移动端和展开网格中，关系文字仍保留在节点内。
- 选中学习域后展示训练证据；笔记、引用、PDF 有独立回调，其它证据走通用回调。
- 联合训练逐域显示 `from → to`、`applied / failed / rolled_back / pending / skipped` 和消息。整体 `partial`、`failed`、`rolled_back` 不会被折叠成成功提示。
- 空数据与空学习域有空态。默认最多显示 6 个径向节点；更多数据可展开为换行网格，避免无限挤在同一张图上。
- 所有操作使用原生 `button`；Tab 可到达，Enter/Space 触发点击，学习域支持方向键及 Home/End 移动焦点。
- `≤640px` 时图变为单列卡片，保留状态、关系和证据；支持 `prefers-reduced-motion`。

## 公开 props

| prop | 类型 / 默认值 | 说明 |
| --- | --- | --- |
| `data` | `LearningGraphDTO \| null` | 唯一数据来源；组件不请求 API。 |
| `title` | `string` | 区域标题，默认「学习脉络」。 |
| `subtitle` | `string` | 副标题；缺省用 pattern 描述，再用通用说明。 |
| `className` | `string` | 追加到根节点的类名。 |
| `emptyMessage` | `string` | 覆盖空态说明。 |
| `maxVisibleDomains` | `number = 6` | 折叠时最多显示的学习域数，最小按 3 处理。 |
| `defaultExpanded` | `boolean = false` | 初始是否展开全部学习域；之后由组件内部维护展开状态。 |

## DTO

```js
const dto = {
  pattern: {
    id: 'rule-of-octave',
    title: 'Rule of the Octave',
    description: '同一音阶模式的联合训练',
    meta: '本周 · 3 个学习域'             // 可选
  },
  domains: [
    {
      id: 'partimento',
      label: 'Partimento',
      status: 'learning',                 // not_started | learning | review | mastered
      progressSource: 'direct',           // direct | derived
      progressLabel: '3 次直接训练',       // 可选，补充说明而非百分比
      summary: '能在低音上实现音阶和声。', // 可选
      relation: {
        type: 'realizes',                 // derived 会触发虚线；其它类型保留原值
        label: '和声实现'                  // 边上及节点里的关系文字
      },
      evidence: [
        {
          id: 'pdf-1',
          kind: 'pdf',                    // training | note | citation | pdf
          label: 'Ex. 2.14',
          detail: '书 p.49 · PDF p.64',
          docId: 'C011',                  // 原字段保留给集成回调
          bookPage: 49,
          pdfPage: 64
        },
        { id: 'note-1', kind: 'note', label: '本次摘要', noteId: 'note-1' },
        { id: 'cite-1', kind: 'citation', label: 'C011 p.49', slug: 'C011', page: 49 },
        { id: 'run-1', kind: 'training', label: '第 3 次实现记录' }
      ]
    },
    {
      id: 'counterpoint',
      label: 'Counterpoint',
      status: 'review',
      progressSource: 'derived',
      relation: { type: 'derived', label: '声部约束' },
      evidence: []
    },
    {
      id: 'solfeggio',
      label: 'Solfeggio',
      status: 'mastered',
      progressSource: 'direct',
      relation: { type: 'sings', label: '唱名训练' },
      evidence: []
    }
  ],
  training: {                              // 可选；没有则不显示联合训练区域
    title: '联合训练结果',                  // 可选
    status: 'partial',                     // complete | partial | failed | rolled_back | pending
    summary: '两域已处理，一域写入失败。',
    changes: [
      {
        domainId: 'partimento',            // 用于找到域名；也可直接传 label
        from: 'learning',
        to: 'review',
        status: 'applied',                 // applied | failed | rolled_back | pending | skipped
        message: '已记录直接训练证据。'
      },
      {
        domainId: 'counterpoint',
        from: 'review',
        to: 'mastered',
        status: 'failed',
        message: '版本冲突，未写入。'
      },
      {
        domainId: 'solfeggio',
        from: 'mastered',
        to: 'learning',
        status: 'rolled_back',
        message: '已恢复训练前状态。'
      }
    ]
  }
};
```

组件会补齐缺省标签、规范化状态别名，并为重复的学习域 id 加后缀。传给回调的 pattern、domain、evidence 是**保留原字段的规范化对象**，因此 `docId`、`bookPage`、`pdfPage`、`noteId` 等集成交付字段仍可使用。

## 公开 callbacks

| callback | 签名 | 触发时机 |
| --- | --- | --- |
| `onSelectPattern` | `(pattern) => void` | 点击中央 pattern；未传时中央节点为静态元素。 |
| `onSelectDomain` | `(domain, { pattern, index }) => void` | 选择学习域；选择详情由组件内部更新。 |
| `onOpenEvidence` | `(evidence, { pattern, domain, kind }) => void` | 打开训练证据，或作为笔记/引用/PDF 的兜底。 |
| `onOpenNote` | `(evidence, { pattern, domain, kind: 'note' }) => void` | 打开 `kind: "note"` 的证据。 |
| `onOpenCitation` | `(evidence, { pattern, domain, kind: 'citation' }) => void` | 打开引用。 |
| `onOpenPdf` | `(evidence, { pattern, domain, kind: 'pdf' }) => void` | 打开 PDF / 谱例。 |

每种证据最多调用一个回调：优先对应的专用回调，没有专用回调才用 `onOpenEvidence`。某条证据没有任何可用回调时渲染为静态内容，不显示无效按钮。

## 后续集成说明（本阶段未执行）

1. 由集成任务把 `47-learning.js` 和 `47-learning.css` 加入现有客户端构建清单，再把 `KBLearning.Graph` 放入选定视图；本组件不需要新增依赖。
2. 数据层负责生成上述 DTO，尤其是三域的独立 `status`、`progressSource` 和联合训练逐项结果。组件不会把一次联合训练自动等同于三域全部掌握。
3. 打开 PDF 时可在 `onOpenPdf` 中调用现有阅读器，例如传入 `KBReader.open({ docId: evidence.docId, page: evidence.bookPage, pdfPage: evidence.pdfPage, title: evidence.label })`。这仅是接口示例，尚未做 live 验证。
4. 真正的部分失败与回滚必须由数据/API 层保证；展示层只负责把结果与原因完整呈现，不能作为事务成功证据。
5. 文案通过 `KBUI.t(key, fallback)` 走宿主翻译入口，目前保留中文 fallback；字典整合属于后续集成任务。

最小使用方式：

```js
React.createElement(KBLearning.Graph, {
  data: dto,
  maxVisibleDomains: 6,
  onSelectDomain(domain) {
    // 可同步外部选中状态；组件自身也会更新详情。
  },
  onOpenPdf(evidence) {
    // 由集成方打开真实阅读器。
  },
  onOpenNote(evidence) {
    // 由集成方按 evidence.noteId 打开笔记。
  }
});
```
