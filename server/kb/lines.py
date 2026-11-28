"""学习线（progress/<line_id>.json）的读写与 patch 语义。

规范见 plan §4.6 与 docs/API.md：
- rev 每次写 +1；PATCH 需要匹配的 rev，否则 409 conflict。
- patch 顶层浅合并；数组字段给数组默认“追加”，给 {"set": [...]} 才整体替换。
- sessions 直接追加；mastered/open_questions/next_actions/review_queue/milestones
  按 id / topic / action 去重。
"""

import os

from . import util
from .errors import bad_request, conflict, not_found

LINE_FORMAT = "knowledge-butler/line"
FORMAT_VERSION = 1
DEFAULT_STATUS = "active"
LINE_STATUSES = ("active", "paused", "done", "archived")
APPEND_FIELDS = (
    "mastered",
    "open_questions",
    "next_actions",
    "review_queue",
    "milestones",
    "sessions",
)
SERVER_FIELDS = ("format", "format_version", "line_id", "collection", "rev", "updated_at")
PATCH_KEYS = (
    "title",
    "goal",
    "status",
    "current",
    "mastered",
    "open_questions",
    "next_actions",
    "review_queue",
    "milestones",
    "sessions",
)

_TYPE_LABELS = ("doc_id", "slug", "topic", "action", "id", "title")


def _line_path(collection, line_id):
    if not isinstance(line_id, str) or not line_id.strip():
        raise not_found("学习线不存在", {"line_id": line_id})
    name = line_id.strip()
    if "/" in name or "\\" in name or ".." in name or "\x00" in name:
        raise not_found("学习线不存在", {"line_id": line_id})
    return util.safe_join(collection.progress_dir, name + ".json")


def _load(path):
    data = util.read_json(path, default=None)
    if not isinstance(data, dict):
        raise conflict(
            "学习线文件损坏，无法解析 JSON",
            {"path": path},
        )
    return data


def _summary(data, line_id):
    mastered = data.get("mastered") if isinstance(data.get("mastered"), list) else []
    questions = (
        data.get("open_questions")
        if isinstance(data.get("open_questions"), list)
        else []
    )
    return {
        "line_id": data.get("line_id") or line_id,
        "title": data.get("title") or "",
        "status": data.get("status") or DEFAULT_STATUS,
        "current": data.get("current"),
        "next_actions": data.get("next_actions") or [],
        "mastered_count": len(mastered),
        "open_questions_count": len(questions),
        "updated_at": data.get("updated_at"),
    }


def list_lines(collection):
    out = []
    for path in collection.line_files():
        line_id = os.path.basename(path)[: -len(".json")]
        try:
            data = _load(path)
        except Exception:
            out.append(
                {
                    "line_id": line_id,
                    "title": line_id,
                    "status": "error",
                    "current": None,
                    "next_actions": [],
                    "mastered_count": 0,
                    "open_questions_count": 0,
                    "updated_at": None,
                }
            )
            continue
        out.append(_summary(data, line_id))
    out.sort(key=lambda item: item.get("updated_at") or "", reverse=True)
    return out


def get_line(collection, line_id):
    path = _line_path(collection, line_id)
    if not os.path.isfile(path):
        raise not_found("学习线不存在", {"line_id": line_id})
    return _load(path)


def create_line(
    collection, title, goal="", status=DEFAULT_STATUS, line_id=None
):
    title = (title or "").strip()
    if not title:
        raise bad_request("学习线标题不能为空")
    status = status or DEFAULT_STATUS
    if status not in LINE_STATUSES:
        raise bad_request(
            "学习线状态不支持",
            {"status": status, "allowed": list(LINE_STATUSES)},
        )
    util.ensure_dir(collection.progress_dir, 0o700)
    if line_id:
        candidate = util.sanitize_name(line_id, fallback="line", max_len=48)
    else:
        candidate = util.new_id("ln", 8)
    if os.path.exists(os.path.join(collection.progress_dir, candidate + ".json")):
        candidate = util.unique_name(
            candidate,
            lambda key: os.path.exists(
                os.path.join(collection.progress_dir, key + ".json")
            ),
        )
    now = util.now_iso()
    data = {
        "format": LINE_FORMAT,
        "format_version": FORMAT_VERSION,
        "line_id": candidate,
        "title": title,
        "collection": collection.collection_id,
        "status": status,
        "goal": goal or "",
        "current": None,
        "mastered": [],
        "open_questions": [],
        "next_actions": [],
        "review_queue": [],
        "milestones": [],
        "sessions": [],
        "rev": 1,
        "updated_at": now,
    }
    path = os.path.join(collection.progress_dir, candidate + ".json")
    util.atomic_write_json(path, data, mode=0o600, backup=True)
    collection.store.audit(
        {
            "tool": "lines.create",
            "collection": collection.collection_id,
            "target": "progress/%s.json" % candidate,
            "rev": 1,
            "result": "ok",
        }
    )
    # 集合的 default_line 只在未设置时补上
    if not collection.meta.get("default_line"):
        collection.meta["default_line"] = candidate
        collection.write_meta()
    return data


def _item_key(item):
    if isinstance(item, dict):
        for key in _TYPE_LABELS:
            value = item.get(key)
            if value not in (None, ""):
                return "%s=%s" % (key, value)
    return util.json_dumps(item)


def _merge_appended(current, incoming, field):
    """默认追加（sessions 不去重），返回新列表。"""
    base = list(current) if isinstance(current, list) else []
    if field == "sessions":
        for item in incoming:
            base.append(item)
        return base
    seen = {_item_key(item) for item in base}
    for item in incoming:
        key = _item_key(item)
        if key in seen:
            continue
        seen.add(key)
        base.append(item)
    return base


def _clean_items(items, field):
    """校验数组元素并去重（sessions 除外），避免脏数据落盘。"""
    if not isinstance(items, list):
        raise bad_request("数组字段必须是数组", {"field": field})
    result = []
    seen = set()
    for index, item in enumerate(items):
        if isinstance(item, dict):
            pass
        elif isinstance(item, str):
            if not item.strip():
                raise bad_request(
                    "数组元素不能是空字符串", {"field": field, "index": index}
                )
        else:
            raise bad_request(
                "数组元素必须是对象或字符串",
                {"field": field, "index": index, "type": type(item).__name__},
            )
        if field == "sessions":
            result.append(item)
            continue
        key = _item_key(item)
        if key in seen:
            continue
        seen.add(key)
        result.append(item)
    return result


def apply_patch(data, patch):
    """在内存里应用 patch，返回新的 line dict（不改磁盘）。"""
    if not isinstance(patch, dict):
        raise bad_request("patch 必须是对象")
    new = dict(data)
    for key, value in patch.items():
        if key in SERVER_FIELDS:
            continue
        if key not in PATCH_KEYS:
            raise bad_request("不支持的 patch 字段", {"field": key})
        if key in APPEND_FIELDS:
            if isinstance(value, dict) and "set" in value:
                replacement = value["set"]
                if not isinstance(replacement, list):
                    raise bad_request("patch.set 必须是数组", {"field": key})
                new[key] = _clean_items(replacement, key)
            elif isinstance(value, list):
                new[key] = _clean_items(
                    _merge_appended(new.get(key), value, key), key
                )
            else:
                raise bad_request(
                    "数组字段只接受数组或 {\"set\": [...]}",
                    {"field": key},
                )
            continue
        if key == "current":
            if value is None:
                new["current"] = None
            elif isinstance(value, dict):
                merged = dict(new.get("current") or {})
                merged.update(value)
                new["current"] = merged
            else:
                raise bad_request("current 必须是对象或 null", {"field": key})
            continue
        if key == "status" and value not in LINE_STATUSES:
            raise bad_request(
                "学习线状态不支持",
                {"status": value, "allowed": list(LINE_STATUSES)},
            )
        new[key] = value
    new["rev"] = int(new.get("rev") or 0) + 1
    new["updated_at"] = util.now_iso()
    return new


def patch_line(collection, line_id, rev, patch):
    if rev is None or isinstance(rev, bool) or not isinstance(rev, int):
        raise bad_request("缺少或非法的 rev")
    path = _line_path(collection, line_id)
    if not os.path.isfile(path):
        raise not_found("学习线不存在", {"line_id": line_id})
    data = _load(path)
    current = data.get("rev")
    if current is None:
        current = 0
    try:
        current = int(current)
    except (TypeError, ValueError):
        current = 0
    if current != rev:
        raise conflict(
            "学习线已被修改，请基于最新版本重试",
            {"line_id": line_id, "current_rev": current, "base_rev": rev},
        )
    new = apply_patch(data, patch)
    util.atomic_write_json(path, new, mode=0o600, backup=True)
    collection.store.audit(
        {
            "tool": "lines.update",
            "collection": collection.collection_id,
            "target": "progress/%s.json" % line_id,
            "rev": new.get("rev"),
            "result": "ok",
        }
    )
    return new
