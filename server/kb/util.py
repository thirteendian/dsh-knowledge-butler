"""通用工具：时间、原子写、权限、路径安全、ID、文本处理。

所有落盘写入都走 atomic_write_*（临时文件 + fsync + rename），并可选保留 .bak。
"""

import hashlib
import json
import os
import re
import secrets
import shutil
import tempfile
import time
import unicodedata
from datetime import datetime

from .errors import KBError, path_escape

APP_VERSION = "0.1.0"

# Crockford base32（去掉易混淆的 I/L/O/U）
_ULID_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def now_iso():
    """本地时区 ISO-8601，例如 2026-11-27T19:44:08+08:00。"""
    return datetime.now().astimezone().isoformat(timespec="seconds")


def now_date():
    return datetime.now().astimezone().date().isoformat()


def iso_of(ts):
    return datetime.fromtimestamp(ts).astimezone().isoformat(timespec="seconds")


def new_id(prefix, length=10):
    """生成 `<prefix>_<ULID风格>` 标识：时间前缀 + 随机，天然有序且不重复。"""
    ms = int(time.time() * 1000)
    head = []
    for _ in range(10):
        head.append(_ULID_ALPHABET[ms % 32])
        ms //= 32
    body = "".join(_ULID_ALPHABET[b % 32] for b in secrets.token_bytes(length))
    return "%s_%s%s" % (prefix, "".join(reversed(head)), body)


def ensure_dir(path, mode=0o700):
    os.makedirs(path, mode=mode, exist_ok=True)
    try:
        os.chmod(path, mode)
    except OSError:
        pass
    return path


def coerce_bool(value, default=True):
    """把配置里的「布尔」规范化。

    不能用 ``bool(value)``：字符串 ``"false"`` 也是真值，会把用户明确关掉的
    开关（例如 rerank.enabled）重新打开。这里只接受真正的 bool、常见的
    true/false 写法与 0/1；无法识别时回落到 default（读旧配置时容错）。
    """
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        text = value.strip().lower()
        if text in ("true", "1", "yes", "on"):
            return True
        if text in ("false", "0", "no", "off"):
            return False
        return default
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    return default


def chmod_file(path, mode=0o600):
    try:
        os.chmod(path, mode)
    except OSError:
        pass


def _fsync_dir(path):
    try:
        fd = os.open(path, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)


def _write_temp(directory, data, mode):
    fd, tmp = tempfile.mkstemp(prefix=".tmp-", dir=directory)
    try:
        os.fchmod(fd, mode)
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return tmp


def atomic_write_bytes(path, data, mode=0o600, backup=False):
    """原子写字节；backup=True 时把旧文件复制为 <path>.bak（保留最近一次）。"""
    directory = os.path.dirname(os.path.abspath(path)) or "."
    ensure_dir(directory, 0o700)
    tmp = _write_temp(directory, data, mode)
    try:
        if backup and os.path.exists(path):
            try:
                with open(path, "rb") as fh:
                    old_bytes = fh.read()
                tmp_bak = _write_temp(directory, old_bytes, mode)
                os.replace(tmp_bak, path + ".bak")
            except OSError:
                pass
        os.replace(tmp, path)
        chmod_file(path, mode)
        _fsync_dir(directory)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return path


def atomic_write_text(path, text, mode=0o600, backup=False):
    return atomic_write_bytes(path, text.encode("utf-8"), mode=mode, backup=backup)


def atomic_write_json(path, obj, mode=0o600, backup=True):
    text = json.dumps(obj, ensure_ascii=False, indent=2) + "\n"
    return atomic_write_text(path, text, mode=mode, backup=backup)


def read_json(path, default=None):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except FileNotFoundError:
        return default
    except (OSError, ValueError):
        if default is not None:
            return default
        raise


def read_text(path):
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        return fh.read()


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def sha256_file(path, chunk=1024 * 256):
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            block = fh.read(chunk)
            if not block:
                break
            digest.update(block)
    return digest.hexdigest()


def sha256_text(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def safe_join(root, relative, allow_missing=True):
    """把相对路径拼到 root 下，拒绝绝对路径/`..`/符号链接逃逸。"""
    if relative is None:
        raise path_escape("缺少相对路径")
    rel = str(relative)
    if "\x00" in rel:
        raise path_escape("路径含 NUL 字符")
    if os.path.isabs(rel):
        raise path_escape("不允许绝对路径", {"path": rel})
    norm = os.path.normpath(rel)
    parts = [p for p in norm.split(os.sep) if p not in ("", ".")]
    if not parts or any(p == ".." for p in parts):
        raise path_escape("路径不能包含 `..`", {"path": rel})
    root_real = os.path.realpath(root)
    target = os.path.realpath(os.path.join(root_real, *parts))
    if target != root_real and not target.startswith(root_real + os.sep):
        raise path_escape("路径越出仓库目录", {"path": rel})
    if not allow_missing and not os.path.exists(target):
        raise path_escape("路径不存在", {"path": rel})
    return target


def checked_absolute_path(raw, what="路径"):
    """校验用户给的绝对路径：必须绝对、不含 `..`、不含 NUL。"""
    if not isinstance(raw, str) or not raw.strip():
        raise KBError("path_escape", "%s不能为空" % what, {})
    path = raw.strip()
    if "\x00" in path:
        raise path_escape("%s含 NUL 字符" % what, {"path": raw})
    if not os.path.isabs(os.path.expanduser(path)):
        raise path_escape("%s必须是绝对路径" % what, {"path": raw})
    expanded = os.path.expanduser(path)
    parts = expanded.split(os.sep)
    if any(p == ".." for p in parts):
        raise path_escape("%s不能包含 `..`" % what, {"path": raw})
    norm = os.path.normpath(expanded)
    if norm in (os.sep, os.path.expanduser("~"), "/tmp", "/Users", "/Applications"):
        raise path_escape("%s过于宽泛，拒绝在此建立/加入仓库" % what, {"path": raw})
    return norm


def is_inside(root, path):
    root_real = os.path.realpath(root)
    target_real = os.path.realpath(path)
    return target_real == root_real or target_real.startswith(root_real + os.sep)


# 文件名/标题里允许保留的字符：Unicode 字母数字、汉字、空格与少量安全符号
_UNSAFE_NAME = re.compile(r"[\x00-\x1f\x7f/\\:*?\"<>|]+")
_SPACE_RUN = re.compile(r"\s+")


def sanitize_name(name, fallback="untitled", max_len=80):
    """清洗文件名/标题为安全的单段名称（保留中文），去重靠后缀。"""
    if not isinstance(name, str):
        name = str(name or "")
    name = unicodedata.normalize("NFC", name)
    name = _UNSAFE_NAME.sub("-", name).strip().strip(".")
    name = _SPACE_RUN.sub("-", name)
    name = name.strip("-._")
    if not name:
        name = fallback
    return name[:max_len].strip("-._") or fallback


def slugify(text, fallback="untitled", max_len=60):
    """标题 → 可读 slug：保留中文与字母数字，空格/标点折成 '-'。"""
    if not isinstance(text, str):
        text = str(text or "")
    text = unicodedata.normalize("NFC", text).strip()
    text = _UNSAFE_NAME.sub("-", text)
    # 先按连续符号折叠（保留 '-' 与 '_'）
    text = re.sub(r"[\s]+", "-", text)
    text = re.sub(r"[^\w\u4e00-\u9fff\-]+", "-", text, flags=re.UNICODE)
    text = re.sub(r"-{2,}", "-", text).strip("-._")
    if not text:
        text = fallback
    return text[:max_len].strip("-._") or fallback


def unique_name(base, exists):
    """base 已存在时依次尝试 base-2、base-3……"""
    if not exists(base):
        return base
    index = 2
    while exists("%s-%d" % (base, index)):
        index += 1
    return "%s-%d" % (base, index)


def split_words(text, max_len=40):
    return [w for w in re.split(r"[\s,，。;；、]+", text or "") if w][:max_len]


def truncate(text, limit):
    """按字符截断，返回 (text, truncated)。"""
    if text is None:
        return "", False
    if len(text) <= limit:
        return text, False
    return text[:limit], True


def json_dumps(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def boolish(value):
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "on", "y")
    return False


def int_or(value, default=0):
    try:
        if value is None or value == "":
            return default
        return int(value)
    except (TypeError, ValueError):
        return default


def coerce_str_list(value, limit=64):
    """把标签/来源等字段规整成字符串列表。"""
    if value is None:
        return []
    if isinstance(value, str):
        items = [x.strip() for x in re.split(r"[,\n]", value) if x.strip()]
    elif isinstance(value, (list, tuple, set)):
        items = []
        for item in value:
            if isinstance(item, str):
                if item.strip():
                    items.append(item.strip())
            elif isinstance(item, (int, float)):
                items.append(str(item))
    else:
        return []
    out = []
    seen = set()
    for item in items:
        if item not in seen:
            seen.add(item)
            out.append(item)
    return out[:limit]


def copy_file(src, dst, mode=0o600):
    """复制文件（用于导入原始资料 / 回收站），保留权限收紧。"""
    ensure_dir(os.path.dirname(dst))
    directory = os.path.dirname(os.path.abspath(dst))
    fd, tmp = tempfile.mkstemp(prefix=".tmp-", dir=directory)
    try:
        os.fchmod(fd, mode)
        with open(src, "rb") as fi, os.fdopen(fd, "wb") as fo:
            shutil.copyfileobj(fi, fo, 1024 * 256)
            fo.flush()
            os.fsync(fo.fileno())
        os.chmod(tmp, mode)
        os.replace(tmp, dst)
        _fsync_dir(directory)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return dst


def unique_path(base_path, exists=None):
    """文件路径冲突时加 -2/-3……（按扩展名插在主体后）。"""
    exists = exists or os.path.exists
    if not exists(base_path):
        return base_path
    root, ext = os.path.splitext(base_path)
    index = 2
    while exists("%s-%d%s" % (root, index, ext)):
        index += 1
    return "%s-%d%s" % (root, index, ext)
