"""错误码与异常。

错误码是契约（docs/API.md §2 与 plan §7.5）里的固定集合，不得新增/改名。
HTTP 状态码映射见 CODE_STATUS；no_match 不抛异常（搜索用 degraded 表达），
但保留映射以便未来使用。
"""

# 契约固定错误码集合
CODES = (
    "missing_credentials",
    "provider_error",
    "stale_index",
    "no_match",
    "not_found",
    "conflict",
    "too_large",
    "unsupported_type",
    "unsupported_filter",
    "invalid_store",
    "invalid_collection",
    "path_escape",
    "db_busy",
    "interrupted",
    "bad_request",
    "internal",
)

# 错误码 → HTTP 状态码（契约允许 400/403/404/409/413/415/500/503）
CODE_STATUS = {
    "missing_credentials": 403,
    "provider_error": 503,
    "stale_index": 409,
    "no_match": 200,
    "not_found": 404,
    "conflict": 409,
    "too_large": 413,
    "unsupported_type": 415,
    "unsupported_filter": 400,
    "invalid_store": 400,
    "invalid_collection": 400,
    "path_escape": 400,
    "db_busy": 503,
    "interrupted": 409,
    "bad_request": 400,
    "internal": 500,
}


class KBError(Exception):
    """业务错误：携带契约错误码、人类可读中文消息与可选 detail。"""

    def __init__(self, code, message, detail=None):
        if code not in CODE_STATUS:
            # 防御：不允许实现里冒出契约外错误码
            detail = {"unknown_code": code, "detail": detail}
            code = "internal"
        super().__init__(message)
        self.code = code
        self.message = message
        self.detail = detail if detail is not None else {}

    @property
    def status(self):
        return CODE_STATUS[self.code]

    def to_payload(self):
        return {
            "ok": False,
            "error": {
                "code": self.code,
                "message": self.message,
                "detail": self.detail,
            },
        }

    def __repr__(self):
        return "KBError(%s, %r)" % (self.code, self.message)


def bad_request(message, detail=None):
    return KBError("bad_request", message, detail)


def not_found(message, detail=None):
    return KBError("not_found", message, detail)


def invalid_store(message, detail=None):
    return KBError("invalid_store", message, detail)


def invalid_collection(message, detail=None):
    return KBError("invalid_collection", message, detail)


def path_escape(message="路径不合法或越出仓库目录", detail=None):
    return KBError("path_escape", message, detail)


def conflict(message, detail=None):
    return KBError("conflict", message, detail)


def too_large(message, detail=None):
    return KBError("too_large", message, detail)


def unsupported_type(message, detail=None):
    return KBError("unsupported_type", message, detail)


def unsupported_filter(message, detail=None):
    return KBError("unsupported_filter", message, detail)


def missing_credentials(message="缺少 SILICONFLOW_API_KEY", detail=None):
    return KBError("missing_credentials", message, detail)


def provider_error(message, detail=None):
    return KBError("provider_error", message, detail)


def db_busy(message="数据库繁忙，请稍后重试", detail=None):
    return KBError("db_busy", message, detail)


def internal(message, detail=None):
    return KBError("internal", message, detail)
