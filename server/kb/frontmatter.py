"""笔记 frontmatter 的极简 YAML 子集解析与渲染。

只支持 plan §4.4 用到的形态：
    ---
    key: value
    list: [a, b]
    tags:
      - a
      - b
    ---
不引入 PyYAML；解析失败返回中文错误，由调用方把笔记标成 error，绝不自动改写原文。
"""

import json
import re

_KEY_RE = re.compile(r"^([A-Za-z0-9_.-]+)\s*:\s*(.*)$")
_ITEM_RE = re.compile(r"^(\s+)-\s+(.*)$")
_TRUE = ("true", "yes", "on")
_FALSE = ("false", "no", "off")

# 笔记 frontmatter 的固定键序
NOTE_ORDER = (
    "id",
    "title",
    "status",
    "collection",
    "line",
    "type",
    "tags",
    "sources",
    "created",
    "updated",
    "rev",
)


def split(text):
    """返回 (frontmatter 原文或 None, 正文)。"""
    raw = (text or "").lstrip("\ufeff")
    if not raw.startswith("---"):
        return None, raw
    lines = raw.splitlines(keepends=True)
    if not lines or lines[0].strip() != "---":
        return None, raw
    for index in range(1, len(lines)):
        if lines[index].strip() in ("---", "..."):
            block = "".join(lines[1:index])
            body = "".join(lines[index + 1 :])
            # 去掉 frontmatter 后紧跟的一个空行
            if body.startswith("\r\n"):
                body = body[2:]
            elif body.startswith("\n"):
                body = body[1:]
            return block, body
    raise ValueError("frontmatter 未闭合（缺少第二个 --- 行）")


def _strip_comment(value):
    """去掉未加引号值后的 ` # 注释`。"""
    quote = None
    for index, ch in enumerate(value):
        if quote:
            if ch == quote:
                quote = None
            continue
        if ch in ("'", '"'):
            quote = ch
        elif ch == "#" and index > 0 and value[index - 1] in " \t":
            return value[:index].rstrip()
    return value


def _unquote(value):
    value = value.strip()
    if len(value) >= 2 and value[0] == '"' and value[-1] == '"':
        try:
            return json.loads(value)
        except ValueError:
            return value[1:-1]
    if len(value) >= 2 and value[0] == "'" and value[-1] == "'":
        return value[1:-1].replace("''", "'")
    return value


def _split_list(body):
    items = []
    buf = []
    quote = None
    depth = 0
    for ch in body:
        if quote:
            buf.append(ch)
            if ch == quote:
                quote = None
            continue
        if ch in ("'", '"'):
            quote = ch
            buf.append(ch)
        elif ch in "[{":
            depth += 1
            buf.append(ch)
        elif ch in "]}":
            depth -= 1
            buf.append(ch)
        elif ch == "," and depth == 0:
            items.append("".join(buf))
            buf = []
        else:
            buf.append(ch)
    if "".join(buf).strip():
        items.append("".join(buf))
    return [item.strip() for item in items if item.strip()]


def _scalar(value):
    value = value.strip()
    # 带引号的值一律按字符串处理：`"123"` 不该变成 int，`"null"` 也不该变成
    # None（用户显式写了引号就是在声明「这是字符串」）。
    if _is_quoted(value):
        return _unquote(value)
    if value == "" or value in ("null", "~", "Null", "NULL"):
        return None
    if len(value) >= 2 and value[0] == "[" and value[-1] == "]":
        return [_scalar(item) for item in _split_list(value[1:-1])]
    lowered = value.lower()
    if lowered in _TRUE:
        return True
    if lowered in _FALSE:
        return False
    if re.fullmatch(r"-?\d+", value):
        return int(value)
    if re.fullmatch(r"-?\d+\.\d+", value):
        return float(value)
    return _unquote(value)


def _is_quoted(value):
    """值是否被成对的单/双引号整体包住。"""
    if len(value) < 2:
        return False
    if value[0] == '"' and value[-1] == '"':
        return True
    return value[0] == "'" and value[-1] == "'"


def parse_block(block):
    """解析 frontmatter 原文字符串 → dict；失败抛 ValueError（中文）。"""
    meta = {}
    if block is None:
        return meta
    lines = block.splitlines()
    index = 0
    while index < len(lines):
        line = lines[index]
        index += 1
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if line[:1].isspace():
            raise ValueError("frontmatter 第 %d 行缩进异常" % index)
        match = _KEY_RE.match(line)
        if not match:
            raise ValueError("frontmatter 第 %d 行无法解析" % index)
        key, raw_value = match.group(1), _strip_comment(match.group(2)).strip()
        if raw_value == "":
            # 可能是块状列表，也可能只是空值
            items = []
            while index < len(lines):
                item = _ITEM_RE.match(lines[index])
                if not item:
                    break
                items.append(_scalar(_strip_comment(item.group(2))))
                index += 1
            meta[key] = items if items else None
            continue
        meta[key] = _scalar(raw_value)
    return meta


def parse(text):
    """返回 (meta, body, raw_block)。frontmatter 坏掉抛 ValueError。"""
    block, body = split(text)
    return parse_block(block), body, block


def _quote(value):
    if re.fullmatch(r"[A-Za-z0-9_\u4e00-\u9fff][A-Za-z0-9_./\u4e00-\u9fff -]*", value) and (
        value.lower() not in _TRUE + _FALSE
    ):
        return value
    return json.dumps(value, ensure_ascii=False)


def _render_value(value):
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, (list, tuple)):
        return "[" + ", ".join(_render_value(item) for item in value) + "]"
    if isinstance(value, dict):
        return json.dumps(value, ensure_ascii=False, sort_keys=True)
    return _quote(str(value))


def render(meta, order=None):
    """渲染成 `---\\n...\\n---\\n\\n`；固定键序，未知键按字母序追加。"""
    meta = dict(meta or {})
    keys = []
    for key in order or NOTE_ORDER:
        if key in meta:
            keys.append(key)
    for key in sorted(meta):
        if key not in keys:
            keys.append(key)
    lines = ["---"]
    for key in keys:
        lines.append("%s: %s" % (key, _render_value(meta[key])))
    lines.append("---")
    lines.append("")
    lines.append("")
    return "\n".join(lines)
