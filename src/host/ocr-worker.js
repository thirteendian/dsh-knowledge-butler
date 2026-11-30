/**
 * OCR 两阶段 × harness 会话。
 *
 * daemon 管任务真源（批次、验收门、批量、review、归档）；这里只做一件事：
 * 发现「需要人/AI 判断」的批次阶段，替用户开一个**真正的 agent 会话**，
 * 用标准 preset 把完整工具/技能/沙箱/审批栈给它，然后把任务提示推进去。
 *
 * 为什么不是裸 llm.stream：
 *   - 裸调用只给 tools schema，不给工具执行、审批、沙箱、skill、MCP；
 *   - 阶段 1 要读代码、改 OCR、跑测试，阶段 2 要看页图、改 markdown，
 *     这些都必须在 agent loop 里完成。
 *
 * 会话是真实会话：会出现在 Web 会话列表里，用户可随时接管；插件不隐藏它，
 * 也不为每个批次建 workspace（cwd 直接指向仓库或批次目录）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** src/host/ → 插件根。 */
export const PLUGIN_ROOT = path.resolve(HERE, '..', '..');
/**
 * OCR 两阶段的固定工作区：放在插件安装目录下，删了下次自动重建；所有批次
 * 的会话都归到这里。阶段 1 需要改仓库里的 `server/ocr/**` 与
 * `tests/ocr_core.py`，但会话 cwd 仍在工作区，靠
 * `sandboxPolicy.registerWritableRoot(session, PLUGIN_ROOT)` 额外授权仓库写。
 */
export const OCR_WORKSPACE = path.join(PLUGIN_ROOT, '.kb-butler', 'ocr-workspace');

const POLL_MS = 4000;

/**
 * 把 cwd 注册成 workspace（已存在则复用），让插件建的会话出现在 Web 的
 * workspace 会话列表里；否则 UI 只能把它当成没有归属的会话，先要求用户选目录。
 */
async function ensureWorkspace(registry, cwd, title) {
  if (!registry || typeof registry.create !== 'function') return null;
  let real = cwd;
  try {
    real = fs.realpathSync(cwd);
  } catch {
    /* 目录不存在时让 workspaceRegistry.create 去报错，这里只做规范化 */
  }
  if (typeof registry.resolveByPath === 'function') {
    const found = await registry.resolveByPath(real);
    if (found) return found;
  }
  return await registry.create(real, title);
}

function logSafe(log, event, extra) {
  try {
    log(event, extra);
  } catch {
    /* 日志失败不影响主流程 */
  }
}

function messageOf(err) {
  return String((err && err.message) || err || 'unknown');
}

function bookLines(books) {
  return (books || [])
    .map((book, index) => {
      const name = book.title || book.slug || book.doc_id;
      return `${index + 1}. ${name}（doc_id=${book.doc_id}${book.slug ? `，slug=${book.slug}` : ''}）`;
    })
    .join('\n');
}

/**
 * 阶段 1 提示。刻意写死「允许改什么、怎么验收、什么时候交还」，
 * 因为这条会话是全自动开的，用户不在旁边兜底。
 */
export function stage1Prompt(batch, settings, repo = PLUGIN_ROOT, cwd = OCR_WORKSPACE) {
  const editable = settings.ocrAllowCodeEdit !== false;
  const list = bookLines(batch.books);
  const sampleHint = (batch.books || []).length > 1
    ? '每本至少抽 1–2 页，并覆盖至少两种不同书型；不要只拿第一本下结论。'
    : '至少抽 3 类页面：正文、密集图/表/谱页、章首/标题页。';
  return [
    '# 任务：OCR 阶段 1（侦察 → 抽样 → 最小改动 → 交回）',
    '',
    `你的工作目录是固定的 OCR 工作区 \`${cwd}\`；仓库根是 \`${repo}\`，已对当前会话额外授权可写。`,
    '工作区里没有仓库副本，读写仓库文件请直接用下面的绝对路径（`edit` / `write` / `bash` 都支持），不要试图在 OCR 工作区里找 `server/`。',
    '',
    `批次：\`${batch.id}\`，共 ${(batch.books || []).length} 本：`,
    list,
    '',
    '你现在的角色是「OCR 规则工程师」：把这一批书的失败模式找出来、隔离掉，并保证修复不引入新的假阳性；不是把整批书跑完的人。整批 OCR 由插件在后台用 `server/ocr/worker.py` 子进程执行。',
    '',
    '## 你可以用的工具',
    '- `mcp__kb__kb_ocr_batch_info`：看批次状态、每本书的 progress/qa/error。',
    '- `mcp__kb__kb_ocr_sample`：抽页试跑，返回每页识别文本、引擎、置信度、**页图绝对路径**和 `duplicates`（整页 aHash 近似重复对）；页图用 `read` 工具打开看。',
    `- 常规 \`read\` / \`grep\` / \`bash\` / \`edit\` / \`write\`：读 \`${repo}/server/ocr/\` 的代码、跑测试。`,
    '',
    '## 0. 先侦察，不要先写代码',
    `- 先用 \`kb_ocr_sample\` 抽页：${sampleHint} 再用 \`read\` 看页图。`,
    '- 至少覆盖这些页型：正文、密集插图/图表/表格/谱页、章首或标题页、跨页/2-up、脚注/边注页、封面/版权/空白页。',
    '- 每页记录：profile（text_layer / scan / mixed / spread）、方向与取图质量、文本层是否可用、页码位置与形态、题注/图题/表题形态、栏数、图内文字是否混入正文、页眉页脚/脚注/边注。',
    '- 产出两张清单：这批书的「书型/页型清单」和「失败模式清单」。不要凭一页或一本书判断整批。',
    '',
    '## 1. 失败模式分类（先归类，再改代码）',
    '- A 取图/方向/旋转/跨页/2-up；B 文本层缺失、引擎/语言包/分辨率；C 版面（页眉页脚、分栏、脚注、边注、图内文字混入正文）；D 页码/页标/偏移；E 题注与编号（图题、表题、谱例、图版、Plate/Fig./Tav./谱例）；F 段落/标题/表格结构；G 图表/图片/谱面/装饰边框被误判。',
    '- 不限于乐谱：图表、插图、地图、表格、公式、手写、印章、空白页、多语言混排都要看。',
    '- 检测器先问用途：如果结果要用来删正文，假阳性代价极高，宁可不删；谱表/图框只做「这里有一个图/谱例」的锚点，不做区域删文。',
    '- 页码只信印刷页码/页脚；不要用正文首句相似度猜偏移。',
    '- 先看 `kb_ocr_sample` 返回的 `duplicates`：p53/p54 这种整页重复扫描、2-up 同版式，都要在阶段 1 决定怎么处理（去重/忽略），不要留到阶段 2 让复核 agent 猜。',
    '- 自带文本层/自带 OCR 的 PDF（论文、电子书、出版社 PDF）：先看 `text_head` 与 `source`。如果 `source` 多为 `text_layer`、正文没有乱码/断行/页眉混入，说明不需要跑 OCR；抽 3–5 页核对正文、页码、锚点后直接 `kb_ocr_stage1_done`，不要为了“统一流程”去调 vision/tesseract 参数或整本重跑。',
    '- 自带 OCR 也可能是旧 OCR：`text_head` 出现大面积乱码、单词断裂、整页空白、页眉页脚混进正文时，只把这些页改走 `mixed`/`vision` 兜底，并在交回说明里标出页号；不要因为一本里有几页坏就把整本当扫描件。',
    '- 题注是一组归一化规则，不是一条正则：大小写变体、行内方括号、编号在行末、多语言标签（Example/Exemple/Esempio/Beispiel/Exemplum/谱例/图/表/Fig./Pl./Tav.）、数字 OCR 变体（Io→10、l/1、罗马/阿拉伯）都要覆盖。',
    '- 图表/图片/表格：确认图内文字没有混进正文、图题/表题/编号/单位/脚注保留、行列没有被打散；没有编号体系时不要硬造锚点。',
    '',
    '## 2. 抽样对照与最小改动',
    '- 一次只改一个变量；改前先记下同一批页的信号：行数、字符数、中位置信度、区域/锚点数、页标数、异常字符率、引用解析率。',
    '- 任何新规则至少在 3 类页面成立：普通正文页、密集图/表/谱页、章首/标题/空白或跨页页。只在一页成立的规则通常是过拟合。',
    '- 批量 >1 本时，改完至少在 2 本不同书型的书上抽页复验；不要只对第一本调参。',
    '- 改代码前先看每页中间表示（坐标、置信度、行/区域、页码候选）与页图，区分「图的问题」和「规则的问题」；不要靠通读整本 md 猜。',
    '- 频次型规则（页眉页脚、重复 running head）在样张上无法完全验证，交回时标注「整书后复核」。',
    '',
    '## 3. 允许写什么、必须跑什么',
    `1. 读 \`${repo}/server/ocr/profile.py\`、\`run.py\`、\`engines.py\` 里相关分支；只在**确有 bug 或规则不匹配**时改代码。`,
    editable
      ? `2. 允许修改的文件：\`${repo}/server/ocr/**.py\` 与 \`${repo}/tests/ocr_core.py\`。改测试只能**加**断言或修测试自身的问题，不要删/弱化既有断言；不要改别的文件，不要 \`git commit\` / \`git checkout\` / \`git reset\`，不要用 \`.gitignore\` 藏新文件。`
      : '2. 本批次设置为只读：不要改任何文件，只做诊断并直接交还。',
    `3. 每次改完必须跑：\`${repo}/server/.venv/bin/python ${repo}/tests/ocr_core.py\`（必须 0 失败）和 \`${repo}/server/.venv/bin/python -m compileall -q ${repo}/server/ocr\`。`,
    `4. 完成后调用 \`mcp__kb__kb_ocr_stage1_done({ batch_id: "${batch.id}", test_timeout_s: ${Number(settings.ocrTestTimeoutS) || 1800} })\`。daemon 会再跑一遍白名单 + 测试 + 编译验收；不通过会告诉你怎么修。`,
    '',
    '## 4. 边界与交回',
    '- 不要自己批量跑整批 OCR，也不要调 `kb_ocr_archive`。',
    '- 不要新建会话、不要建 workspace、不要改 `index.js` / `src/host/` / 客户端；bash 只用于读代码、抽样、跑测试，不要 `curl`、`kill`、装包或改环境。',
    '- 若抽页确认现有代码已经够好，直接调 `kb_ocr_stage1_done` 交还，不要为了改而改。',
    '- 属于内容本体、改代码也修不了的（手写、古文字、自然缺页、无编号图版、外部转引），不要硬改；写进交回说明。',
    '- 真实书的 QA 在批量跑完后才由 `kb_ocr_verify` 统一算；阶段 1 至少跑 `tests/ocr_core.py` 的 QA 契约（页数/单调/引用/噪声/异常字符），并对照 `tests/ocr_core.py` 里 2-up、source gap、谱例页数字的用例，不要只跑单元测试就宣称真书 QA 通过。',
    '- 若验收门连续两次不通过，停下来在回复里说明原因，等人处理。',
    '- 团队协作（本会话默认开启 Agent Teams）：批量 >1 本时，第一步必须用 `team_task_create` 建至少 2 个只读侦察任务（按书或页型拆），再用 `subagent` 并行抽页/读代码/产出证据；单本时也至少建 1 条任务记录计划。仓库写授权只发给主会话，子代理默认只读，不要指望它们改仓库文件。最后由主会话统一改代码、跑测试并交回。只有工具列表里确实没有 `team_task_*` 时，才退回单会话并在交回说明里写明。',
    '- 交回时用不超过 12 行说明：失败模式清单、证据页、改了什么、测试结果、剩余风险。',
  ].join('\n');
}

export function stage2Prompt(batch, settings) {
  const books = batch.books || [];
  const round = Number(batch.stage2_round) || 1;
  const reopened = books.filter((book) => Number(book.reopened_round) === round);
  const previous = books.filter((book) => book.previous_round
    && Number(book.previous_round.round) === round - 1);
  const archived = books.filter((book) => book.status === 'archived').length;
  const findingIds = (book) => {
    const verify = (book.previous_round || {}).verify || {};
    const ids = (verify.findings || []).map((item) => item && item.id).filter(Boolean);
    if (ids.length) return ids.join(', ');
    return (verify.blocking || []).join(', ') || '无 structured finding';
  };
  const priorLine = (book) => {
    const prev = book.previous_round || {};
    const reason = String(prev.park_reason || '').replace(/\s+/g, ' ').slice(0, 260);
    const qa = prev.qa && prev.qa.summary ? prev.qa.summary : '未知';
    return `- \`${book.slug || book.doc_id}\`：第 ${prev.round} 轮 parked，`
      + `fix ${prev.fixes_count || 0}、QA ${qa}；findings: ${findingIds(book)}。`
      + (reason ? `上一轮结论：${reason}` : '');
  };
  const lines = [
    round > 1
      ? `# 任务：OCR 阶段 2 · 第 ${round} 轮（重开复核，不是从零开始）`
      : '# 任务：OCR 阶段 2（红标分诊 → 逐本复核 → 归档）',
    '',
    `批次：\`${batch.id}\`，共 ${books.length} 本。整批 OCR 已跑完；失败的书已经标出来。`,
  ];
  if (round > 1) {
    lines.push(
      '',
      `这是第 ${round} 轮复核：上一轮已归档 ${archived} 本，`
      + `本轮重开 ${reopened.length} 本。只处理 \`reopened_round === ${round}\` 的书；`
      + '已归档、未重开的书不要重新看。',
      '',
      '## 上一轮交接（先读，别重做）',
      ...previous.map(priorLine),
      '',
      '## 本轮是增量复核',
      '- 先 `kb_ocr_batch_info`，从每本书的 `previous_round` 读上一轮的 park 原因、verify findings、fix 数和 QA；`kb_ocr_review` 也会返回 `previous_round`。',
      '- 上一轮已经确认的 A/B/C/D 结论直接继承；除非页图证据明确推翻，否则不要重新抽页、不要重新分类、不要重复上一轮的长篇论证。',
      '- 对上一轮的每个 finding：如果本轮还没对该书做任何 fix/reassemble，直接沿用 `previous_round.verify`（md 未变，结论仍有效），不要为了“确认”再跑一遍 verify；只有你改过这本书，或怀疑上一轮结果已过期，才重新 `kb_ocr_verify`。',
      '- 如果只是 `carried_over` park，不需要新的 verify；如果要 release/archive，必须先对当前 md 跑一次 verify（archive 需要当前 verify 绑定），再走放行/归档。',
      '- 上一轮如果是 `markers:missing`：先看 page_map 的 `book_page` 是否全空。整本没有印刷页码（NO_FOLIO）时，直接调 `kb_ocr_page_map`（numbering=synthetic）用已有页缓存重建页标，再 `kb_ocr_verify`；不要直接 park。',
      '- 上一轮如果是 `duplicates:confirmed`/`suspected`：先抽两页正文与页图核对，确认是同版式模板（固定双语标题、三谱表标签、连续规则页）后，调 `kb_ocr_duplicates`（decision=not_duplicate）解除误报，再 verify；真是重复页才 park。',
      '- 只有页图损坏、真正的缺页、确认重复页、NUL 这类无法靠页级修复的硬项才 park；park 前必须至少试过 page_map 重建或一条页级 fix，不能因为“沿用上一轮”就直接 park。',
      '- 可放行项在 park reason 里写 `release_ready: <finding id>`，并给出为什么人工可以接受；不要自行 release/archive，等人在「待处理」里放行。',
      '- 本轮目标是减少上一轮未解决 finding、补上可修的页级问题，不是把 QA 凑成 6/6，也不是把上一轮的结论再写一遍。',
      '- 一本书必须走到 archive 或 park 才换下一本；不要因为“先汇报”或某一项 QA 未过就整本放弃，先把能修的修完，再决定 park。',
    );
  }
  lines.push(
    '',
    '## 你可以用的工具',
    '- `mcp__kb__kb_ocr_batch_info`：批次与每本书的 status（ocr_done / failed / archived / parked）。',
    '- `mcp__kb__kb_ocr_review`：拿一本书的当前 `book.md`、page_map、QA、anchors、已有修补；长书用 `offset`/`limit` 分页，或直接 `read` 返回的 `md_path`。',
    '- `mcp__kb__kb_ocr_page` 的 `source` 会标 `text_layer` 或 `ocr`：`text_layer` 页的问题通常是断行/页眉/页码，不是识别错字；不要把文本层页的红标都当成 OCR 引擎失败。',
    '- `mcp__kb__kb_ocr_page`：拿某一页的识别文本 + 页图绝对路径（用 `read_image` 看图；`read` 可能把 PNG 当二进制拒掉）。`page` 是书页码；只知道 PDF 页码时传 `pdf_page`，返回里会同时给 `book_page`/`pdf_page`。',
    '- `mcp__kb__kb_ocr_annotate`：给页内的图题/表题/手写/谱例区域补标注（`pdf_page` + `kind` + `bbox` + `text`）；只写运行目录，归档进 `meta.ocr.page_annotations`，阅读器会叠加高亮。不要用它替代正文修补。',
    '- `mcp__kb__kb_ocr_page_map`：用已有页缓存重新组稿，给整本无印刷页码的旧 run 补合成页号（`numbering=synthetic`）；不重跑 OCR、不改原 PDF。重建后再 verify。',
    '- `mcp__kb__kb_ocr_duplicates`：登记重复页对的人工判断（`not_duplicate`/`keep_both`），解除同版式模板的 aHash 误报；不删页。',
    '- `mcp__kb__kb_ocr_aux_audit`：审计库里是否出现辅助 PDF/旁路文件；`ok=false` 先报告，不自行删原件。',
    '- `mcp__kb__kb_ocr_fix`：登记修补，`{page, find, replace}` 或 `{page, text}`；`page` 是书页码（与 `kb_ocr_page` 的 `page` 一致）。',
    '- `mcp__kb__kb_ocr_reassemble`：应用修补并重跑 QA。',
    '- `mcp__kb__kb_ocr_verify`：归档前自检页标/书页数、重复扫描、missed fix、NUL、QA；`ok=True` 才能归档。',
    '- `mcp__kb__kb_ocr_archive`：写回 `extracted/<slug>.md`、重建索引；不生成新 PDF；必须先 verify。',
    '- `mcp__kb__kb_ocr_park`：这本书拿不准/修不动，标「等人处理」，继续下一本。',
    '',
    '## 0. 先定义红标：QA 是绊线，不是分数',
    '- 硬红标：页数不守恒、页标非单调、引用解析率 <95%、附录行数 ≠ JSONL、QA 硬项失败。必须解释或修。',
    '- 软红标：锚点密度异常、某书 0 锚点、N/A、噪声行偏多、异常字符 >0.5%。需要抽样确认。',
    '- 人工红标：抽一页发现题注是正文、标题是页眉、图内文字混进正文、表格被打散、谱面/图版被当正文。最可靠，优先处理。',
    '- 95% 不是法律；有些书永远到不了 95%，但按页检索正常；有些书 99%，却把整页图当成了正文。',
    '',
    '## 1. 八步分诊（逐本，串行）',
    round > 1
      ? `1. \`kb_ocr_batch_info\` 只挑 \`reopened_round === ${round}\` 的书；先读 \`previous_round\`；`
      : '1. `kb_ocr_batch_info` 列出所有书；对每本 `status === "ocr_done"` 的书：',
    '2. `kb_ocr_review` 拿 MD、page_map、QA、anchors、已有 fixes；先读 QA 数字与未解析列表。',
    '3. 抽 3 条未解析项（不要只看第一条）；用 `kb_ocr_page` 回原页，`read` 看页图，肉眼问题注/标题/图题/表题长什么样。',
    '4. 归类为 A/B/C/D（见下）；判断是「一类问题」还是「一个实例」。',
    '5. 只修类，不修实例；修完只重建受影响的书，但要核对全批/全库计数有没有漂移。',
    '5a. 若 findings 只有 `markers:missing` 且 page_map 无 book_page，先 `kb_ocr_page_map` synthetic；若只有 confirmed/suspected 重复且已核实同版式，先 `kb_ocr_duplicates` not_duplicate。处理完重新 `kb_ocr_verify`，不要直接 park。',
    '6. 用 `kb_ocr_fix` 登记修补（`find` 必须在本页唯一命中；不要带页标）→ `kb_ocr_reassemble` → 看 QA 与 `missed`；同页多条 fix 要逐条确认都生效。',
    '7. 先 `kb_ocr_verify`：`ok=True` 才 `kb_ocr_archive`；若 `missed` 非空、页面重复、NUL、页标数不等于书页数，先修或 `kb_ocr_park`，不要硬归档。',
    '- 如果 `verify.ok=false` 且只剩可豁免项（suspected duplicates、QA 单项、reference_resolution 等），不要自行放行：直接 `kb_ocr_park`，在 reason 里列出 finding id，等人从「待处理」界面逐项 release 后再归档。硬项（confirmed duplicates、页标数、NUL、missed fix）永远不能靠 release 绕过。',
    '8. 对 `status === "failed"` 的书：看 `error`，能重试就说明；不要伪造成功，直接 `kb_ocr_park`。',
    '',
    '## 2. 四类残差：A 变体、B 编号体系、C 缺题注、D 外部转引',
    '- A 题注/标签变体：大小写混杂（ExAMPLE）、行内方括号（[Example 6, f. 28v]）、行末编号、多语言（Example/Exemple/Esempio/Beispiel/Exemplum/谱例/图/表/Fig./Pl./Tav.）、数字 OCR 变体（Io→10、l/1、罗马/阿拉伯）。能改规则/页级替换就修。',
    '- B 编号体系不一致：正文阿拉伯 vs 题注罗马、连续编号 vs 字母例号、例号 vs 叶码、图版号 vs 书页号。能判定才归一；不能判定就记录边界，不要硬转。',
    '- C 题注缺失：整页图/表/谱、手写、遮挡导致没有题注行。正则补不出来；人工补或如实记为缺题注。',
    '- D 外部转引：正文引用的是别的书/别的图版（Marpurg、Fux、他人著作）。**永远不该修**；强行补锚点就是造假。',
    '- 判定顺序：先排除 D，再看 C，再看 B，最后才是 A。把 D 当 A 修，是二次校验里最危险的错误。',
    '',
    '## 3. 修什么、不修什么',
    '- 只改**确定错**的地方；一个 fix 对应一类问题，不要用一条大替换掩盖多个问题。',
    '- 图表/图片/表格：检查图内文字是否混入正文、图题/表题/编号/单位/脚注是否丢失、行列是否错位；能页级替换就修，不能就 park。',
    '- 没有编号的图版/谱例，N/A 与 `p{N}-full` 可以是正确形态；不要为了百分比硬凑锚点。',
    '- 手写/古文字/缩写：不要假装 OCR 能读；保留 `[?]`，在 park 原因里说明需要人工校读。',
    '- 早期印刷体/多语言：先判断是不是语言包/词表问题；阶段 1 已结束，阶段 2 不改代码，只能在页级修或 park。',
    '- 自然缺页、装订遮挡、空白页：页标跳变可能是正确行为，不要硬补页。',
    '- 装饰边框/假谱表/假图框：不要为了检测率删正文；宁可整页锚点或保留原文。',
    '- 外部转引永远不修；把 D 类写进 park 原因与最终汇总。',
    '- 团队协作（本会话默认开启 Agent Teams）：每本书至少用 `team_task_create` 建 1 条任务；把抽页、页图核对、引用清单核对拆给 `subagent`，≥2 本书时并行分派。teammate 与主会话使用同一个 `ocr-review` preset，同样没有 bash/网络，只能 `read_image` 页图、调 `mcp__kb__*`；不要让 teammate 归档或改代码。主会话负责 fix/reassemble/archive。只有工具列表里确实没有 `team_task_*` 时，才退回单会话并写明。',
    '',
    '## 边界',
    '- 一次只处理一本，处理完再下一本；不要并行。',
    '- 不要重新跑整批 OCR；不要改 `server/ocr/` 的代码（阶段 1 已结束）。',
    '- 这个会话没有 bash / 网络工具；不要尝试用 shell、curl 或网页搜索绕过文件边界。',
    '- 不要生成新 PDF；归档 = 原始 PDF + 页映射 + extracted md。',
    '- 归档后不要再 fix；若必须补，先 fix → reassemble → verify → archive（archive 会重新写回）。',
    '- `archive` 传 `force` 会被拒绝：force 只在批次创建时显式开启；阶段 2 不能自行绕过 QA/verify。',
    '- 每本处理完在回复里记一行：书、状态、fix 数、QA、边界；不要报虚假成功率。',
    '- 全部书处理完后汇总：归档 N 本、park M 本、failed K 本，按 A/B/C/D 列原因。',
  );
  return lines.join('\n');
}

export function installOcrWorker({ ctx, callDaemon, settings, log = () => {} }) {
  const inFlight = new Set();
  const watchdogs = new Map();
  const writableGrants = [];
  const grantedSessions = new Set();
  // 阶段 2 的根会话；团队子代理创建时据此把同样的工具限制下发给子代理。
  const stage2Roots = new Set();
  const restrictedStage2Roots = new Set();
  let offAgentCreated = null;
  let timer = null;
  let stopped = false;
  let ticking = false;

  function svc(name) {
    try {
      if (ctx && typeof ctx.get === 'function') return ctx.get(name) || null;
    } catch {
      /* 没这个服务 */
    }
    try {
      return ctx ? ctx[name] : null;
    } catch {
      return null;
    }
  }

  function clearWatchdog(batchId, stage) {
    const key = `${batchId}:${stage}`;
    const handle = watchdogs.get(key);
    if (handle) {
      clearTimeout(handle);
      watchdogs.delete(key);
    }
  }

  function armWatchdog(batchId, stage, sessionId, timeoutS) {
    const seconds = Number(timeoutS) || 0;
    if (!seconds) return;
    const key = `${batchId}:${stage}`;
    clearWatchdog(batchId, stage);
    const handle = setTimeout(async () => {
      watchdogs.delete(key);
      try {
        const controller = svc('sessionController');
        if (!controller) return;
        const state = await controller.state({ sessionId });
        if (!state || !state.running) return;
        logSafe(log, 'ocr-session-timeout', { batchId, stage, sessionId });
        await controller.cancel({ sessionId });
      } catch (err) {
        logSafe(log, 'ocr-session-timeout-failed', { batchId, stage, message: messageOf(err) });
      }
    }, seconds * 1000);
    if (handle && typeof handle.unref === 'function') handle.unref();
    watchdogs.set(key, handle);
  }

  async function setApprovalNever(controller, sessionId) {
    try {
      const found = await Promise.resolve(controller.resolveAgent(sessionId));
      // 真实契约是 { agent } | { error }，不是 Agent 本身。
      const agent = found && found.agent ? found.agent : found;
      if (found && found.error) {
        logSafe(log, 'ocr-approval-unresolved', { sessionId, message: messageOf(found.error) });
        return null;
      }
      if (agent && agent.session && typeof agent.session.append === 'function') {
        agent.session.append('approval/policy', { policy: 'never' });
        return agent;
      }
      const approval = svc('approval');
      if (agent && agent.session && approval && typeof approval.setPolicy === 'function') {
        approval.setPolicy(agent, 'never');
      }
      return agent || null;
    } catch (err) {
      logSafe(log, 'ocr-approval-failed', { sessionId, message: messageOf(err) });
      return null;
    }
  }

  /**
   * 新会话默认关闭 Agent Teams；这里给 OCR 阶段会话显式打开。
   * Team 服务与任务板工具由 dsh-base 全局挂载，打开 mode 即可在下一步生效。
   */
  async function enableAgentTeam(agent) {
    const teams = svc('agentTeams');
    if (!teams || typeof teams.setEnabled !== 'function') {
      logSafe(log, 'ocr-team-unavailable', {});
      return false;
    }
    if (!agent || !agent.session) {
      logSafe(log, 'ocr-team-no-agent', {});
      return false;
    }
    try {
      await teams.setEnabled(agent, true);
      logSafe(log, 'ocr-team-enabled', { sessionId: String(agent.id || agent.session.header?.id || '') });
      return true;
    } catch (err) {
      logSafe(log, 'ocr-team-enable-failed', { message: messageOf(err) });
      return false;
    }
  }

  /**
   * 阶段 2 只做「看页图 + 改文字 + 归档」，不需要跑 shell 或上网。
   * 从 agent 自己的 ctx 上收掉这些工具：用 deny 过滤，只列实际存在的名字，
   * 避免因为某个可选插件未装配而让 restrict() 整体失败。
   */
  function restrictStage2(agent) {
    const tools = agent && agent.ctx && agent.ctx.tools;
    if (!tools || typeof tools.restrict !== 'function') {
      logSafe(log, 'ocr-stage2-tools-unavailable', {});
      return false;
    }
    let names = [];
    try {
      names = (typeof tools.definitions === 'function' ? tools.definitions() : [])
        .map((definition) => definition && definition.name)
        .filter(Boolean);
    } catch (err) {
      logSafe(log, 'ocr-stage2-tools-read-failed', { message: messageOf(err) });
      return false;
    }
    // 保留 subagent / subagent_fork：阶段 2 要靠团队把 N 本书拆给子代理。
    // 子代理不会继承父会话的 restrict，所以 agent/created 里还要再下发一次。
    const deny = names.filter((name) => /^(?:bash|pwsh|powershell|web_|job_|workflow|plugin_|browser_|computer)/.test(name));
    if (deny.length === 0) {
      logSafe(log, 'ocr-stage2-tools-none', {});
      return false;
    }
    try {
      tools.restrict({ deny });
      logSafe(log, 'ocr-stage2-tools-restricted', { deny });
      return true;
    } catch (err) {
      logSafe(log, 'ocr-stage2-tools-restrict-failed', { deny, message: messageOf(err) });
      return false;
    }
  }

  /**
   * 阶段 1 的会话 cwd 是 OCR 工作区，但真正要写的是仓库里的
   * `server/ocr/**` 与 `tests/ocr_core.py`。用 sandboxPolicy 给这个
   * Session 额外授权仓库根，权限只在当前进程内有效，插件卸载时撤销。
   */
  async function grantRepoWrite(controller, sessionId, repo) {
    if (grantedSessions.has(sessionId)) return;
    const sandbox = svc('sandboxPolicy');
    if (!sandbox || typeof sandbox.registerWritableRoot !== 'function') {
      logSafe(log, 'ocr-writable-root-missing', { sessionId, repo });
      return;
    }
    try {
      // create() 返回后 agent 可能还没在 agents 服务里注册完；给一小段重试
      // 窗口，拿不到就放弃（写仓库会失败，但会话本身仍能只读诊断）。
      let found = null;
      for (let attempt = 0; attempt < 10; attempt += 1) {
        found = await Promise.resolve(controller.resolveAgent(sessionId));
        if (found && found.agent) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      if (found && found.error) {
        logSafe(log, 'ocr-writable-root-unresolved', {
          sessionId,
          message: messageOf(found.error),
        });
        return;
      }
      const agent = found && found.agent ? found.agent : found;
      const session = agent && agent.session;
      if (!session) {
        logSafe(log, 'ocr-writable-root-no-session', { sessionId });
        return;
      }
      const dispose = sandbox.registerWritableRoot(session, repo);
      if (typeof dispose === 'function') writableGrants.push(dispose);
      grantedSessions.add(sessionId);
      logSafe(log, 'ocr-writable-root-granted', { sessionId, repo });
    } catch (err) {
      logSafe(log, 'ocr-writable-root-failed', { sessionId, message: messageOf(err) });
    }
  }

  async function createStageSession(controller, batch, stage) {
    const live = settings.read();
    const key = `${batch.id}:${stage}`;
    if (inFlight.has(key)) return;
    inFlight.add(key);
    try {
      const stage1 = stage === 'stage1';
      const repo = batch.repo || PLUGIN_ROOT;
      // 两个阶段都落在固定 OCR 工作区：阶段 1 的仓库写权限走
      // sandboxPolicy 的 session 级额外根，而不是把 cwd 设到仓库根。
      const cwd = OCR_WORKSPACE;
      fs.mkdirSync(cwd, { recursive: true });
      // 阶段 1 需要 shell 改 OCR 代码；阶段 2 默认用 ocr-review preset，
      // 在作用域创建期就不装 tool-bash/tool-web，避免“发布后再 restrict”不可靠。
      const preset = stage1
        ? (live.ocrPreset === 'ocr' ? 'ocr' : 'standard')
        : (live.ocrStage2Preset === 'standard' ? 'standard' : 'ocr-review');
      const workspace = await ensureWorkspace(
        svc('workspaceRegistry'),
        cwd,
        '知识管家 OCR',
      ).catch((err) => {
        logSafe(log, 'ocr-workspace-failed', { batchId: batch.id, stage, cwd, message: messageOf(err) });
        return null;
      });
      const location = workspace && workspace.id
        ? { workspaceId: workspace.id }
        : { cwd };
      if (!workspace) {
        // 没有 workspace 时仍把会话建出来，但 UI 不会把它归到任何目录下。
        logSafe(log, 'ocr-workspace-unresolved', { batchId: batch.id, stage, cwd });
      }
      let created;
      try {
        created = await controller.create({ ...location, agentPreset: preset });
      } catch (err) {
        if (preset === 'standard') throw err;
        if (!stage1) {
          // 阶段 2 绝不回退 standard：那会把 bash/网络重新装回来。
          logSafe(log, 'ocr-stage2-preset-failed', { preset, message: messageOf(err) });
          throw err;
        }
        logSafe(log, 'ocr-preset-fallback', { preset, message: messageOf(err) });
        created = await controller.create({ ...location, agentPreset: 'standard' });
      }
      const sessionId = created && created.sessionId;
      if (!sessionId) throw new Error('sessionController.create 没有返回 sessionId');
      const title = `OCR 阶段${stage1 ? '1' : '2'} · ${batch.id}`;
      try {
        await controller.rename({ sessionId, title });
      } catch (err) {
        logSafe(log, 'ocr-rename-failed', { sessionId, message: messageOf(err) });
      }
      if (stage1 && live.ocrAllowCodeEdit !== false) {
        await grantRepoWrite(controller, sessionId, repo);
      }
      const agent = await setApprovalNever(controller, sessionId);
      if (live.ocrTeam !== false) await enableAgentTeam(agent);
      if (!stage1) {
        // 先登记根会话，再发 prompt；团队子代理创建时据此识别并下发同样的限制。
        stage2Roots.add(String(sessionId));
        if (restrictStage2(agent)) restrictedStage2Roots.add(String(sessionId));
      }
      // 先写回 session id，再发 prompt：prompt 失败也不会重复建会话。
      await callDaemon('POST', `/ocr/batches/${encodeURIComponent(batch.id)}/sessions`, {
        [`${stage}_session_id`]: sessionId,
      });
      const text = stage1 ? stage1Prompt(batch, live, repo, cwd) : stage2Prompt(batch, live);
      // prompt 的第二个参数是准入用的 AbortSignal，必须传；少传会在入队前抛错。
      const admission = new AbortController();
      await controller.prompt({
        requestId: `ocr-${batch.id}-${stage}-${Date.now()}`,
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text }],
      }, admission.signal);
      armWatchdog(batch.id, stage, sessionId,
        stage1 ? live.ocrStage1TimeoutS : live.ocrStage2TimeoutS);
      logSafe(log, 'ocr-session-created', { batchId: batch.id, stage, sessionId });
    } catch (err) {
      logSafe(log, 'ocr-session-failed', { batchId: batch.id, stage, message: messageOf(err) });
    } finally {
      inFlight.delete(key);
    }
  }

  async function tick() {
    if (stopped || ticking) return;
    ticking = true;
    try {
      const live = settings.read();
      if (!live.ocrAgent) return;
      const controller = svc('sessionController');
      if (!controller) {
        logSafe(log, 'ocr-session-controller-missing', {});
        return;
      }
      const listing = await callDaemon('GET', '/ocr/batches?active=1');
      const batches = (listing && listing.batches) || [];
      for (const summary of batches) {
        if (stopped) return;
        // 插件重载/会话恢复后 runtime 授权会丢；只要阶段 1 会话还在跑，
        // 就补一次仓库写授权（grantRepoWrite 内部按 sessionId 去重）。
        if (summary.state === 'stage1' && summary.stage1_session_id
            && live.ocrAllowCodeEdit !== false && !grantedSessions.has(summary.stage1_session_id)) {
          try {
            const running = await controller.state({ sessionId: summary.stage1_session_id });
            if (running && running.running) {
              await grantRepoWrite(controller, summary.stage1_session_id, PLUGIN_ROOT);
            }
          } catch {
            /* 会话已结束或 state 不可用：跳过，等它自己收尾 */
          }
        }
        // 插件重载/进程恢复后，阶段 2 根会话的 runtime 工具限制可能丢失；
        // 补一次，并把已有根会话登记进 stage2Roots，后续团队子代理才会被追发限制。
        if (summary.state === 'stage2' && summary.stage2_session_id) {
          const rootId = String(summary.stage2_session_id);
          stage2Roots.add(rootId);
          if (!restrictedStage2Roots.has(rootId)) {
            try {
              const found = await controller.resolveAgent(summary.stage2_session_id);
              const agent = found && found.agent ? found.agent : found;
              if (agent && agent.session) {
                if (restrictStage2(agent)) restrictedStage2Roots.add(rootId);
              }
            } catch {
              /* 会话已结束或 agent 未注册：跳过，等下一轮 */
            }
          }
        }
        const needsStage1 = summary.state === 'stage1' && !summary.stage1_session_id;
        const needsStage2 = summary.state === 'stage2' && !summary.stage2_session_id;
        if (!needsStage1 && !needsStage2) continue;
        const full = await callDaemon('GET', `/ocr/batches/${encodeURIComponent(summary.id)}`);
        if (needsStage1) await createStageSession(controller, full, 'stage1');
        else if (needsStage2) await createStageSession(controller, full, 'stage2');
      }
    } catch (err) {
      logSafe(log, 'ocr-poll-failed', { message: messageOf(err) });
    } finally {
      ticking = false;
    }
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(async () => {
      await tick();
      schedule();
    }, POLL_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  // 阶段 2 的团队子代理走标准组合，不会自动继承父会话的 tools.restrict；
  // 在 agent/created 里按 parentSession 追发一次，保证子代理同样没有 bash/网络。
  if (typeof ctx.on === 'function') {
    offAgentCreated = ctx.on('agent/created', (payload) => {
      const agent = payload && payload.agent;
      const header = agent && agent.session && agent.session.header;
      const parent = header && header.parentSession;
      if (!parent || !stage2Roots.has(String(parent))) return;
      const id = String(agent.id || header.id || '');
      if (id) stage2Roots.add(id);
      restrictStage2(agent);
    });
  }

  // 首次立即跑一次，别等 4 秒。
  void tick();
  schedule();

  return {
    dispose() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      if (typeof offAgentCreated === 'function') {
        try {
          offAgentCreated();
        } catch {
          /* 监听已随上下文回收 */
        }
      }
      offAgentCreated = null;
      stage2Roots.clear();
      restrictedStage2Roots.clear();
      for (const dispose of writableGrants.splice(0)) {
        try {
          dispose();
        } catch {
          /* 注册已经随会话结束回收 */
        }
      }
      grantedSessions.clear();
      for (const key of [...watchdogs.keys()]) {
        const [batchId, stage] = key.split(':');
        clearWatchdog(batchId, stage);
      }
    },
  };
}
