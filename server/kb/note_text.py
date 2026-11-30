"""笔记纯文本解析：查询词、引用、wiki 链接与 claim 围栏。

纯函数，不依赖 SQLite / HTTP / GlobalNotes，供检索、引用、链接与 claim 共用：

- query_terms：英文按词切、中文按运行串 + bigram 切，过滤停用词后去重限长。
- citations：[[slug#p12]] / [[slug#heading]] / [[slug]]，含别名，canonical 去重。
- wikilinks：只收不带 # 的 [[slug]] / [[slug|alias]]，按 slug 去重。
- fenced_blocks：按 info string 提取三反引号围栏内容与字符区间。

约定的边界：
- 只认反引号围栏（不认 ~~~）；闭合围栏的反引号数不得少于开启围栏。
- 围栏内只有「纯反引号行」才可能闭合，围栏内的 ```json 之类行算正文。
- 未闭合的围栏整体丢弃；content 不含结尾换行，body[start:end] == content。
"""

import re

__all__ = [
    "MAX_CJK_TERM",
    "MAX_TERMS",
    "STOPWORDS",
    "citations",
    "fenced_blocks",
    "query_terms",
    "wikilinks",
]

# 中文运行串超过这个长度就不再整体入词，只留 bigram。
MAX_CJK_TERM = 8
# query_terms 默认最多返回多少个词。
MAX_TERMS = 24

# 停用词：单字虚词 + 常见疑问/指代/动作词。
# bigram 的过滤只由「两个字都是停用字」或「bigram 本身在表里」决定，
# 含实词的 bigram（例如「终止」「延留」）一律保留。
STOPWORDS = frozenset(
    {
        "的",
        "了",
        "是",
        "在",
        "和",
        "与",
        "及",
        "或",
        "怎么",
        "如何",
        "为什么",
        "什么",
        "可以",
        "需要",
        "这个",
        "那个",
        "我们",
        "你们",
        "他们",
        "处理",
        "问题",
        "笔记",
        "资料",
    }
)

# 由停用词拆出来的字，用于判断「两个停用字组成的 bigram」。
STOP_CHARS = frozenset("".join(STOPWORDS))

_CJK_RANGES = r"\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff"
# 一个 token 要么是连续 CJK，要么是连续英文/数字/下划线/连字符。
_TOKEN = re.compile(rf"[{_CJK_RANGES}]+|[A-Za-z0-9_-]+")
_WIKI = re.compile(r"\[\[([^\[\]]+)\]\]")
_PAGE = re.compile(r"[pP](\d+)")
_FENCE = re.compile(r"^[ \t]{0,3}(`{3,})(.*)$")


def _all_stop(text):
    return bool(text) and all(ch in STOP_CHARS for ch in text)


def _is_stop_unit(term):
    """整体是停用词，或由停用字组成（如「处理问题」「笔记资料」）。"""
    return term in STOPWORDS or _all_stop(term)


def query_terms(query, max_terms=MAX_TERMS):
    """把查询切成可检索的词：英文词 + 中文整串/2 字 bigram。

    - 英文/数字/下划线/连字符词小写保留（"4-3" 整体保留）。
    - CJK 串长度 <= 8 时整串入词，再生成全部 2 字 bigram；单字串只留单字。
    - 过滤纯停用词与「两字皆停用字」的 bigram，含实词的 bigram 保留。
    - 去重（保首次出现顺序），截断到 max_terms。
    """
    if not isinstance(query, str) or not query:
        return []
    if max_terms is None:
        max_terms = MAX_TERMS
    try:
        limit = int(max_terms)
    except (TypeError, ValueError):
        limit = MAX_TERMS
    if limit <= 0:
        return []

    terms = []
    seen = set()

    def add(term):
        if not term or term in seen:
            return
        seen.add(term)
        terms.append(term)

    for match in _TOKEN.finditer(query):
        token = match.group(0)
        if token[0].isascii():
            # 连字符/下划线可能被正则带到词尾（"延留-终止" 的 "-"），剔掉。
            word = token.strip("-_").lower()
            if word:
                add(word)
            continue

        if len(token) <= MAX_CJK_TERM and not _is_stop_unit(token):
            add(token)
        if len(token) < 1:
            continue
        if len(token) == 1:
            # 单字已在上面按整串处理（停用单字会被 _is_stop_unit 挡掉）。
            continue
        for index in range(len(token) - 1):
            gram = token[index : index + 2]
            if _is_stop_unit(gram):
                continue
            add(gram)

    return terms[:limit]


def _split_wiki(inner):
    """拆 [[target|alias]]：返回 (slug, frag, alias)，alias 为空时是 None。"""
    target, _sep, alias = inner.partition("|")
    target = target.strip()
    alias = alias.strip() or None
    slug, _hash, frag = target.partition("#")
    return slug.strip(), frag.strip(), alias


def citations(body):
    """提取 [[slug]] / [[slug#heading]] / [[slug#p12]] 并 canonical 化去重。

    canonical 形式：`slug`、`slug#heading`、`slug#p12`；页码的 p 统一小写、
    前导零去掉；`[[slug#p12|显示文本]]` 只取链接目标。空 slug 的引用丢弃。
    """
    if not isinstance(body, str) or not body:
        return []
    out = []
    seen = set()
    for match in _WIKI.finditer(body):
        slug, frag, _alias = _split_wiki(match.group(1))
        if not slug:
            continue
        if not frag:
            canonical = slug
        else:
            page = _PAGE.fullmatch(frag)
            if page:
                canonical = "{}#p{}".format(slug, int(page.group(1)))
            else:
                canonical = "{}#{}".format(slug, frag)
        if canonical in seen:
            continue
        seen.add(canonical)
        out.append(canonical)
    return out


def wikilinks(body):
    """提取不带 # 的 [[slug]] / [[slug|alias]]。

    返回 {"slug", "alias", "raw"}；raw 是原文里的整段 `[[...]]`。
    带 # 的引用（页码/标题）跳过；按 slug 去重，先出现的别名与原文优先。
    """
    if not isinstance(body, str) or not body:
        return []
    out = []
    seen = set()
    for match in _WIKI.finditer(body):
        slug, frag, alias = _split_wiki(match.group(1))
        if not slug or frag:
            continue
        if slug in seen:
            continue
        seen.add(slug)
        out.append({"slug": slug, "alias": alias, "raw": match.group(0)})
    return out


def _iter_lines(text):
    """逐行产出 (行首偏移, 不含换行的行, 是否有换行)。"""
    pos = 0
    total = len(text)
    while pos < total:
        newline = text.find("\n", pos)
        if newline < 0:
            yield pos, text[pos:], False
            return
        yield pos, text[pos:newline], True
        pos = newline + 1


def fenced_blocks(body, info="kb-claim"):
    """提取 info string 完全匹配（忽略首尾空白）的三反引号围栏块。

    返回 [{"info", "content", "start", "end"}]，按出现顺序；start/end 是
    围栏内正文的字符区间，content 已去掉结尾换行（body[start:end] == content）。
    未闭合的围栏不返回；围栏内以 ``` 开头但后面还有内容的行算正文。
    """
    if not isinstance(body, str) or not body:
        return []
    wanted = info.strip() if isinstance(info, str) else ""
    blocks = []
    in_block = False
    open_len = 0
    open_info = ""
    content_start = 0

    for line_start, raw_line, has_newline in _iter_lines(body):
        line = raw_line.rstrip("\r")
        match = _FENCE.match(line)
        if not in_block:
            # 开启围栏：``` 之后不能再出现反引号（那是正文里的行内代码）。
            if match and "`" not in match.group(2):
                open_len = len(match.group(1))
                open_info = match.group(2).strip()
                content_start = line_start + len(raw_line) + (1 if has_newline else 0)
                in_block = True
            continue
        # 闭合围栏：反引号数 >= 开启数，且后面只剩空白。
        if match and len(match.group(1)) >= open_len and not match.group(2).strip():
            end = line_start
            content = body[content_start:end]
            if content.endswith("\r\n"):
                content = content[:-2]
            elif content.endswith("\n"):
                content = content[:-1]
            if open_info == wanted:
                blocks.append(
                    {
                        "info": open_info,
                        "content": content,
                        "start": content_start,
                        "end": content_start + len(content),
                    }
                )
            in_block = False

    # 循环结束时仍 in_block：未闭合，丢弃。
    return blocks
