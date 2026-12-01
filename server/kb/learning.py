"""学习领域层的纯模型、校验与 DTO 辅助函数。

本模块不访问文件或 SQLite。持久化与事务边界见 ``learning_store.py``。
"""

import json
import math
import re
import unicodedata
from dataclasses import dataclass

from . import util
from .errors import bad_request

SCHEMA_VERSION = 1
RELATION_TYPES = (
    "part_of",
    "prerequisite",
    "related",
    "instantiates",
    "assesses",
    "trains_with",
)
# related 只用于回顾；part_of 用于结构/派生汇总。二者都不能成为同步策略的边。
SYNC_RELATION_TYPES = ("prerequisite", "instantiates", "assesses", "trains_with")
SCOPE_TYPES = ("shared", "domain", "line")
LINE_STATUSES = ("active", "paused", "done")
FORMULA_VERSION = "domain-mean-effective-v1"


def required_id(value, field):
    if not isinstance(value, str) or not value.strip():
        raise bad_request("%s 必须是非空字符串" % field, {"field": field})
    value = value.strip()
    if len(value) > 200 or "\x00" in value:
        raise bad_request("%s 不合法" % field, {"field": field})
    return value


def required_text(value, field, max_len=500):
    if not isinstance(value, str) or not value.strip():
        raise bad_request("%s 必须是非空字符串" % field, {"field": field})
    value = value.strip()
    if len(value) > max_len:
        raise bad_request("%s 过长" % field, {"field": field, "max": max_len})
    return value


def json_dict(value, field="metadata"):
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise bad_request("%s 必须是对象" % field, {"field": field})
    try:
        json.dumps(value, ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise bad_request("%s 不是合法 JSON" % field, {"field": field}) from exc
    return value


def json_value(value, field="evidence"):
    if value is None:
        return {}
    try:
        json.dumps(value, ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise bad_request("%s 不是合法 JSON" % field, {"field": field}) from exc
    return value


def canonical_json(value):
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    )


def fingerprint(value):
    return util.sha256_text(canonical_json(value))


def relation_type(value, allow_none=False):
    if value is None and allow_none:
        return None
    value = required_id(value, "relation")
    if value not in RELATION_TYPES:
        raise bad_request(
            "未知知识点关系：%s" % value,
            {"field": "relation", "allowed": list(RELATION_TYPES)},
        )
    return value


def sync_relation_type(value):
    if value is None:
        return None
    value = relation_type(value)
    if value not in SYNC_RELATION_TYPES:
        raise bad_request(
            "%s 关系不能用于同步策略；related 仅回顾，part_of 仅用于层级汇总" % value,
            {"field": "relation", "allowed": list(SYNC_RELATION_TYPES)},
        )
    return value


def number(value, field):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise bad_request("%s 必须是数字" % field, {"field": field})
    value = float(value)
    if not math.isfinite(value):
        raise bad_request("%s 必须是有限数字" % field, {"field": field})
    return value


def delta_value(value, field="delta", allow_zero=False):
    value = number(value, field)
    if value < -1 or value > 1 or (not allow_zero and value == 0):
        bounds = "[-1, 1]"
        raise bad_request(
            "%s 必须位于 %s%s" % (field, bounds, "" if allow_zero else " 且不能为 0"),
            {"field": field},
        )
    return value


def weight_value(value):
    value = number(value, "weight")
    if value <= 0 or value > 4:
        raise bad_request("weight 必须位于 (0, 4]", {"field": "weight"})
    return value


def clamp_score(value):
    return max(0.0, min(1.0, float(value)))


@dataclass(frozen=True)
class Scope:
    """ConceptProgress 的独立作用域。line 可带 domain 作为证据上下文。"""

    scope_type: str
    domain_id: str = None
    line_id: str = None

    def __post_init__(self):
        if self.scope_type not in SCOPE_TYPES:
            raise bad_request(
                "未知进度作用域：%s" % self.scope_type,
                {"field": "scope_type", "allowed": list(SCOPE_TYPES)},
            )
        if self.domain_id is not None:
            required_id(self.domain_id, "domain_id")
        if self.line_id is not None:
            required_id(self.line_id, "line_id")
        if self.scope_type == "shared" and (self.domain_id or self.line_id):
            raise bad_request("shared 作用域不能接受 domain_id/line_id")
        if self.scope_type == "domain" and (not self.domain_id or self.line_id):
            raise bad_request("domain 作用域要求 domain_id，且不能接受 line_id")
        if self.scope_type == "line" and not self.line_id:
            raise bad_request("line 作用域要求 line_id")

    @property
    def key(self):
        if self.scope_type == "shared":
            return "shared"
        if self.scope_type == "domain":
            return "domain:%s" % self.domain_id
        if self.domain_id:
            return "line:%s@domain:%s" % (self.line_id, self.domain_id)
        return "line:%s" % self.line_id

    def as_dict(self):
        return {
            "scope_type": self.scope_type,
            "scope_key": self.key,
            "domain_id": self.domain_id,
            "line_id": self.line_id,
        }

    @classmethod
    def of(cls, scope_type="shared", domain_id=None, line_id=None):
        return cls(scope_type=scope_type, domain_id=domain_id, line_id=line_id)


def effective_score(direct_score, transfer_score):
    """直接证据优先取更强状态；没有把同步效果伪装成直接证据。"""

    values = [v for v in (direct_score, transfer_score) if v is not None]
    return max(values) if values else None


def mastery_level(score):
    if score is None:
        return "unassessed"
    if score < 0.25:
        return "introduced"
    if score < 0.5:
        return "developing"
    if score < 0.75:
        return "practicing"
    if score < 0.95:
        return "secure"
    return "mastered"


def legacy_text(item, field="topic"):
    if isinstance(item, str):
        return required_text(item, field)
    if not isinstance(item, dict):
        raise bad_request("旧学习项必须是字符串或对象")
    keys = [field, "topic", "question", "action", "title", "note_id"]
    for key in keys:
        value = item.get(key)
        if value not in (None, ""):
            return required_text(str(value), key)
    raise bad_request("旧学习项缺少可迁移文本", {"field": field})


def normalize_legacy_text(value):
    value = unicodedata.normalize("NFKC", value).casefold()
    return re.sub(r"\s+", " ", value).strip()


def legacy_identity(item, field="topic"):
    """note_id 优先，否则跨 mastered/review 等字段统一同一规范化文本。"""

    if isinstance(item, dict) and item.get("note_id") not in (None, ""):
        return "note:%s" % required_id(str(item["note_id"]), "note_id")
    return "text:%s" % normalize_legacy_text(legacy_text(item, field))


def legacy_concept_id(identity):
    return "con_legacy_" + util.sha256_text(identity)[:24]


def legacy_event_id(collection_id, line_id, domain_id, identity):
    raw = canonical_json([collection_id or "", line_id or "", domain_id, identity])
    return "evt_legacy_" + util.sha256_text(raw)[:24]
