#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""知识管家 MCP stdio 桥。

纯标准库实现 newline-delimited JSON-RPC 2.0（不使用 mcp SDK，以便把客户端
请求的 protocolVersion 原样回显）。本进程只做 JSON-RPC ↔ HTTP 转发，不读写
SQLite、也不读写仓库文件；真正的数据由 butlerd 提供（契约见 docs/API.md）。

- 传输：stdin/stdout，每行一条完整 JSON-RPC 消息；stdout 只允许出现 JSON-RPC
  响应，日志全部写 stderr。
- 配置：runtime 目录取 $KB_RUNTIME_DIR，缺省 ~/.dsh/knowledge-butler；
  从 <runtime_dir>/runtime.json 读取 {port, token}，每个请求带
  Authorization: Bearer <token>；SILICONFLOW_API_KEY 通过 x-kb-key 头透传
  （daemon 只在内存里用；为空则不带该头）。
- 容错：runtime.json 缺失 / daemon 不可达时工具返回 isError:true 与
  {"error":{"code":"daemon_unavailable",...}}，进程不崩溃。

用法：
    python3 server/mcp_server.py             # 作为 MCP stdio 服务器运行
    python3 server/mcp_server.py --selftest  # 临时目录自检（8 项）
"""

from __future__ import annotations

import argparse
import atexit
import json
import os
import random
import re
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib import error as urlerror
from urllib import parse as urlparse
from urllib import request as urlrequest

# ---------------------------------------------------------------------------
# 常量
# ---------------------------------------------------------------------------

SERVER_NAME = "kb"
SERVER_VERSION = "0.1.0"
PROTOCOL_FALLBACK = "2024-11-05"
SUPPORTED_PROTOCOL_VERSIONS = ("2025-06-18", "2025-03-26", PROTOCOL_FALLBACK)

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_RUNTIME_DIR = Path.home() / ".dsh" / "knowledge-butler"
BUTLERD_ENTRY = PLUGIN_ROOT / "server" / "butlerd.py"

HTTP_TIMEOUT = 60          # 普通请求超时（秒）

# 本机 daemon 一律绕过系统代理：macOS 的系统代理会把 127.0.0.1 也劫持成 503。
_NO_PROXY = urlrequest.build_opener(urlrequest.ProxyHandler({}))
HTTP_SEARCH_TIMEOUT = 120  # kb_search / kb_get 允许更久（秒）
SPAWN_TIMEOUT = 8          # 自动拉起 daemon 最多等待（秒）
SELFTEST_SPAWN_TIMEOUT = 15

# 错误码 → HTTP 状态码兜底（daemon 返回信封时以信封里的 code 为准）
_STATUS_CODE_MAP = {
    400: "bad_request",
    401: "daemon_unavailable",
    403: "bad_request",
    404: "not_found",
    409: "conflict",
    413: "too_large",
    415: "unsupported_type",
    500: "internal",
    503: "internal",
}

# 页码标记：〔p.49〕 / 〔p. 49〕 / [p.49]
_PAGE_MARKER_RE = re.compile(r"[〔\[]\s*p\.\s*(\d+)\s*[〕\]]")


# ---------------------------------------------------------------------------
# 日志与通用小工具
# ---------------------------------------------------------------------------


def log(message: str) -> None:
    """日志只写 stderr，stdout 必须保持 JSON-RPC 纯净。"""
    print("[kb-mcp] %s" % message, file=sys.stderr, flush=True)


def now_iso() -> str:
    """带本地时区偏移的 ISO-8601 时间。"""
    return datetime.now().astimezone().isoformat(timespec="seconds")


def today_iso() -> str:
    return datetime.now().astimezone().date().isoformat()


def env_key() -> str:
    """SILICONFLOW_API_KEY 只在内存/请求头里使用，绝不写日志。"""
    return (os.environ.get("SILICONFLOW_API_KEY") or "").strip()


def redact(text: str) -> str:
    """把可能出现的 key 替换为 [redacted]（plan §7.5）。"""
    key = env_key()
    if key and key in text:
        text = text.replace(key, "[redacted]")
    return text


class ToolError(Exception):
    """业务错误：映射成 tools/call 的 isError:true，而不是 JSON-RPC 异常。"""

    def __init__(self, code: str, message: str, detail=None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.detail = detail

    def payload(self) -> dict:
        err = {"code": self.code, "message": redact(self.message)}
        if self.detail is not None:
            err["detail"] = self.detail
        return {"error": err}


class _TransportError(Exception):
    """daemon 不可达（连接失败/超时），由 DaemonClient 转成 daemon_unavailable。"""


# ---------------------------------------------------------------------------
# butlerd HTTP 客户端
# ---------------------------------------------------------------------------


class DaemonClient:
    """从 runtime.json 读取 port/token，向本地 butlerd 发 HTTP 请求。

    runtime.json 每次请求都重新读取，daemon 重启换端口后无需重启本进程。
    """

    def __init__(self, runtime_dir=None):
        self._override_runtime_dir = Path(runtime_dir) if runtime_dir else None
        self._spawn_proc = None
        self._spawn_token = None

    # -- 路径 / 运行文件 ----------------------------------------------------

    def runtime_dir(self) -> Path:
        if self._override_runtime_dir is not None:
            return self._override_runtime_dir
        raw = os.environ.get("KB_RUNTIME_DIR")
        return Path(raw).expanduser() if raw else DEFAULT_RUNTIME_DIR

    def _read_runtime(self):
        path = self.runtime_dir() / "runtime.json"
        try:
            raw = path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return None
        except OSError as exc:
            raise ToolError(
                "daemon_unavailable", "无法读取 runtime.json：%s" % exc
            ) from exc
        try:
            data = json.loads(raw)
        except ValueError:
            raise ToolError("daemon_unavailable", "runtime.json 不是合法 JSON")
        if not isinstance(data, dict):
            raise ToolError("daemon_unavailable", "runtime.json 结构不合法")
        port = data.get("port")
        token = data.get("token")
        if not isinstance(port, int) or not (1 <= port <= 65535):
            raise ToolError("daemon_unavailable", "runtime.json 缺少有效 port")
        if not isinstance(token, str) or not token:
            raise ToolError("daemon_unavailable", "runtime.json 缺少有效 token")
        return {"port": port, "token": token, "raw": data}

    @staticmethod
    def _allow_spawn() -> bool:
        raw = (os.environ.get("KB_ALLOW_SPAWN") or "").strip().lower()
        return raw in ("1", "true", "yes", "on")

    def _headers(self, token: str) -> dict:
        headers = {
            "Authorization": "Bearer %s" % token,
            "Accept": "application/json",
        }
        key = env_key()
        if key:
            headers["x-kb-key"] = key
        return headers

    # -- HTTP ---------------------------------------------------------------

    def request(self, method, path, query=None, body=None, timeout=HTTP_TIMEOUT):
        """发一个请求并返回 data；失败一律抛 ToolError（不抛裸异常）。"""
        runtime = self._read_runtime()
        if runtime is None:
            runtime = self._ensure_spawn()
        try:
            return self._do(runtime, method, path, query=query, body=body, timeout=timeout)
        except _TransportError as exc:
            # daemon 可能刚重启换了端口：重读一次 runtime 再试一遍
            fresh = self._read_runtime()
            if fresh and (fresh["port"], fresh["token"]) != (
                runtime["port"],
                runtime["token"],
            ):
                try:
                    return self._do(
                        fresh, method, path, query=query, body=body, timeout=timeout
                    )
                except _TransportError as exc2:
                    raise ToolError(
                        "daemon_unavailable",
                        "无法连接知识管家 daemon：%s" % exc2,
                    ) from exc2
            raise ToolError(
                "daemon_unavailable",
                "无法连接知识管家 daemon（%s）。请确认插件已启动或 daemon 已运行。"
                % exc,
            ) from exc

    def _do(self, runtime, method, path, query=None, body=None, timeout=HTTP_TIMEOUT):
        url = "http://127.0.0.1:%d%s" % (runtime["port"], path)
        if query:
            pairs = []
            for key, value in query.items():
                if value is None:
                    continue
                if isinstance(value, bool):
                    value = "1" if value else "0"
                pairs.append((key, str(value)))
            if pairs:
                url += "?" + urlparse.urlencode(pairs)

        data = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req = urlrequest.Request(
            url,
            data=data,
            method=method,
            headers=self._headers(runtime["token"]),
        )
        if body is not None:
            req.add_header("Content-Type", "application/json; charset=utf-8")

        try:
            with _NO_PROXY.open(req, timeout=timeout) as resp:
                payload = resp.read().decode("utf-8", "replace")
        except urlerror.HTTPError as exc:
            payload = exc.read().decode("utf-8", "replace")
            raise self._http_error(exc.code, payload) from None
        except (urlerror.URLError, TimeoutError, OSError) as exc:
            reason = getattr(exc, "reason", exc)
            raise _TransportError(str(reason)) from None

        return self._parse_envelope(payload)

    @staticmethod
    def _http_error(status, payload):
        try:
            obj = json.loads(payload)
        except ValueError:
            obj = None
        if isinstance(obj, dict) and obj.get("ok") is False:
            err = obj.get("error")
            if isinstance(err, dict) and err.get("code"):
                return ToolError(
                    str(err["code"]),
                    str(err.get("message") or "daemon 返回错误"),
                    err.get("detail"),
                )
        return ToolError(
            _STATUS_CODE_MAP.get(status, "internal"),
            "daemon 返回 HTTP %s" % status,
        )

    @staticmethod
    def _parse_envelope(payload: str):
        if not payload.strip():
            return {}
        try:
            obj = json.loads(payload)
        except ValueError:
            raise ToolError("internal", "daemon 返回了非 JSON 响应") from None
        if not isinstance(obj, dict):
            raise ToolError("internal", "daemon 响应结构不合法")
        if obj.get("ok") is False:
            err = obj.get("error")
            if isinstance(err, dict) and err.get("code"):
                raise ToolError(
                    str(err["code"]),
                    str(err.get("message") or "daemon 返回错误"),
                    err.get("detail"),
                )
            raise ToolError("internal", "daemon 返回错误但缺少 error.code")
        if obj.get("ok") is True:
            data = obj.get("data")
            return data if data is not None else {}
        # 宽容处理：没有信封的 JSON 直接当 data
        return obj

    # -- 拉起 daemon --------------------------------------------------------

    def _ensure_spawn(self):
        if not self._allow_spawn():
            raise ToolError(
                "daemon_unavailable",
                "知识管家 daemon 未运行（未找到 runtime.json）。"
                "请先在 DSH 中启用知识管家插件；或设置 KB_ALLOW_SPAWN=1 允许 MCP 桥自动拉起。",
            )
        return self._spawn()

    def _spawn(self, store_path=None, timeout=SPAWN_TIMEOUT):
        """用 sys.executable 拉起 server/butlerd.py，等待 runtime.json + /health。"""
        if not BUTLERD_ENTRY.exists():
            raise ToolError(
                "daemon_unavailable",
                "未找到 daemon 入口 %s，无法自动拉起 daemon。" % BUTLERD_ENTRY,
            )

        runtime_dir = self.runtime_dir()
        try:
            runtime_dir.mkdir(parents=True, exist_ok=True)
            os.chmod(runtime_dir, 0o700)
            log_dir = runtime_dir / "logs"
            log_dir.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise ToolError(
                "daemon_unavailable", "无法创建运行目录 %s：%s" % (runtime_dir, exc)
            ) from exc

        token = secrets.token_hex(24)
        cmd = [
            sys.executable,
            str(BUTLERD_ENTRY),
            "--runtime-dir",
            str(runtime_dir),
            "--port",
            "0",
            "--token",
            token,
        ]
        # 注：不同版本的 butlerd CLI 不一定接受 --store；统一先起 daemon，
        # 再由调用方（自检）通过 POST /stores/create 建临时 store。
        _ = store_path

        log_path = log_dir / "mcp-bridge-spawn.log"
        log("正在拉起 butlerd（runtime_dir=%s）" % runtime_dir)
        try:
            log_file = open(log_path, "ab")
        except OSError as exc:
            raise ToolError(
                "daemon_unavailable", "无法启动 butlerd：%s" % exc
            ) from exc
        try:
            proc = subprocess.Popen(
                cmd,
                cwd=str(PLUGIN_ROOT),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=log_file,
                start_new_session=True,
            )
        except OSError as exc:
            raise ToolError(
                "daemon_unavailable", "无法启动 butlerd：%s" % exc
            ) from exc
        finally:
            try:
                log_file.close()  # 子进程已继承 fd
            except Exception:
                pass

        deadline = time.monotonic() + timeout
        last_error = "启动超时"
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                last_error = "butlerd 启动后立即退出（exit=%s）" % proc.returncode
                break
            try:
                runtime = self._read_runtime()
            except ToolError as exc:
                last_error = exc.message
                runtime = None
            if runtime is not None:
                if runtime["token"] != token:
                    # 另一个实例抢先写好了 runtime.json；健康就复用它，别重复拉
                    try:
                        self._do(runtime, "GET", "/health", timeout=1.0)
                    except (_TransportError, ToolError):
                        pass
                    else:
                        try:
                            proc.terminate()
                            proc.wait(timeout=2)
                        except Exception:
                            pass
                        log("检测到其他实例已启动 butlerd，复用 runtime")
                        return runtime
                try:
                    self._do(runtime, "GET", "/health", timeout=1.0)
                except _TransportError:
                    last_error = "等待 /health 就绪"
                except ToolError as exc:
                    last_error = exc.message
                else:
                    self._spawn_proc = proc
                    self._spawn_token = runtime["token"]
                    log("butlerd 已就绪（pid=%s）" % proc.pid)
                    return runtime
            time.sleep(0.1)

        try:
            proc.terminate()
            proc.wait(timeout=2)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        tail = _tail_text(log_path, 600)
        raise ToolError(
            "daemon_unavailable",
            "自动拉起但 %s 秒内未就绪：%s%s"
            % (timeout, last_error, ("；日志：" + tail) if tail else ""),
        )

    # -- 退出 ---------------------------------------------------------------

    def close(self) -> None:
        """只关闭自己拉起的 daemon；宿主/别的实例拉起的不要动。"""
        proc = self._spawn_proc
        self._spawn_proc = None
        if proc is None:
            return
        try:
            runtime = self._read_runtime()
        except ToolError:
            runtime = None
        if runtime is not None and runtime["token"] == self._spawn_token:
            try:
                self._do(runtime, "POST", "/shutdown", body={}, timeout=3)
            except Exception:
                pass
        try:
            proc.wait(timeout=3)
        except Exception:
            try:
                proc.terminate()
                proc.wait(timeout=2)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass


def _tail_text(path: Path, limit: int) -> str:
    try:
        data = path.read_bytes()
    except OSError:
        return ""
    text = data[-limit:].decode("utf-8", "replace").strip()
    return text[-limit:] if text else ""


# ---------------------------------------------------------------------------
# 仓库/collection/文档 解析辅助
# ---------------------------------------------------------------------------


def list_stores(client: DaemonClient):
    data = client.request("GET", "/stores")
    stores = data.get("stores") if isinstance(data, dict) else None
    return stores if isinstance(stores, list) else []


def resolve_store(client: DaemonClient, store=None):
    stores = list_stores(client)
    if not stores:
        raise ToolError("invalid_store", "尚未注册任何知识库仓库（store）")
    if store:
        wanted = str(store).strip()
        for item in stores:
            if str(item.get("store_id")) == wanted or item.get("name") == wanted:
                return item
        lowered = wanted.lower()
        for item in stores:
            if str(item.get("store_id", "")).lower() == lowered:
                return item
            if str(item.get("name", "")).lower() == lowered:
                return item
        names = "、".join(str(s.get("name") or s.get("store_id")) for s in stores)
        raise ToolError(
            "invalid_store", "找不到 store「%s」；可用：%s" % (store, names)
        )
    for item in stores:
        if item.get("is_default"):
            return item
    return stores[0]


def list_collections(client: DaemonClient, store_id):
    path = "/stores/%s/collections" % urlparse.quote(str(store_id), safe="")
    # 同时带 store 查询参数：不同 daemon 实现可能只看路径或只看查询串
    data = client.request("GET", path, query={"store": store_id})
    collections = data.get("collections") if isinstance(data, dict) else None
    return collections if isinstance(collections, list) else []


def resolve_collection(client: DaemonClient, store=None, collection=None):
    store_obj = resolve_store(client, store)
    collections = list_collections(client, store_obj.get("store_id"))
    if not collections:
        raise ToolError(
            "invalid_collection",
            "store「%s」下没有任何 collection" % store_obj.get("name"),
        )
    if collection:
        wanted = str(collection).strip()
        for item in collections:
            if (
                str(item.get("collection_id")) == wanted
                or item.get("name") == wanted
            ):
                return store_obj, item
        lowered = wanted.lower()
        for item in collections:
            if str(item.get("collection_id", "")).lower() == lowered:
                return store_obj, item
            if str(item.get("name", "")).lower() == lowered:
                return store_obj, item
        names = "、".join(
            str(c.get("name") or c.get("collection_id")) for c in collections
        )
        raise ToolError(
            "invalid_collection",
            "store「%s」中找不到 collection「%s」；可用：%s"
            % (store_obj.get("name"), collection, names),
        )
    return store_obj, collections[0]


def list_docs(client: DaemonClient, store_id, collection_id):
    path = "/collections/%s/docs" % urlparse.quote(str(collection_id), safe="")
    data = client.request("GET", path, query={"store": store_id})
    docs = data.get("docs") if isinstance(data, dict) else None
    return docs if isinstance(docs, list) else []


def find_doc_by_slug(client: DaemonClient, slug, store=None):
    """按 slug（或 doc_id）在 store/collection 中定位文档。"""
    if store:
        stores = [resolve_store(client, store)]
    else:
        stores = list_stores(client)
    wanted = str(slug).strip()
    for store_obj in stores:
        for coll in list_collections(client, store_obj.get("store_id")):
            for doc in list_docs(
                client, store_obj.get("store_id"), coll.get("collection_id")
            ):
                if doc.get("slug") == wanted or str(doc.get("doc_id")) == wanted:
                    return store_obj, coll, doc
    raise ToolError("not_found", "找不到 slug/doc_id 为「%s」的资料" % slug)


def find_doc_location(client: DaemonClient, doc_id):
    """已知 doc_id 但缺 store/collection 时定位它（用于 404 兜底）。"""
    for store_obj in list_stores(client):
        for coll in list_collections(client, store_obj.get("store_id")):
            for doc in list_docs(
                client, store_obj.get("store_id"), coll.get("collection_id")
            ):
                if str(doc.get("doc_id")) == str(doc_id):
                    return store_obj, coll, doc
    return None


def find_note_location(client: DaemonClient, note_id):
    """兼容旧调用；全局笔记已经不再需要定位 store/collection。"""
    return None


def get_note(client: DaemonClient, note_id, store=None):
    """读取全局笔记；store 参数仅保留兼容，不参与定位。"""
    path = "/notes/%s" % urlparse.quote(str(note_id), safe="")
    return client.request("GET", path)


def list_lines(client: DaemonClient, store_id, collection_id):
    path = "/collections/%s/lines" % urlparse.quote(str(collection_id), safe="")
    data = client.request("GET", path, query={"store": store_id})
    lines = data.get("lines") if isinstance(data, dict) else None
    return lines if isinstance(lines, list) else []


def get_line(client: DaemonClient, store_obj, coll_obj, line):
    """按 line_id 或标题取学习线完整 JSON。"""
    line_id = str(line).strip()
    path = "/lines/%s" % urlparse.quote(line_id, safe="")
    params = {"store": store_obj.get("store_id"), "collection": coll_obj.get("collection_id")}
    try:
        return client.request("GET", path, query=params)
    except ToolError as exc:
        if exc.code != "not_found":
            raise
    for item in list_lines(
        client, store_obj.get("store_id"), coll_obj.get("collection_id")
    ):
        if item.get("line_id") == line_id or item.get("title") == line_id:
            return client.request(
                "GET",
                "/lines/%s" % urlparse.quote(str(item.get("line_id")), safe=""),
                query=params,
            )
    raise ToolError(
        "not_found", "找不到学习线「%s」（可用 line_id 或标题）" % line
    )


# ---------------------------------------------------------------------------
# 参数辅助
# ---------------------------------------------------------------------------


def _str_arg(args, name, required=False, max_len=None, default=None):
    value = args.get(name)
    if value is None or value == "":
        if required:
            raise ToolError("bad_request", "缺少必填参数 %s" % name)
        return default
    if not isinstance(value, str):
        raise ToolError("bad_request", "参数 %s 必须是字符串" % name)
    if max_len is not None and len(value) > max_len:
        raise ToolError(
            "too_large", "参数 %s 超长（%d > %d）" % (name, len(value), max_len)
        )
    return value


def _bytes_check(value, name, limit):
    if len(value.encode("utf-8")) > limit:
        raise ToolError(
            "too_large", "参数 %s 超过 %d KB 上限" % (name, limit // 1024)
        )


def _int_arg(args, name, default=None, minimum=None, maximum=None,
             required=False):
    value = args.get(name)
    if value is None or value == "":
        if required:
            raise ToolError("bad_request", "缺少必填参数 %s" % name)
        return default
    if isinstance(value, bool):
        raise ToolError("bad_request", "参数 %s 必须是整数" % name)
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise ToolError("bad_request", "参数 %s 必须是整数" % name)
    if isinstance(value, float) and not value.is_integer():
        raise ToolError("bad_request", "参数 %s 必须是整数" % name)
    if minimum is not None and number < minimum:
        raise ToolError("bad_request", "参数 %s 不能小于 %s" % (name, minimum))
    if maximum is not None and number > maximum:
        raise ToolError("bad_request", "参数 %s 不能大于 %s" % (name, maximum))
    return number


def _bool_arg(args, name, default=False):
    value = args.get(name)
    if value is None or value == "":
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in ("1", "true", "yes", "on"):
            return True
        if lowered in ("0", "false", "no", "off"):
            return False
    raise ToolError("bad_request", "参数 %s 必须是布尔值" % name)


def _enum_arg(args, name, allowed, default=None):
    value = args.get(name)
    if value is None or value == "":
        return default
    if value not in allowed:
        raise ToolError(
            "bad_request",
            "参数 %s 必须是 %s 之一" % (name, "|".join(allowed)),
        )
    return value


def _str_list_arg(args, name, default=None, max_items=200):
    value = args.get(name)
    if value is None or value == "":
        return default
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list):
        raise ToolError("bad_request", "参数 %s 必须是字符串数组" % name)
    if len(value) > max_items:
        raise ToolError("too_large", "参数 %s 元素过多" % name)
    result = []
    for item in value:
        if not isinstance(item, str):
            raise ToolError("bad_request", "参数 %s 只能包含字符串" % name)
        result.append(item)
    return result


def _sources(args):
    sources = _str_list_arg(args, "sources", default=None) or []
    return [s.strip().strip("[]").strip() for s in sources if s.strip()]


def _sources_block(sources):
    if not sources:
        return ""
    lines = ["", "", "## 引用", ""]
    for source in sources:
        text = source.strip().strip("[]").strip()
        if text:
            lines.append("- [[%s]]" % text)
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# 15 个工具的实现
# ---------------------------------------------------------------------------


def tool_kb_list(args, client):
    """列出 store / collection / 学习线树。"""
    stores = list_stores(client)
    tree = []
    default_store = None
    for store_obj in stores:
        sid = store_obj.get("store_id")
        if store_obj.get("is_default"):
            default_store = sid
        collections = []
        for coll in list_collections(client, sid):
            cid = coll.get("collection_id")
            try:
                lines = list_lines(client, sid, cid)
            except ToolError:
                lines = []
            item = {
                "collection_id": cid,
                "name": coll.get("name"),
                "description": coll.get("description"),
                "docs": coll.get("docs"),
                "notes": coll.get("notes"),
                "lines": coll.get("lines"),
                "index_status": coll.get("index_status"),
                "line_items": [
                    {
                        "line_id": line.get("line_id"),
                        "title": line.get("title"),
                        "status": line.get("status"),
                    }
                    for line in lines
                ],
            }
            collections.append(item)
        tree.append(
            {
                "store_id": sid,
                "name": store_obj.get("name"),
                "path": store_obj.get("path"),
                "exists": store_obj.get("exists"),
                "is_default": bool(store_obj.get("is_default")),
                "collections": collections,
            }
        )
    return {
        "stores": tree,
        "default_store": default_store,
        "note": None if tree else "尚未注册任何仓库，请先在知识管家面板中创建或加入仓库",
    }


def tool_kb_search(args, client):
    query = _str_arg(args, "query", required=True)
    target = _enum_arg(args, "target", ("all", "sources", "notes"), "all")
    mode = _enum_arg(args, "mode", ("hybrid", "keyword", "vector"), "hybrid")
    k = _int_arg(args, "k", 6, 1, 12)
    line = _str_arg(args, "line")
    debug = _bool_arg(args, "debug", False)
    all_collections = _bool_arg(args, "all_collections", False)
    include_superseded = _bool_arg(args, "include_superseded", False)
    status = _str_arg(args, "status")
    expand_links = _bool_arg(args, "expand_links", False)

    if target == "notes":
        data = client.request(
            "GET",
            "/notes/search",
            query={
                "q": query,
                "k": k,
                "mode": mode,
                "debug": debug,
                "include_superseded": include_superseded,
                "status": status,
                "expand_links": expand_links,
            },
            timeout=HTTP_SEARCH_TIMEOUT,
        )
        if not data.get("results"):
            detail = "、".join(data.get("degraded") or []) or "无命中"
            raise ToolError(
                "no_match",
                "全局笔记中没有检索到「%s」（%s）；不要编造引用。" % (query, detail),
            )
        return data

    if all_collections:
        store_obj = resolve_store(client, args.get("store"))
        collections = list_collections(client, store_obj.get("store_id"))
        if not collections:
            raise ToolError("invalid_collection", "该 store 下没有任何 collection")
        merged = []
        degraded = set()
        errors = []
        for coll in collections:
            path = "/collections/%s/search" % urlparse.quote(
                str(coll.get("collection_id")), safe=""
            )
            try:
                data = client.request(
                    "GET",
                    path,
                    query={
                        "store": store_obj.get("store_id"),
                        "q": query,
                        "k": k,
                        "mode": mode,
                        "target": "sources" if target == "all" else target,
                        "line": line,
                        "debug": debug,
                        "include_superseded": include_superseded,
                        "status": status,
                        "expand_links": expand_links,
                    },
                    timeout=HTTP_SEARCH_TIMEOUT,
                )
            except ToolError as exc:
                if exc.code == "no_match":
                    continue
                errors.append(
                    {
                        "collection": coll.get("name"),
                        "code": exc.code,
                        "message": exc.message,
                    }
                )
                continue
            for item in data.get("results") or []:
                row = dict(item)
                row["store"] = store_obj.get("name")
                row["collection"] = coll.get("name")
                merged.append(row)
            for flag in data.get("degraded") or []:
                degraded.add(str(flag))
        merged.sort(key=lambda row: float(row.get("score") or 0), reverse=True)
        note_hits = []
        if target == "all":
            q_note = int(k * 0.25) if k >= 4 else 0
            if q_note:
                try:
                    notes_data = client.request(
                        "GET",
                        "/notes/search",
                        query={
                            "q": query,
                            "k": q_note,
                            "mode": mode,
                            "debug": debug,
                            "include_superseded": include_superseded,
                            "status": status,
                            "expand_links": expand_links,
                        },
                        timeout=HTTP_SEARCH_TIMEOUT,
                    )
                    note_hits = list(notes_data.get("results") or [])[:q_note]
                    for flag in notes_data.get("degraded") or []:
                        degraded.add(str(flag))
                except ToolError as exc:
                    if exc.code != "no_match":
                        raise
            source_hits = merged[: max(1, k - len(note_hits))] if merged else []
            merged = []
            si = ni = 0
            while len(merged) < k and (si < len(source_hits) or ni < len(note_hits)):
                if si < len(source_hits):
                    merged.append(source_hits[si])
                    si += 1
                if ni < len(note_hits) and (si % 3 == 0 or si >= len(source_hits)):
                    merged.append(note_hits[ni])
                    ni += 1
                if si >= len(source_hits) and ni >= len(note_hits):
                    break
            merged = merged[:k]
        else:
            merged = merged[:k]
        if errors:
            degraded.add("partial_errors")
        if not merged:
            if errors and len(errors) == len(collections):
                # 全部 collection 都失败：如实报错，不能伪装成“无命中”
                raise ToolError(
                    errors[0]["code"],
                    "全部 %d 个 collection 检索失败：%s"
                    % (len(collections), errors[0]["message"]),
                    errors,
                )
            raise ToolError(
                "no_match",
                "在 %d 个 collection 中没有检索到与「%s」匹配的内容%s"
                % (
                    len(collections),
                    query,
                    ("（降级：%s）" % "、".join(sorted(degraded)))
                    if degraded
                    else "",
                ),
            )
        return {
            "query": query,
            "store": store_obj.get("name"),
            "all_collections": True,
            "degraded": sorted(degraded),
            "collection_errors": errors,
            "results": merged,
        }

    store_obj, coll = resolve_collection(
        client, args.get("store"), args.get("collection")
    )
    path = "/collections/%s/search" % urlparse.quote(
        str(coll.get("collection_id")), safe=""
    )
    data = client.request(
        "GET",
        path,
        query={
            "store": store_obj.get("store_id"),
            "q": query,
            "k": k,
            "mode": mode,
            "target": target,
            "line": line,
            "debug": debug,
        },
        timeout=HTTP_SEARCH_TIMEOUT,
    )
    results = data.get("results") or []
    degraded = data.get("degraded") or []
    if not results:
        detail = "、".join(str(x) for x in degraded) if degraded else "无命中"
        raise ToolError(
            "no_match",
            "没有检索到与「%s」匹配的内容（%s）；不要编造引用，可换关键词或先导入资料。"
            % (query, detail),
        )
    data.setdefault("store", store_obj.get("name"))
    data.setdefault("collection", coll.get("name"))
    return data


def _slice_by_page(text, page, pages):
    """按 〔p.N〕 标记切页；返回 (text, max_page) 或 (None, None)。"""
    marks = [
        (int(match.group(1)), match.start(), match.end())
        for match in _PAGE_MARKER_RE.finditer(text)
    ]
    if not marks:
        return None, None
    max_page = max(item[0] for item in marks)
    if page > max_page:
        raise ToolError(
            "not_found",
            "该文档只标注到第 %d 页，第 %d 页不存在" % (max_page, page),
        )
    # 页标可能因跨页扫描/文章跳页而不连续；请求页没有自己的页标时不能
    # 拿相邻页的正文冒充它（否则 citation 会指向不存在的页）。
    if page not in {number for number, _start, _end in marks}:
        return None, max_page
    start = 0
    for number, _, marker_end in marks:
        if number <= page:
            start = marker_end
        else:
            break
    limit = page + max(pages, 1) - 1
    end = len(text)
    for number, marker_start, _ in marks:
        if number > limit:
            end = marker_start
            break
    return text[start:end].strip(), max_page


def tool_kb_get(args, client):
    doc_id = _str_arg(args, "doc_id")
    slug = _str_arg(args, "slug")
    raw_chunk = args.get("chunk_id")
    if isinstance(raw_chunk, str) and raw_chunk.strip():
        chunk_id = raw_chunk.strip()
    else:
        chunk_id = _int_arg(args, "chunk_id", None, 1)
    page = _int_arg(args, "page", None, 1)
    pages = _int_arg(args, "pages", 1, 1, 50)
    max_chars = _int_arg(args, "max_chars", 6000, 1, 12000)
    if not doc_id and not slug and chunk_id is None:
        raise ToolError("bad_request", "需要 doc_id、slug 或 chunk_id 之一")

    if chunk_id is not None:
        chunk_path = "/chunks/%s" % urlparse.quote(str(chunk_id), safe="")
        try:
            data = client.request(
                "GET",
                chunk_path,
                query={
                    "store": args.get("store"),
                    "collection": args.get("collection"),
                },
                timeout=HTTP_SEARCH_TIMEOUT,
            )
        except ToolError as exc:
            if exc.code != "not_found" or args.get("store"):
                raise
            # chunk 可能在非默认 store：逐个 store/collection 兜底定位
            data = None
            for store_obj in list_stores(client):
                for coll in list_collections(
                    client, store_obj.get("store_id")
                ):
                    try:
                        data = client.request(
                            "GET",
                            chunk_path,
                            query={
                                "store": store_obj.get("store_id"),
                                "collection": coll.get("collection_id"),
                            },
                            timeout=HTTP_SEARCH_TIMEOUT,
                        )
                        break
                    except ToolError as inner:
                        if inner.code != "not_found":
                            raise
                if data is not None:
                    break
            if data is None:
                raise
        text = str(data.get("text") or data.get("body") or data.get("content") or "")
        truncated = bool(data.get("truncated"))
        if len(text) > max_chars:
            text = text[:max_chars]
            truncated = True
        data["text"] = text
        data["truncated"] = truncated
        data.setdefault("chunk_id", chunk_id)
        if not data.get("citation"):
            slug = data.get("slug")
            page = data.get("page")
            if slug and page:
                data["citation"] = "[[%s#p%d]]" % (slug, int(page))
            elif slug:
                data["citation"] = "[[%s]]" % slug
        return data

    location = None
    if not doc_id:
        try:
            store_obj, coll, doc = find_doc_by_slug(client, slug, args.get("store"))
            doc_id = doc.get("doc_id")
            location = (store_obj, coll, doc)
        except ToolError as exc:
            if exc.code != "not_found":
                raise
            note = client.request(
                "GET",
                "/notes/by-slug/%s" % urlparse.quote(str(slug), safe=""),
                timeout=HTTP_SEARCH_TIMEOUT,
            )
            text = str(note.get("body") or "")
            if len(text) > max_chars:
                text = text[:max_chars]
                note["truncated"] = True
            note["text"] = text
            note.setdefault("citation", "[[%s]]" % note.get("slug"))
            return note
    params = {}
    if location:
        params["store"] = location[0].get("store_id")
        params["collection"] = location[1].get("collection_id")
    else:
        # 显式指定 store/collection 时带上，避免只在默认 store 里找
        if args.get("store"):
            params["store"] = args.get("store")
        if args.get("collection"):
            params["collection"] = args.get("collection")
    if page is not None:
        params["page"] = page
        params["pages"] = pages
    params["max_chars"] = max_chars

    try:
        data = client.request(
            "GET",
            "/docs/%s" % urlparse.quote(str(doc_id), safe=""),
            query=params,
            timeout=HTTP_SEARCH_TIMEOUT,
        )
    except ToolError as exc:
        if exc.code != "not_found":
            raise
        try:
            note = client.request(
                "GET",
                "/notes/%s" % urlparse.quote(str(doc_id), safe=""),
                timeout=HTTP_SEARCH_TIMEOUT,
            )
            text = str(note.get("body") or "")
            if len(text) > max_chars:
                text = text[:max_chars]
                note["truncated"] = True
            note["text"] = text
            note.setdefault("citation", "[[%s]]" % note.get("slug"))
            return note
        except ToolError as note_exc:
            if note_exc.code != "not_found":
                raise
        if location:
            raise
        found = find_doc_location(client, doc_id)
        if not found:
            raise
        params["store"] = found[0].get("store_id")
        params["collection"] = found[1].get("collection_id")
        data = client.request(
            "GET",
            "/docs/%s" % urlparse.quote(str(doc_id), safe=""),
            query=params,
            timeout=HTTP_SEARCH_TIMEOUT,
        )
        location = found

    text = str(data.get("body") or data.get("text") or data.get("content") or "")
    truncated = bool(data.get("truncated"))
    page_found = None
    max_page = None
    if page is not None:
        available = data.get("page_available")
        if available is False:
            # daemon 明确说这一页不存在 / 无法定位；不要退回相邻页冒充。
            page_found = False
            text = ""
        else:
            sliced, max_page = _slice_by_page(text, page, pages)
            if sliced is not None:
                text = sliced
                page_found = True
            elif available is True:
                page_found = True
            else:
                page_found = False
    if len(text) > max_chars:
        text = text[:max_chars]
        truncated = True

    resolved_slug = data.get("slug") or (location[2].get("slug") if location else slug)
    data["text"] = text
    data["truncated"] = truncated
    if page is not None:
        data["page_requested"] = page
        data["pages_requested"] = pages
        data["page_found"] = page_found
    if not data.get("citation"):
        if page is not None and resolved_slug and page_found:
            end_page = page + pages - 1
            if max_page:
                end_page = min(end_page, max_page)
            if pages > 1 and max_page and end_page > page:
                data["citation"] = "[[%s#p%d-%d]]" % (resolved_slug, page, end_page)
            else:
                data["citation"] = "[[%s#p%d]]" % (resolved_slug, page)
        elif resolved_slug:
            # 没找到请求的页号时不要编造 page，只给到文档级引用
            data["citation"] = "[[%s]]" % resolved_slug
    if page is not None and page_found is False:
        # 页码不存在 / 无法定位：明确报错，不返回相邻页正文，也不生成
        # [[slug#pN]] 假引用。
        detail = {"page": page, "pages": pages, "page_found": False}
        if max_page:
            detail["max_page"] = max_page
        if data.get("available_pages"):
            detail["available_pages"] = data["available_pages"]
        raise ToolError(
            "page_not_found",
            "第 %d 页不存在或无法定位；没有生成页码引用。" % page,
            detail,
        )
    return data


def tool_kb_outline(args, client):
    store_obj, coll = resolve_collection(
        client, args.get("store"), args.get("collection")
    )
    doc_id = _str_arg(args, "doc_id")
    slug = _str_arg(args, "slug")
    if not doc_id and not slug:
        docs = list_docs(
            client, store_obj.get("store_id"), coll.get("collection_id")
        )
        return {
            "store": store_obj.get("name"),
            "collection": coll.get("name"),
            "docs": [
                {
                    "doc_id": doc.get("doc_id"),
                    "slug": doc.get("slug"),
                    "title": doc.get("title"),
                    "format": doc.get("format"),
                    "pages": doc.get("pages"),
                    "status": doc.get("status"),
                }
                for doc in docs
            ],
            "note": "传 doc_id 或 slug 可查看单本资料的标题-页码大纲",
        }
    if not doc_id:
        # slug 可能属于 store 内另一个 collection：以定位结果为准
        store_obj, coll, doc = find_doc_by_slug(
            client, slug, store_obj.get("store_id")
        )
        doc_id = doc.get("doc_id")
    data = client.request(
        "GET",
        "/collections/%s/outline" % urlparse.quote(
            str(coll.get("collection_id")), safe=""
        ),
        query={"store": store_obj.get("store_id"), "doc": doc_id or slug},
    )
    data.setdefault("store", store_obj.get("name"))
    data.setdefault("collection", coll.get("name"))
    return data


def tool_kb_note_list(args, client):
    note_type = _enum_arg(
        args, "type", ("concept", "session", "plan", "speculation", "answer")
    )
    tag = _str_arg(args, "tag")
    query = _str_arg(args, "query")
    status = _str_arg(args, "status")
    include_superseded = bool(args.get("include_superseded"))
    limit = _int_arg(args, "limit", 20, 1, 50)
    offset = _int_arg(args, "offset", 0, 0, 100000)
    data = client.request(
        "GET",
        "/notes",
        query={
            "type": note_type,
            "q": query,
            "tag": tag,
            "status": status,
            "include_superseded": 1 if include_superseded else None,
            "limit": limit,
            "offset": offset,
        },
    )
    notes = data.get("notes") or []
    total = int(data.get("total") or len(notes))
    return {
        "scope": "global",
        "notes": notes,
        "total": total,
        "limit": limit,
        "offset": offset,
    }


def tool_kb_note_sample(args, client):
    n = _int_arg(args, "n", 3, 1, 5)
    note_type = _enum_arg(
        args, "type", ("concept", "session", "plan", "speculation", "answer")
    )
    tag = _str_arg(args, "tag")
    before = _str_arg(args, "before")
    exclude_tags = set(_str_list_arg(args, "exclude_tags", default=None) or [])
    seed = _int_arg(args, "seed", None)
    data = client.request(
        "GET",
        "/notes",
        query={"type": note_type, "limit": 50},
    )
    candidates = []
    for note in data.get("notes") or []:
        tags = note.get("tags") or []
        if tag and tag not in tags:
            continue
        if exclude_tags & set(tags):
            continue
        if before:
            created = str(note.get("created_at") or "")
            if created[:10] > before[:10]:
                continue
        candidates.append(note)
    if not candidates:
        raise ToolError("no_match", "没有符合条件的旧笔记可供抽样")
    rng = random.Random(seed) if seed is not None else random.Random()
    picked = rng.sample(candidates, min(n, len(candidates)))
    samples = []
    total_chars = 0
    for note in picked:
        detail = get_note(client, note.get("note_id"))
        body = str(detail.get("body") or "")
        if len(body) > 4000:
            body = body[:4000]
        if total_chars + len(body) > 12000:
            body = body[: max(0, 12000 - total_chars)]
        total_chars += len(body)
        samples.append(
            {
                "note_id": detail.get("note_id") or note.get("note_id"),
                "slug": detail.get("slug") or note.get("slug"),
                "title": detail.get("title") or note.get("title"),
                "type": note.get("type"),
                "tags": note.get("tags") or [],
                "created_at": note.get("created_at"),
                "citation": "[[%s]]"
                % (
                    detail.get("slug")
                    or note.get("slug")
                    or detail.get("note_id")
                    or note.get("note_id")
                ),
                "body": body,
            }
        )
    return {
        "scope": "global",
        "notes": samples,
        "candidates": len(candidates),
        "seed": seed,
    }


def tool_kb_progress_list(args, client):
    store_obj, coll = resolve_collection(
        client, args.get("store"), args.get("collection")
    )
    status = _enum_arg(args, "status", ("active", "paused", "done"))
    lines = list_lines(
        client, store_obj.get("store_id"), coll.get("collection_id")
    )
    if status:
        lines = [line for line in lines if line.get("status") == status]
    return {
        "store": store_obj.get("name"),
        "collection": coll.get("name"),
        "lines": lines,
        "total": len(lines),
    }


def tool_kb_progress_get(args, client):
    store_obj, coll = resolve_collection(
        client, args.get("store"), args.get("collection")
    )
    line = _str_arg(args, "line", required=True)
    data = get_line(client, store_obj, coll, line)
    sessions = data.get("sessions") or []
    recent = []
    for item in sessions[-5:]:
        if isinstance(item, dict):
            recent.append(
                {
                    "date": item.get("date"),
                    "summary": item.get("summary"),
                    "note_id": item.get("note_id"),
                }
            )
        else:
            recent.append(item)
    data["recent_sessions"] = recent
    data.setdefault("store", store_obj.get("name"))
    data.setdefault("collection", coll.get("name"))
    return data


def tool_kb_stats(args, client):
    store_filter = _str_arg(args, "store")
    collection_filter = _str_arg(args, "collection")
    stores = list_stores(client)
    if store_filter:
        stores = [resolve_store(client, store_filter)]
    tree = []
    totals = {"stores": 0, "collections": 0, "docs": 0, "notes": 0, "lines": 0}
    stale = []
    for store_obj in stores:
        sid = store_obj.get("store_id")
        collections = []
        for coll in list_collections(client, sid):
            if collection_filter and not (
                str(coll.get("collection_id")) == collection_filter
                or coll.get("name") == collection_filter
            ):
                continue
            item = {
                "collection_id": coll.get("collection_id"),
                "name": coll.get("name"),
                "docs": coll.get("docs") or 0,
                "notes": coll.get("notes") or 0,
                "lines": coll.get("lines") or 0,
                "index_status": coll.get("index_status"),
                "last_indexed_at": coll.get("last_indexed_at"),
                "embedding": coll.get("embedding"),
            }
            for field in ("docs", "notes", "lines"):
                totals[field] += int(item[field] or 0)
            if item["index_status"] == "stale":
                stale.append(
                    {
                        "store": store_obj.get("name"),
                        "collection": coll.get("name"),
                    }
                )
            collections.append(item)
        totals["stores"] += 1
        tree.append(
            {
                "store_id": sid,
                "name": store_obj.get("name"),
                "path": store_obj.get("path"),
                "exists": store_obj.get("exists"),
                "is_default": bool(store_obj.get("is_default")),
                "collections": collections,
            }
        )
        totals["collections"] += len(collections)
    if collection_filter and not any(item["collections"] for item in tree):
        raise ToolError(
            "invalid_collection", "找不到 collection「%s」" % collection_filter
        )

    notes_index = {}
    try:
        notes_data = client.request("GET", "/notes", query={"limit": 1})
        notes_index = notes_data.get("index") or {}
        totals["notes"] = int(notes_index.get("notes") or 0)
    except ToolError:
        notes_index = {"index": "notes", "index_status": "missing"}

    health = {}
    try:
        health = client.request("GET", "/health")
    except ToolError:
        health = {}
    return {
        "stores": tree,
        "totals": totals,
        "notes_index": notes_index,
        "stale_collections": stale,
        "degraded": health.get("degraded") or [],
        "daemon": {
            "version": health.get("version"),
            "pid": health.get("pid"),
            "uptime_s": health.get("uptime_s"),
            "daemon_state": health.get("daemon_state"),
            "has_key": health.get("has_key"),
        },
    }


def tool_kb_note_create(args, client):
    title = _str_arg(args, "title", required=True, max_len=200)
    body = _str_arg(args, "body", required=True)
    _bytes_check(body, "body", 200 * 1024)
    note_type = _enum_arg(
        args,
        "type",
        ("concept", "session", "plan", "speculation", "answer"),
        "concept",
    )
    tags = _str_list_arg(args, "tags", default=None) or []
    sources = _sources(args)
    status = _str_arg(args, "status", max_len=24) or None
    # 幂等键：同一个 key 重复提交只会有一条笔记（httpd 侧按唯一索引去重）。
    dedupe_key = _str_arg(args, "dedupe_key", max_len=128)

    data = client.request(
        "POST",
        "/notes",
        body={
            "title": title,
            "body": body,
            "type": note_type,
            "tags": tags,
            "sources": sources,
            "status": status,
            "dedupe_key": dedupe_key,
        },
    )
    data.setdefault("scope", "global")
    data["sources"] = sources
    if data.get("slug"):
        data.setdefault("citation", "[[%s]]" % data["slug"])
    return data


def tool_kb_note_append(args, client):
    note_id = _str_arg(args, "note_id", required=True)
    body = _str_arg(args, "body", required=True)
    _bytes_check(body, "body", 100 * 1024)
    sources = _sources(args)
    note = get_note(client, note_id)
    old_body = str(note.get("body") or "")
    rev = note.get("rev")
    if rev is None:
        raise ToolError("internal", "daemon 未返回笔记 rev，无法安全追加")
    addition = "\n\n---\n\n## 追加 · %s\n\n%s%s" % (
        today_iso(),
        body,
        _sources_block(sources),
    )
    new_body = old_body + addition
    patch_body = {"body": new_body, "base_rev": rev}
    data = client.request(
        "PATCH",
        "/notes/%s" % urlparse.quote(str(note_id), safe=""),
        body=patch_body,
    )
    data.setdefault("note_id", note_id)
    data.setdefault("slug", note.get("slug"))
    data["appended_chars"] = len(body)
    return data


def tool_kb_note_patch(args, client):
    note_id = _str_arg(args, "note_id", required=True)
    note = get_note(client, note_id)
    rev = args.get("base_rev")
    if rev is None:
        rev = note.get("rev")
    if rev is None:
        raise ToolError("internal", "daemon 未返回笔记 rev，无法安全更新")
    body = {}
    if "body" in args and args.get("body") is not None:
        body["body"] = _str_arg(args, "body", required=True)
        _bytes_check(body["body"], "body", 200 * 1024)
    if "title" in args and args.get("title") is not None:
        body["title"] = _str_arg(args, "title", max_len=200)
    if "tags" in args and args.get("tags") is not None:
        body["tags"] = _str_list_arg(args, "tags", default=None) or []
    if "type" in args and args.get("type") is not None:
        body["type"] = _enum_arg(
            args,
            "type",
            ("concept", "session", "plan", "speculation", "answer"),
            "concept",
        )
    if "sources" in args and args.get("sources") is not None:
        body["sources"] = _sources(args)
    if "status" in args and args.get("status") is not None:
        body["status"] = _str_arg(args, "status", max_len=24)
    if not body:
        raise ToolError("bad_request", "没有可修改的字段")
    body["base_rev"] = rev
    data = client.request(
        "PATCH",
        "/notes/%s" % urlparse.quote(str(note_id), safe=""),
        body=body,
    )
    data.setdefault("note_id", note_id)
    data.setdefault("slug", note.get("slug"))
    return data


def tool_kb_note_delete(args, client):
    note_id = _str_arg(args, "note_id", required=True)
    note = get_note(client, note_id)
    body = {}
    if args.get("base_rev") is not None:
        body["base_rev"] = args.get("base_rev")
    data = client.request(
        "DELETE",
        "/notes/%s" % urlparse.quote(str(note_id), safe=""),
        body=body or None,
    )
    data.setdefault("note_id", note_id)
    data.setdefault("slug", note.get("slug"))
    data["deleted"] = True
    return data


def tool_kb_note_claims(args, client):
    query = {}
    for key in ("domain", "slot", "status", "q"):
        value = _str_arg(args, key, max_len=200)
        if value:
            query[key] = value
    if args.get("note_id"):
        query["note_id"] = _str_arg(args, "note_id", required=True)
    if args.get("limit") is not None:
        query["limit"] = int(args.get("limit"))
    data = client.request("GET", "/claims", query=query or None)
    data.setdefault("scope", "global")
    return data


def tool_kb_claim_contradictions(args, client):
    query = {}
    domain = _str_arg(args, "domain", max_len=100)
    if domain:
        query["domain"] = domain
    if args.get("limit") is not None:
        query["limit"] = int(args.get("limit"))
    data = client.request("GET", "/claims/contradictions", query=query or None)
    data.setdefault("scope", "global")
    return data


def tool_kb_capture(args, client):
    query = _str_arg(args, "query", required=True)
    answer = _str_arg(args, "answer", required=True)
    _bytes_check(answer, "answer", 100 * 1024)
    citations = _sources({"sources": args.get("citations")})
    tags = _str_list_arg(args, "tags", default=None) or []
    title = _str_arg(args, "title", max_len=200) or (
        query.strip().splitlines()[0][:80] if query.strip() else "问答记录"
    )
    body = "## 问题\n\n%s\n\n## 回答\n\n%s%s\n\n> 生成时间：%s；由知识管家记录" % (
        query.strip(),
        answer,
        _sources_block(citations),
        now_iso(),
    )
    _bytes_check(body, "body", 200 * 1024)
    data = client.request(
        "POST",
        "/notes",
        body={
            "title": title,
            "body": body,
            "type": "answer",
            "tags": tags,
        },
    )
    data.setdefault("scope", "global")
    data["citations"] = citations
    if data.get("slug"):
        data.setdefault("citation", "[[%s]]" % data["slug"])
    return data


def tool_kb_session_log(args, client):
    store_obj, coll = resolve_collection(
        client, args.get("store"), args.get("collection")
    )
    if not args.get("collection"):
        raise ToolError("bad_request", "缺少必填参数 collection")
    line_name = _str_arg(args, "line", required=True)
    summary = _str_arg(args, "summary", required=True, max_len=4000)
    next_actions = _str_list_arg(args, "next_actions", default=None) or []
    artifacts = _str_list_arg(args, "artifacts", default=None) or []
    date = _str_arg(args, "date") or today_iso()

    line_obj = get_line(client, store_obj, coll, line_name)
    line_id = line_obj.get("line_id") or line_name
    body_parts = [
        "## 会话摘要",
        "",
        summary,
        "",
        "## 日期",
        "",
        date,
    ]
    if next_actions:
        body_parts.extend(["", "## 下一步", ""])
        body_parts.extend("- %s" % item for item in next_actions)
    if artifacts:
        body_parts.extend(["", "## 产出", ""])
        body_parts.extend("- %s" % item for item in artifacts)
    body_parts.extend(["", "> 由知识管家记录会话"])
    body = "\n".join(body_parts)
    _bytes_check(body, "body", 200 * 1024)

    note = client.request(
        "POST",
        "/notes",
        body={
            "title": "学习会话 · %s · %s" % (date, summary[:40]),
            "body": body,
            "type": "session",
            "tags": ["session"],
        },
    )

    result = {
        "note_id": note.get("note_id"),
        "note_slug": note.get("slug"),
        "line_id": line_id,
        "date": date,
        "progress_updated": False,
    }
    session_entry = {
        "date": date,
        "summary": summary,
        "note_id": note.get("note_id"),
    }
    if artifacts:
        session_entry["artifacts"] = artifacts
    patch = {"sessions": [session_entry]}
    if next_actions:
        patch["next_actions"] = {"set": [{"action": item} for item in next_actions]}
    try:
        updated = client.request(
            "PATCH",
            "/lines/%s" % urlparse.quote(str(line_id), safe=""),
            body={
                "store": store_obj.get("store_id"),
                "collection": coll.get("collection_id"),
                "rev": line_obj.get("rev"),
                "patch": patch,
            },
        )
        result["progress_updated"] = True
        result["rev"] = updated.get("rev")
        result["line"] = updated
    except ToolError as exc:
        # 笔记已写入，不能因为进度冲突让调用方重试而写重；用 warning 暴露。
        result["warning"] = {
            "code": exc.code,
            "message": "会话笔记已创建，但学习线进度未更新：%s" % exc.message,
        }
    if note.get("slug"):
        result["citation"] = "[[%s]]" % note["slug"]
    return result


def _normalize_milestones(items):
    result = []
    for item in items or []:
        if isinstance(item, dict):
            result.append(item)
        elif isinstance(item, str):
            result.append({"title": item, "done": False})
    return result


def _patch_list(patch, field):
    value = patch.get(field)
    if not isinstance(value, list):
        raise ToolError(
            "bad_request",
            "patch.%s 必须是数组" % field,
            {"field": field, "type": type(value).__name__},
        )
    return value


def _patch_text(value, field, label, allow_empty=False):
    if not isinstance(value, str):
        raise ToolError("bad_request", "%s 必须是字符串" % label, {"field": field})
    value = value.strip()
    if not value and not allow_empty:
        raise ToolError("bad_request", "%s 不能为空" % label, {"field": field})
    return value


def _normalize_add_items(patch, field, key_field, allowed_fields):
    """校验 mastered_add/open_add；字符串元素规整成对象。"""
    items = _patch_list(patch, field)
    result = []
    for index, item in enumerate(items):
        label = "patch.%s[%d]" % (field, index)
        if isinstance(item, str):
            result.append({key_field: _patch_text(item, field, label)})
            continue
        if not isinstance(item, dict):
            raise ToolError(
                "bad_request",
                "%s 必须是对象或非空字符串" % label,
                {"field": field, "index": index, "type": type(item).__name__},
            )
        unknown = set(item) - set(allowed_fields)
        if unknown:
            raise ToolError(
                "bad_request",
                "%s 含未知字段：%s" % (label, "、".join(sorted(unknown))),
                {"field": field, "index": index, "unknown": sorted(unknown)},
            )
        clean = {}
        for key, value in item.items():
            if value is None:
                continue
            clean[key] = _patch_text(value, field, "%s.%s" % (label, key))
        if not clean.get(key_field) and not clean.get("note_id"):
            raise ToolError(
                "bad_request",
                "%s 必须包含 %s 或 note_id" % (label, key_field),
                {"field": field, "index": index},
            )
        result.append(clean)
    return result


def _normalize_remove_list(patch, field):
    items = _patch_list(patch, field)
    result = []
    for index, item in enumerate(items):
        label = "patch.%s[%d]" % (field, index)
        if not isinstance(item, str):
            raise ToolError(
                "bad_request",
                "%s 必须是非空字符串（按 topic/question/note_id 删除）" % label,
                {"field": field, "index": index, "type": type(item).__name__},
            )
        result.append(_patch_text(item, field, label))
    return result


def _normalize_next_actions(patch):
    """next_actions 仍是整体替换，但元素必须是 {action,due} 或字符串。"""
    items = _patch_list(patch, "next_actions")
    result = []
    for index, item in enumerate(items):
        label = "patch.next_actions[%d]" % index
        if isinstance(item, str):
            result.append({"action": _patch_text(item, "next_actions", label)})
            continue
        if not isinstance(item, dict):
            raise ToolError(
                "bad_request",
                "%s 必须是 {action,due} 对象或非空字符串" % label,
                {"field": "next_actions", "index": index},
            )
        unknown = set(item) - {"action", "due"}
        if unknown:
            raise ToolError(
                "bad_request",
                "%s 含未知字段：%s" % (label, "、".join(sorted(unknown))),
                {"field": "next_actions", "index": index, "unknown": sorted(unknown)},
            )
        clean = {
            "action": _patch_text(
                item.get("action"), "next_actions", "%s.action" % label
            )
        }
        if item.get("due") is not None:
            clean["due"] = _patch_text(
                item.get("due"), "next_actions", "%s.due" % label
            )
        result.append(clean)
    return result


def _normalize_review_queue(patch):
    items = _patch_list(patch, "review_queue")
    result = []
    for index, item in enumerate(items):
        label = "patch.review_queue[%d]" % index
        if not isinstance(item, dict):
            raise ToolError(
                "bad_request",
                "%s 必须是对象" % label,
                {"field": "review_queue", "index": index},
            )
        unknown = set(item) - {"topic", "due", "source"}
        if unknown:
            raise ToolError(
                "bad_request",
                "%s 含未知字段：%s" % (label, "、".join(sorted(unknown))),
                {"field": "review_queue", "index": index, "unknown": sorted(unknown)},
            )
        clean = {}
        for key, value in item.items():
            if value is not None:
                clean[key] = _patch_text(
                    value, "review_queue", "%s.%s" % (label, key)
                )
        if not clean.get("topic") and not clean.get("source"):
            raise ToolError(
                "bad_request",
                "%s 必须包含 topic 或 source" % label,
                {"field": "review_queue", "index": index},
            )
        result.append(clean)
    return result


def _normalize_milestone_items(patch):
    items = _patch_list(patch, "milestones")
    result = []
    for index, item in enumerate(items):
        label = "patch.milestones[%d]" % index
        if isinstance(item, str):
            result.append(
                {"title": _patch_text(item, "milestones", label), "done": False}
            )
            continue
        if not isinstance(item, dict):
            raise ToolError(
                "bad_request",
                "%s 必须是 {title,done} 对象或非空字符串" % label,
                {"field": "milestones", "index": index},
            )
        unknown = set(item) - {"title", "done"}
        if unknown:
            raise ToolError(
                "bad_request",
                "%s 含未知字段：%s" % (label, "、".join(sorted(unknown))),
                {"field": "milestones", "index": index, "unknown": sorted(unknown)},
            )
        title = _patch_text(item.get("title"), "milestones", "%s.title" % label)
        done = item.get("done", False)
        if not isinstance(done, bool):
            raise ToolError(
                "bad_request",
                "%s.done 必须是布尔值" % label,
                {"field": "milestones", "index": index},
            )
        result.append({"title": title, "done": done})
    return result


def _normalize_current(patch):
    value = patch.get("current")
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ToolError("bad_request", "patch.current 必须是对象或 null", {"field": "current"})
    allowed = {"doc_id", "slug", "page", "heading"}
    unknown = set(value) - allowed
    if unknown:
        raise ToolError(
            "bad_request",
            "patch.current 含未知字段：%s" % "、".join(sorted(unknown)),
            {"field": "current", "unknown": sorted(unknown)},
        )
    clean = {}
    for key, raw in value.items():
        if raw is None:
            continue
        if key == "page":
            if isinstance(raw, bool) or not isinstance(raw, int) or raw < 1:
                raise ToolError(
                    "bad_request",
                    "patch.current.page 必须是 ≥1 的整数",
                    {"field": "current", "key": "page"},
                )
            clean["page"] = raw
            continue
        clean[key] = _patch_text(raw, "current", "patch.current.%s" % key)
    return clean


def _item_identity(item, key_field):
    """同一 topic/question 的对象与旧字符串都映射到同一个键。"""
    if isinstance(item, dict):
        for key in (key_field, "note_id"):
            value = item.get(key)
            if value not in (None, ""):
                return "%s=%s" % (key, str(value).strip())
        return None
    if isinstance(item, str):
        value = item.strip()
        return "%s=%s" % (key_field, value) if value else None
    return None


def _dedupe_items(items, key_field):
    seen = set()
    result = []
    for item in items or []:
        key = _item_identity(item, key_field)
        if key is not None and key in seen:
            continue
        if key is not None:
            seen.add(key)
        result.append(item)
    return result


def _merge_add_items(current, additions, key_field):
    """按 topic/question（或 note_id）合并；重复 add 只更新字段，不新增。"""
    merged = _dedupe_items(current, key_field)
    index = {}
    for pos, item in enumerate(merged):
        key = _item_identity(item, key_field)
        if key is not None:
            index[key] = pos
    for item in additions:
        key = _item_identity(item, key_field)
        if key is not None and key in index:
            pos = index[key]
            existing = merged[pos]
            if isinstance(existing, dict):
                updated = dict(existing)
                for field, value in item.items():
                    if value not in (None, ""):
                        updated[field] = value
                merged[pos] = updated
            else:
                merged[pos] = item
            continue
        merged.append(item)
        if key is not None:
            index[key] = len(merged) - 1
    return merged


def _remove_items(current, tokens, fields):
    token_set = {str(token).strip() for token in tokens or []}
    kept = []
    for item in current or []:
        if isinstance(item, dict):
            values = {
                str(item.get(field)).strip()
                for field in fields
                if item.get(field) not in (None, "")
            }
        elif isinstance(item, str):
            values = {item.strip()}
        else:
            values = {str(item)}
        if values & token_set:
            continue
        kept.append(item)
    return kept


def tool_kb_progress_update(args, client):
    store_obj, coll = resolve_collection(
        client, args.get("store"), args.get("collection")
    )
    if not args.get("collection"):
        raise ToolError("bad_request", "缺少必填参数 collection")
    line_name = _str_arg(args, "line", required=True)
    rev = _int_arg(args, "rev", None, 0)
    if rev is None:
        raise ToolError("bad_request", "缺少必填参数 rev（整数）")
    patch = args.get("patch")
    if not isinstance(patch, dict) or not patch:
        raise ToolError("bad_request", "patch 必须是非空对象")
    allowed_patch_keys = {
        "status",
        "goal",
        "current",
        "mastered_add",
        "mastered_remove",
        "open_add",
        "open_remove",
        "next_actions",
        "review_queue",
        "milestones",
    }
    unknown_keys = set(patch) - allowed_patch_keys
    if unknown_keys:
        raise ToolError(
            "bad_request",
            "patch 含未知字段：%s" % "、".join(sorted(unknown_keys)),
        )
    # 先完成全部校验与规整，脏数据不会走到 PATCH（也就不会落盘）
    normalized = {}
    if "status" in patch:
        if patch.get("status") not in ("active", "paused", "done"):
            raise ToolError("bad_request", "patch.status 只能是 active/paused/done")
        normalized["status"] = patch["status"]
    if "goal" in patch:
        if patch.get("goal") is None:
            normalized["goal"] = None
        else:
            normalized["goal"] = _patch_text(
                patch.get("goal"), "goal", "patch.goal", allow_empty=True
            )
    if "current" in patch:
        normalized["current"] = _normalize_current(patch)

    mastered_add = (
        _normalize_add_items(
            patch, "mastered_add", "topic", ("topic", "note_id", "date")
        )
        if "mastered_add" in patch
        else None
    )
    mastered_remove = (
        _normalize_remove_list(patch, "mastered_remove")
        if "mastered_remove" in patch
        else None
    )
    open_add = (
        _normalize_add_items(
            patch, "open_add", "question", ("question", "note_id", "since")
        )
        if "open_add" in patch
        else None
    )
    open_remove = (
        _normalize_remove_list(patch, "open_remove")
        if "open_remove" in patch
        else None
    )
    next_actions = (
        _normalize_next_actions(patch) if "next_actions" in patch else None
    )
    review_queue = (
        _normalize_review_queue(patch) if "review_queue" in patch else None
    )
    milestones = (
        _normalize_milestone_items(patch) if "milestones" in patch else None
    )

    line_obj = get_line(client, store_obj, coll, line_name)
    line_id = line_obj.get("line_id") or line_name

    out = dict(normalized)
    if next_actions is not None:
        out["next_actions"] = {"set": next_actions}
    if review_queue is not None:
        out["review_queue"] = review_queue
    if milestones is not None:
        out["milestones"] = milestones
    if mastered_add is not None or mastered_remove is not None:
        current = list(line_obj.get("mastered") or [])
        if mastered_remove is not None:
            current = _remove_items(current, mastered_remove, ("topic", "note_id"))
        if mastered_add is not None:
            current = _merge_add_items(current, mastered_add, "topic")
        out["mastered"] = {"set": current}
    if open_add is not None or open_remove is not None:
        current = list(line_obj.get("open_questions") or [])
        if open_remove is not None:
            current = _remove_items(current, open_remove, ("question", "note_id"))
        if open_add is not None:
            current = _merge_add_items(current, open_add, "question")
        out["open_questions"] = {"set": current}
    if not out:
        raise ToolError("bad_request", "patch 中没有可识别的字段")

    data = client.request(
        "PATCH",
        "/lines/%s" % urlparse.quote(str(line_id), safe=""),
        body={
            "store": store_obj.get("store_id"),
            "collection": coll.get("collection_id"),
            "rev": rev,
            "patch": out,
        },
    )
    data.setdefault("line_id", line_id)
    data.setdefault("store", store_obj.get("name"))
    data.setdefault("collection", coll.get("name"))
    return data


def tool_kb_line_create(args, client):
    store_obj, coll = resolve_collection(
        client, args.get("store"), args.get("collection")
    )
    if not args.get("collection"):
        raise ToolError("bad_request", "缺少必填参数 collection")
    title = _str_arg(args, "title", required=True, max_len=200)
    line_id = _str_arg(args, "line_id")
    goal = _str_arg(args, "goal")
    current = args.get("current")
    if current is not None and not isinstance(current, dict):
        raise ToolError("bad_request", "current 必须是对象")
    milestones = _normalize_milestones(
        _str_list_arg(args, "milestones", default=None) or []
    )
    create_body = {
        "store": store_obj.get("store_id"),
        "title": title,
        "goal": goal,
        "status": "active",
    }
    if line_id:
        # 自定义 line_id 是 MCP 参数；daemon 若支持会原样采用，否则回退到自动 id
        create_body["line_id"] = line_id
    data = client.request(
        "POST",
        "/collections/%s/lines" % urlparse.quote(
            str(coll.get("collection_id")), safe=""
        ),
        body=create_body,
    )
    new_line_id = data.get("line_id") or line_id
    rev = data.get("rev")
    if (current is not None or milestones) and new_line_id and rev is not None:
        patch = {}
        if current is not None:
            patch["current"] = current
        if milestones:
            patch["milestones"] = milestones
        try:
            updated = client.request(
                "PATCH",
                "/lines/%s" % urlparse.quote(str(new_line_id), safe=""),
                body={
                    "store": store_obj.get("store_id"),
                    "collection": coll.get("collection_id"),
                    "rev": rev,
                    "patch": patch,
                },
            )
            data["rev"] = updated.get("rev", rev)
            data["line"] = updated
        except ToolError as exc:
            # 学习线已创建，不能因补写 current/milestones 失败让调用方重试建重
            data["warning"] = {
                "code": exc.code,
                "message": "学习线已创建，但 current/milestones 未写入：%s"
                % exc.message,
            }
    data.setdefault("line_id", new_line_id)
    if line_id and new_line_id != line_id:
        data.setdefault("requested_line_id", line_id)
    data["title"] = title
    data.setdefault("store", store_obj.get("name"))
    data.setdefault("collection", coll.get("name"))
    return data


def _batch_url(batch_id, suffix=""):
    base = "/ocr/batches/%s" % urlparse.quote(str(batch_id), safe="")
    return base + suffix


def _pages_arg(args):
    value = args.get("pages")
    if value in (None, ""):
        return []
    if isinstance(value, str):
        parts = value.split(",")
    elif isinstance(value, list):
        parts = value
    else:
        raise ToolError("bad_request", "pages 必须是数组或逗号分隔的页码")
    pages = []
    for part in parts:
        try:
            pages.append(int(str(part).strip()))
        except (TypeError, ValueError):
            raise ToolError("bad_request", "pages 只能包含整数页码")
    return [p for p in pages if p >= 1]


def tool_kb_ocr_batch_info(args, client):
    batch_id = _str_arg(args, "batch_id", required=True)
    data = client.request("GET", _batch_url(batch_id))
    data.setdefault("batch_id", batch_id)
    return data


def tool_kb_ocr_sample(args, client):
    batch_id = _str_arg(args, "batch_id", required=True)
    doc_id = _str_arg(args, "doc_id", required=True)
    pages = _pages_arg(args)
    query = ""
    if pages:
        query = "?pages=" + urlparse.quote(",".join(str(p) for p in pages))
    data = client.request("GET", _batch_url(
        batch_id, "/books/%s/sample%s" % (
            urlparse.quote(str(doc_id), safe=""), query)))
    data.setdefault("batch_id", batch_id)
    # 页图是绝对路径；提示 agent 用 read 工具看图
    data["note"] = "image 字段是绝对路径；用 read_image 工具看图（read 可能把 PNG 当二进制）"
    return data


def tool_kb_ocr_stage1_done(args, client):
    batch_id = _str_arg(args, "batch_id", required=True)
    body = {}
    timeout_s = args.get("test_timeout_s")
    if timeout_s is not None:
        body["test_timeout_s"] = _int_arg(args, "test_timeout_s", minimum=60, maximum=3600)
    data = client.request("POST", _batch_url(batch_id, "/stage1/done"), body=body)
    data.setdefault("batch_id", batch_id)
    return data


def tool_kb_ocr_review(args, client):
    batch_id = _str_arg(args, "batch_id", required=True)
    doc_id = _str_arg(args, "doc_id", required=True)
    offset = _int_arg(args, "offset", minimum=0) or 0
    limit = _int_arg(args, "limit", minimum=1) or 60000
    suffix = "/books/%s/review?offset=%d&limit=%d" % (
        urlparse.quote(str(doc_id), safe=""), offset, limit)
    data = client.request("GET", _batch_url(batch_id, suffix))
    data.setdefault("batch_id", batch_id)
    data["hint"] = ("md 只是当前窗口；用 offset/limit 继续读，或直接 read md_path。"
                    "先看 verify，再决定 fix/park。")
    return data


def tool_kb_ocr_page(args, client):
    batch_id = _str_arg(args, "batch_id", required=True)
    doc_id = _str_arg(args, "doc_id", required=True)
    page = _int_arg(args, "page", minimum=1)
    pdf_page = _int_arg(args, "pdf_page", minimum=1)
    if pdf_page is not None:
        suffix = "/books/%s/pages/pdf/%d" % (
            urlparse.quote(str(doc_id), safe=""), pdf_page)
    elif page is not None:
        suffix = "/books/%s/pages/%d" % (
            urlparse.quote(str(doc_id), safe=""), page)
    else:
        raise ToolError("bad_request", "page 与 pdf_page 至少给一个")
    data = client.request("GET", _batch_url(batch_id, suffix))
    data["note"] = "image 字段是绝对路径；用 read_image 工具看图（read 可能把 PNG 当二进制）"
    return data


def tool_kb_ocr_fix(args, client):
    batch_id = _str_arg(args, "batch_id", required=True)
    doc_id = _str_arg(args, "doc_id", required=True)
    fixes = args.get("fixes")
    if not isinstance(fixes, list) or not fixes:
        raise ToolError("bad_request", "fixes 必须是非空数组")
    data = client.request("POST", _batch_url(
        batch_id, "/books/%s/fix" % urlparse.quote(str(doc_id), safe="")),
        body={"fixes": fixes})
    return data


def tool_kb_ocr_reassemble(args, client):
    batch_id = _str_arg(args, "batch_id", required=True)
    doc_id = _str_arg(args, "doc_id", required=True)
    return client.request("POST", _batch_url(
        batch_id, "/books/%s/reassemble" % urlparse.quote(str(doc_id), safe="")))


def tool_kb_ocr_archive(args, client):
    batch_id = _str_arg(args, "batch_id", required=True)
    doc_id = _str_arg(args, "doc_id", required=True)
    return client.request("POST", _batch_url(
        batch_id, "/books/%s/archive" % urlparse.quote(str(doc_id), safe="")),
        body={})


def tool_kb_ocr_verify(args, client):
    batch_id = _str_arg(args, "batch_id", required=True)
    doc_id = _str_arg(args, "doc_id", required=True)
    return client.request("GET", _batch_url(
        batch_id, "/books/%s/verify" % urlparse.quote(str(doc_id), safe="")))


def tool_kb_ocr_park(args, client):
    batch_id = _str_arg(args, "batch_id", required=True)
    doc_id = _str_arg(args, "doc_id", required=True)
    reason = _str_arg(args, "reason")
    return client.request("POST", _batch_url(
        batch_id, "/books/%s/park" % urlparse.quote(str(doc_id), safe="")),
        body={"reason": reason or ""})


def tool_kb_ocr_release(args, client):
    batch_id = _str_arg(args, "batch_id", required=True)
    doc_id = _str_arg(args, "doc_id", required=True)
    reason = _str_arg(args, "reason", required=True)
    waived = args.get("waived") or []
    if not isinstance(waived, list):
        raise ToolError("bad_request", "waived 必须是 finding id 数组")
    return client.request("POST", _batch_url(
        batch_id, "/books/%s/release" % urlparse.quote(str(doc_id), safe="")),
        body={"reason": reason, "waived": waived,
              "by": _str_arg(args, "by") or "local",
              "override": bool(args.get("override")),
              "acknowledge": _str_arg(args, "acknowledge") or ""})


def tool_kb_ocr_reopen(args, client):
    batch_id = _str_arg(args, "batch_id", required=True)
    return client.request("POST", _batch_url(batch_id, "/stage2/reopen"))


def tool_kb_ocr_annotate(args, client):
    batch_id = _str_arg(args, "batch_id", required=True)
    doc_id = _str_arg(args, "doc_id", required=True)
    annotations = args.get("annotations")
    if not isinstance(annotations, list) or not annotations:
        raise ToolError("bad_request", "annotations 必须是非空数组")
    return client.request("POST", _batch_url(
        batch_id, "/books/%s/annotations" % urlparse.quote(str(doc_id), safe="")),
        body={"annotations": annotations})


def tool_kb_ocr_page_map(args, client):
    batch_id = _str_arg(args, "batch_id", required=True)
    doc_id = _str_arg(args, "doc_id", required=True)
    numbering = _str_arg(args, "numbering") or "synthetic"
    if numbering not in ("auto", "folio", "synthetic"):
        raise ToolError("bad_request", "numbering 只能是 auto / folio / synthetic")
    return client.request("POST", _batch_url(
        batch_id, "/books/%s/page-map" % urlparse.quote(str(doc_id), safe="")),
        body={"numbering": numbering})


def tool_kb_ocr_duplicates(args, client):
    batch_id = _str_arg(args, "batch_id", required=True)
    doc_id = _str_arg(args, "doc_id", required=True)
    pairs = args.get("pairs")
    if not isinstance(pairs, list) or not pairs:
        raise ToolError("bad_request", "pairs 必须是非空数组")
    decision = _str_arg(args, "decision") or "not_duplicate"
    if decision not in ("not_duplicate", "keep_both"):
        raise ToolError("bad_request", "decision 只能是 not_duplicate / keep_both")
    return client.request("POST", _batch_url(
        batch_id, "/books/%s/duplicates" % urlparse.quote(str(doc_id), safe="")),
        body={"pairs": pairs, "decision": decision,
              "reason": _str_arg(args, "reason") or "",
              "by": _str_arg(args, "by") or "local"})


def tool_kb_ocr_aux_audit(args, client):
    store = _str_arg(args, "store")
    collection = _str_arg(args, "collection")
    query = {}
    if store:
        query["store"] = store
    if collection:
        query["collection"] = collection
    return client.request("GET", "/ocr/aux-audit" + (
        ("?" + urlparse.urlencode(query)) if query else ""))


def tool_kb_ocr_aux_cleanup(args, client):
    return client.request("POST", "/ocr/aux-cleanup",
                          body={"store": _str_arg(args, "store"),
                                "collection": _str_arg(args, "collection")})


TOOL_HANDLERS = {
    "kb_list": tool_kb_list,
    "kb_search": tool_kb_search,
    "kb_get": tool_kb_get,
    "kb_outline": tool_kb_outline,
    "kb_note_list": tool_kb_note_list,
    "kb_note_sample": tool_kb_note_sample,
    "kb_progress_list": tool_kb_progress_list,
    "kb_progress_get": tool_kb_progress_get,
    "kb_stats": tool_kb_stats,
    "kb_note_create": tool_kb_note_create,
    "kb_note_append": tool_kb_note_append,
    "kb_note_patch": tool_kb_note_patch,
    "kb_note_delete": tool_kb_note_delete,
    "kb_note_claims": tool_kb_note_claims,
    "kb_claim_contradictions": tool_kb_claim_contradictions,
    "kb_capture": tool_kb_capture,
    "kb_session_log": tool_kb_session_log,
    "kb_progress_update": tool_kb_progress_update,
    "kb_line_create": tool_kb_line_create,
    "kb_ocr_batch_info": tool_kb_ocr_batch_info,
    "kb_ocr_sample": tool_kb_ocr_sample,
    "kb_ocr_stage1_done": tool_kb_ocr_stage1_done,
    "kb_ocr_review": tool_kb_ocr_review,
    "kb_ocr_page": tool_kb_ocr_page,
    "kb_ocr_fix": tool_kb_ocr_fix,
    "kb_ocr_reassemble": tool_kb_ocr_reassemble,
    "kb_ocr_verify": tool_kb_ocr_verify,
    "kb_ocr_archive": tool_kb_ocr_archive,
    "kb_ocr_park": tool_kb_ocr_park,
    "kb_ocr_release": tool_kb_ocr_release,
    "kb_ocr_reopen": tool_kb_ocr_reopen,
    "kb_ocr_annotate": tool_kb_ocr_annotate,
    "kb_ocr_page_map": tool_kb_ocr_page_map,
    "kb_ocr_duplicates": tool_kb_ocr_duplicates,
    "kb_ocr_aux_audit": tool_kb_ocr_aux_audit,
    "kb_ocr_aux_cleanup": tool_kb_ocr_aux_cleanup,
}


# ---------------------------------------------------------------------------
# 工具定义（名字/参数按 plan §7.2、§7.3）
# ---------------------------------------------------------------------------

STORE_PROP = {
    "type": "string",
    "description": "store 名称或 id；省略时使用 registry 的默认 store",
}
COLLECTION_PROP = {
    "type": "string",
    "description": "collection 名称或 id；省略时使用该 store 的第一个 collection",
}
LINE_PROP = {
    "type": "string",
    "description": "学习线 line_id 或标题",
}
NOTE_TYPE_ENUM = ["concept", "session", "plan", "speculation", "answer"]
TAGS_PROP = {
    "type": "array",
    "items": {"type": "string"},
    "description": "标签列表，例如 [\"partimento\", \"cadence\"]",
}
SOURCES_PROP = {
    "type": "array",
    "items": {"type": "string"},
    "description": "引用列表，格式如 \"C011#p49\"；引用必须可复核，不得编造",
}


def _schema(properties, required=None):
    return {
        "type": "object",
        "properties": properties,
        "required": required or [],
    }


TOOLS = [
    {
        "name": "kb_list",
        "description": "列出已注册的 store / collection / 学习线树；只读，不返回任何密钥。",
        "inputSchema": _schema({}),
    },
    {
        "name": "kb_search",
        "description": (
            "混合检索资料与笔记，返回带 [[slug#pN]] 的可复核引用；"
            "无命中返回 no_match，禁止编造引用。"
        ),
        "inputSchema": _schema(
            {
                "query": {"type": "string", "description": "检索词", "minLength": 1},
                "store": STORE_PROP,
                "collection": COLLECTION_PROP,
                "all_collections": {
                    "type": "boolean",
                    "default": False,
                    "description": "为 true 时在该 store 的全部 collection 中检索并合并结果（k 为总数）",
                },
                "target": {
                    "type": "string",
                    "enum": ["all", "sources", "notes"],
                    "default": "all",
                    "description": "检索目标：资料/笔记/全部",
                },
                "k": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 12,
                    "default": 6,
                    "description": "返回条数 1..12",
                },
                "mode": {
                    "type": "string",
                    "enum": ["hybrid", "keyword", "vector"],
                    "default": "hybrid",
                    "description": "检索模式；无 key 时服务端会降级并返回 degraded",
                },
                "debug": {
                    "type": "boolean",
                    "default": False,
                    "description": "为 true 时附带 fts/vector/rerank 排序细节",
                },
                "include_superseded": {
                    "type": "boolean",
                    "default": False,
                    "description": "笔记是否带出 superseded/archived/refuted",
                },
                "status": {
                    "type": "string",
                    "description": "只取某个笔记生命周期状态",
                },
                "expand_links": {
                    "type": "boolean",
                    "default": False,
                    "description": "按 [[slug]] 一跳扩展笔记结果",
                },
            },
            ["query"],
        ),
    },
    {
        "name": "kb_get",
        "description": (
            "按 doc_id / slug / chunk_id（或 ck_ 稳定 uid）取回原文片段（可按页），返回 text 与 citation；"
            "引用必须可复核，不得编造页码。"
        ),
        "inputSchema": _schema(
            {
                "doc_id": {"type": "string", "description": "资料 id；与 slug 二选一"},
                "slug": {
                    "type": "string",
                    "description": "资料 slug；与 doc_id 二选一（可全库解析）",
                },
                "page": {
                    "type": "integer",
                    "minimum": 1,
                    "description": "书内页码（1-based）；不传则返回整段，不猜页号",
                },
                "pages": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 50,
                    "default": 1,
                    "description": "从 page 起连续取几页，默认 1",
                },
                "chunk_id": {
                    "anyOf": [{"type": "integer", "minimum": 1}, {"type": "string"}],
                    "description": "分块 id（新格式为 ck_ 稳定 uid；兼容旧整数）；传了则忽略 doc_id/slug",
                },
                "max_chars": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 12000,
                    "default": 6000,
                    "description": "返回正文最大字符数，默认 6000，上限 12000",
                },
            },
            [],
        ),
    },
    {
        "name": "kb_outline",
        "description": "取一本书或 collection 的标题-页码大纲；不传文档时列出该 collection 的资料清单。",
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "collection": COLLECTION_PROP,
                "doc_id": {"type": "string", "description": "资料 id"},
                "slug": {"type": "string", "description": "资料 slug"},
            }
        ),
    },
    {
        "name": "kb_note_list",
        "description": "按类型 / 标签 / 关键词过滤全局笔记列表（跨所有 store）；只读。",
        "inputSchema": _schema(
            {
                "type": {
                    "type": "string",
                    "enum": NOTE_TYPE_ENUM,
                    "description": "笔记类型",
                },
                "tag": {"type": "string", "description": "按单个标签过滤"},
                "query": {"type": "string", "description": "按标题/正文关键词过滤"},
                "status": {
                    "type": "string",
                    "enum": [
                        "active",
                        "open",
                        "conjecture",
                        "refuted",
                        "superseded",
                        "archived",
                    ],
                    "description": "只列某一生命周期状态；默认不含 refuted/superseded/archived",
                },
                "include_superseded": {
                    "type": "boolean",
                    "description": "为真时连 refuted/superseded/archived 一起列出",
                },
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 50,
                    "default": 20,
                    "description": "返回条数 1..50",
                },
                "offset": {
                    "type": "integer",
                    "minimum": 0,
                    "default": 0,
                    "description": "跳过条数，用于分页",
                },
            }
        ),
    },
    {
        "name": "kb_note_sample",
        "description": "从全局笔记随机抽取 n 份旧笔记（可复现 seed），用于风格与结构参考；每条正文不超过 4000 字。",
        "inputSchema": _schema(
            {
                "n": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 5,
                    "default": 3,
                    "description": "抽样条数 1..5",
                },
                "type": {
                    "type": "string",
                    "enum": NOTE_TYPE_ENUM,
                    "description": "只抽某类笔记",
                },
                "tag": {"type": "string", "description": "只抽含该标签的笔记"},
                "before": {
                    "type": "string",
                    "description": "ISO 日期（如 2026-01-01），只抽该日期之前创建的笔记",
                },
                "exclude_tags": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "排除含这些标签的笔记",
                },
                "seed": {
                    "type": "integer",
                    "description": "随机种子；传入可复现抽样结果",
                },
            }
        ),
    },
    {
        "name": "kb_progress_list",
        "description": "列出各学习线摘要（当前、已掌握数、待解决数、下一步）；只读。",
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "collection": COLLECTION_PROP,
                "status": {
                    "type": "string",
                    "enum": ["active", "paused", "done"],
                    "description": "按状态过滤",
                },
            }
        ),
    },
    {
        "name": "kb_progress_get",
        "description": "读取单条学习线完整进度，并附带最近 5 次会话摘要；只读。",
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "collection": COLLECTION_PROP,
                "line": dict(LINE_PROP, description="学习线 line_id 或标题（必填）"),
            },
            ["line"],
        ),
    },
    {
        "name": "kb_stats",
        "description": "查看索引 / 模型 / 健康状态与数量统计；不返回 key。",
        "inputSchema": _schema(
            {"store": STORE_PROP, "collection": COLLECTION_PROP}
        ),
    },
    {
        "name": "kb_note_create",
        "description": (
            "新建全局笔记（concept/session/plan/speculation/answer）；笔记不属于任何资料库；"
            "sources 引用写入正文且必须可复核。"
        ),
        "inputSchema": _schema(
            {
                "title": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200,
                    "description": "标题，≤200 字",
                },
                "body": {
                    "type": "string",
                    "minLength": 1,
                    "description": "正文 Markdown，≤200KB",
                },
                "type": {
                    "type": "string",
                    "enum": NOTE_TYPE_ENUM,
                    "default": "concept",
                    "description": "笔记类型，默认 concept",
                },
                "tags": TAGS_PROP,
                "sources": SOURCES_PROP,
                "status": {
                    "type": "string",
                    "enum": [
                        "active",
                        "open",
                        "conjecture",
                        "refuted",
                        "superseded",
                        "archived",
                    ],
                    "description": "生命周期状态，默认 active",
                },
                "dedupe_key": {
                    "type": "string",
                    "maxLength": 128,
                    "description": "幂等键（可选）：同一个 key 重复提交只保留一条笔记",
                },
            },
            ["title", "body"],
        ),
    },
    {
        "name": "kb_note_append",
        "description": (
            "向已有笔记末尾追加内容，不覆盖原文；服务端用 base_rev 保护并发写入。"
        ),
        "inputSchema": _schema(
            {
                "note_id": {"type": "string", "description": "目标笔记 id"},
                "body": {
                    "type": "string",
                    "minLength": 1,
                    "description": "追加的 Markdown，≤100KB",
                },
                "sources": SOURCES_PROP,
            },
            ["note_id", "body"],
        ),
    },
    {
        "name": "kb_note_patch",
        "description": (
            "局部更新全局笔记（正文/标题/tags/type/sources/status 至少一项），"
            "用 base_rev 保护并发写入。"
        ),
        "inputSchema": _schema(
            {
                "note_id": {"type": "string", "description": "目标笔记 id"},
                "body": {"type": "string", "description": "完整新正文，≤200KB"},
                "title": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200,
                    "description": "新标题",
                },
                "tags": TAGS_PROP,
                "type": {
                    "type": "string",
                    "enum": NOTE_TYPE_ENUM,
                    "description": "新类型",
                },
                "sources": SOURCES_PROP,
                "status": {
                    "type": "string",
                    "enum": [
                        "active",
                        "open",
                        "conjecture",
                        "refuted",
                        "superseded",
                        "archived",
                    ],
                    "description": "新生命周期状态",
                },
                "base_rev": {
                    "type": "integer",
                    "description": "并发保护；省略时读取当前 rev",
                },
            },
            ["note_id"],
        ),
    },
    {
        "name": "kb_note_delete",
        "description": "删除全局笔记（md 移入回收站，可 restore）。",
        "inputSchema": _schema(
            {
                "note_id": {"type": "string", "description": "目标笔记 id"},
                "base_rev": {
                    "type": "integer",
                    "description": "并发保护；省略时不校验 rev",
                },
            },
            ["note_id"],
        ),
    },
    {
        "name": "kb_note_claims",
        "description": "列出笔记中的 claim（可按 domain/slot/status/note_id 过滤）。",
        "inputSchema": _schema(
            {
                "domain": {"type": "string", "description": "知识域，如 partimento"},
                "slot": {"type": "string", "description": "domain.subject.predicate"},
                "status": {"type": "string", "description": "claim 状态"},
                "q": {"type": "string", "description": "文本关键词"},
                "note_id": {"type": "string", "description": "只取该笔记的 claim"},
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 200,
                    "default": 50,
                },
            }
        ),
    },
    {
        "name": "kb_claim_contradictions",
        "description": "列出同 domain/slot/object 冲突且有效期重叠的 claim 对。",
        "inputSchema": _schema(
            {
                "domain": {"type": "string", "description": "知识域"},
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 100,
                    "default": 50,
                },
            }
        ),
    },
    {
        "name": "kb_capture",
        "description": "把一次问答整理成全局 type=answer 笔记，正文包含问题、回答、引用与生成时间。",
        "inputSchema": _schema(
            {
                "query": {"type": "string", "description": "用户的问题", "minLength": 1},
                "answer": {
                    "type": "string",
                    "description": "回答正文 Markdown，≤100KB",
                    "minLength": 1,
                },
                "citations": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "引用列表，如 [\"C011#p49\"]；必须可复核",
                },
                "tags": TAGS_PROP,
                "title": {
                    "type": "string",
                    "maxLength": 200,
                    "description": "笔记标题；省略时用问题首行",
                },
            },
            ["query", "answer"],
        ),
    },
    {
        "name": "kb_session_log",
        "description": "记录一次学习会话笔记，并追加到对应学习线进度（先写笔记，再更新 sessions）。",
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "collection": dict(COLLECTION_PROP, description="collection 名称或 id（必填）"),
                "line": dict(LINE_PROP, description="学习线 line_id 或标题（必填）"),
                "summary": {
                    "type": "string",
                    "description": "会话摘要，≤4000 字",
                    "minLength": 1,
                    "maxLength": 4000,
                },
                "next_actions": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "下一步动作；传入时整体替换学习线的 next_actions",
                },
                "artifacts": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "产出物 id 列表（如 note_id）",
                },
                "date": {
                    "type": "string",
                    "description": "会话日期 YYYY-MM-DD，默认今天",
                },
            },
            ["collection", "line", "summary"],
        ),
    },
    {
        "name": "kb_progress_update",
        "description": (
            "按 rev 更新学习线；rev 不匹配返回 conflict 且不写入。"
            "mastered_*/open_* 为增删语义，next_actions 为整体替换。"
        ),
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "collection": dict(COLLECTION_PROP, description="collection 名称或 id（必填）"),
                "line": dict(LINE_PROP, description="学习线 line_id 或标题（必填）"),
                "rev": {
                    "type": "integer",
                    "minimum": 0,
                    "description": "当前学习线 rev（从 kb_progress_get 读取）",
                },
                "patch": {
                    "type": "object",
                    "description": "要更新的字段；至少一个",
                    "properties": {
                        "status": {
                            "type": "string",
                            "enum": ["active", "paused", "done"],
                        },
                        "goal": {"type": "string"},
                        "current": {
                            "type": "object",
                            "properties": {
                                "doc_id": {"type": "string"},
                                "slug": {"type": "string"},
                                "page": {"type": "integer", "minimum": 1},
                                "heading": {"type": "string"},
                            },
                            "description": "当前阅读位置",
                        },
                        "mastered_add": {
                            "type": "array",
                            "items": {"anyOf": [{"type": "object"}, {"type": "string"}]},
                            "description": "要标记为已掌握的主题，字符串或 [{topic,note_id,date}]；按 topic 去重",
                        },
                        "mastered_remove": {
                            "type": "array",
                            "items": {"type": "string"},
                            "description": "按 topic 或 note_id 移除已掌握项",
                        },
                        "open_add": {
                            "type": "array",
                            "items": {"anyOf": [{"type": "object"}, {"type": "string"}]},
                            "description": "新增待解决问题，字符串或 [{question,since}]；按 question 去重",
                        },
                        "open_remove": {
                            "type": "array",
                            "items": {"type": "string"},
                            "description": "按问题文本移除待解决项",
                        },
                        "next_actions": {
                            "type": "array",
                            "items": {"anyOf": [{"type": "object"}, {"type": "string"}]},
                            "description": "下一步动作 [{action,due}] 或字符串；整体替换",
                        },
                        "review_queue": {
                            "type": "array",
                            "items": {"type": "object"},
                            "description": "复习队列 [{topic,due,source}]，追加去重",
                        },
                        "milestones": {
                            "type": "array",
                            "items": {"type": "object"},
                            "description": "里程碑 [{title,done}]，追加去重",
                        },
                    },
                    "required": [],
                },
            },
            ["collection", "line", "rev", "patch"],
        ),
    },
    {
        "name": "kb_line_create",
        "description": "新建学习线并返回初始 rev；agent 不能创建/删除 collection。",
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "collection": dict(COLLECTION_PROP, description="collection 名称或 id（必填）"),
                "line_id": {
                    "type": "string",
                    "description": "可选的自定义 line_id（slug）",
                },
                "title": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200,
                    "description": "学习线标题，≤200 字",
                },
                "goal": {"type": "string", "description": "学习目标"},
                "current": {
                    "type": "object",
                    "description": "初始阅读位置 {doc_id,slug,page,heading}",
                },
                "milestones": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "初始里程碑标题列表",
                },
            },
            ["collection", "title"],
        ),
    },
    {
        "name": "kb_ocr_batch_info",
        "description": "查看 OCR 批次：状态、每本书的 status/progress/qa/error、阶段 1 验收门。",
        "inputSchema": _schema(
            {"batch_id": {"type": "string", "description": "批次 id（b-...）"}},
            ["batch_id"],
        ),
    },
    {
        "name": "kb_ocr_sample",
        "description": (
            "阶段 1 抽页试跑：返回指定页的识别文本、引擎、置信度和页图绝对路径；"
            "用 read 工具打开 image 即可看图。"
        ),
        "inputSchema": _schema(
            {
                "batch_id": {"type": "string", "description": "批次 id"},
                "doc_id": {"type": "string", "description": "资料 doc_id"},
                "pages": {
                    "type": "array",
                    "items": {"type": "integer", "minimum": 1},
                    "description": "要抽的 PDF 页号；省略时抽默认样本",
                },
            },
            ["batch_id", "doc_id"],
        ),
    },
    {
        "name": "kb_ocr_stage1_done",
        "description": (
            "阶段 1 完成信号：daemon 跑验收门（git 白名单 + compileall + "
            "tests/ocr_core.py），通过后才开始批量 OCR。"
        ),
        "inputSchema": _schema(
            {
                "batch_id": {"type": "string", "description": "批次 id"},
                "test_timeout_s": {
                    "type": "integer",
                    "minimum": 60,
                    "maximum": 3600,
                    "description": "契约测试超时（秒），默认 1800",
                },
            },
            ["batch_id"],
        ),
    },
    {
        "name": "kb_ocr_review",
        "description": "阶段 2 复核：返回一本书的 md、page_map、QA、anchors 和已有修补。",
        "inputSchema": _schema(
            {
                "batch_id": {"type": "string", "description": "批次 id"},
                "doc_id": {"type": "string", "description": "资料 doc_id"},
                "offset": {"type": "integer", "minimum": 0, "default": 0,
                           "description": "md 起始字符；用 next_offset 续读"},
                "limit": {"type": "integer", "minimum": 1, "default": 60000,
                          "description": "本次最多返回的 md 字符数"},
            },
            ["batch_id", "doc_id"],
        ),
    },
    {
        "name": "kb_ocr_page",
        "description": (
            "取某本书的一页：识别文本 + 页图绝对路径（用 read_image 看图）。"
            "page 是书页码；如果只知道 PDF 页码，用 pdf_page。"
            "返回同时带 book_page、pdf_page 与 annotations。"
        ),
        "inputSchema": _schema(
            {
                "batch_id": {"type": "string", "description": "批次 id"},
                "doc_id": {"type": "string", "description": "资料 doc_id"},
                "page": {"type": "integer", "minimum": 1, "description": "书页页码"},
                "pdf_page": {"type": "integer", "minimum": 1, "description": "PDF 页码"},
            },
            ["batch_id", "doc_id"],
        ),
    },
    {
        "name": "kb_ocr_fix",
        "description": (
            "登记阶段 2 的修补：每条 {page, find, replace} 或 {page, text}；"
            "随后用 kb_ocr_reassemble 应用并重跑 QA。"
        ),
        "inputSchema": _schema(
            {
                "batch_id": {"type": "string", "description": "批次 id"},
                "doc_id": {"type": "string", "description": "资料 doc_id"},
                "fixes": {
                    "type": "array",
                    "items": {"type": "object"},
                    "description": "修补列表",
                },
            },
            ["batch_id", "doc_id", "fixes"],
        ),
    },
    {
        "name": "kb_ocr_reassemble",
        "description": "把已登记的修补应用到 book.md 并重跑 QA；返回 applied/missed/qa。",
        "inputSchema": _schema(
            {
                "batch_id": {"type": "string", "description": "批次 id"},
                "doc_id": {"type": "string", "description": "资料 doc_id"},
            },
            ["batch_id", "doc_id"],
        ),
    },
    {
        "name": "kb_ocr_verify",
        "description": ("归档前自检：页标/book 页数、重复扫描、missed fix、NUL、QA。"
                        "ok=False 时先修或 park；archive 非 force 前必须先 ok=True。"),
        "inputSchema": _schema(
            {
                "batch_id": {"type": "string", "description": "批次 id"},
                "doc_id": {"type": "string", "description": "资料 doc_id"},
            },
            ["batch_id", "doc_id"],
        ),
    },
    {
        "name": "kb_ocr_archive",
        "description": ("归档一本书：写回 extracted/<slug>.md 并重建索引；保留原始 PDF 与页映射。"
                        "必须先 kb_ocr_verify ok；批次未开启 force 时不能强制归档。"),
        "inputSchema": _schema(
            {
                "batch_id": {"type": "string", "description": "批次 id"},
                "doc_id": {"type": "string", "description": "资料 doc_id"},
            },
            ["batch_id", "doc_id"],
        ),
    },
    {
        "name": "kb_ocr_park",
        "description": "把这本书记为「等人处理」，整批继续；原因写进 park_reason。",
        "inputSchema": _schema(
            {
                "batch_id": {"type": "string", "description": "批次 id"},
                "doc_id": {"type": "string", "description": "资料 doc_id"},
                "reason": {"type": "string", "description": "原因"},
            },
            ["batch_id", "doc_id"],
        ),
    },
    {
        "name": "kb_ocr_release",
        "description": ("逐书人工放行：必须用 waived 覆盖 verify 中全部 blocking "
                        "finding；软项直接放行，结构硬项需 override=true 并写 "
                        "acknowledge（会记 quality=incomplete）。放行后仍要 "
                        "kb_ocr_archive。"),
        "inputSchema": _schema(
            {
                "batch_id": {"type": "string", "description": "批次 id"},
                "doc_id": {"type": "string", "description": "资料 doc_id"},
                "reason": {"type": "string", "description": "放行理由（必填，会留痕）"},
                "waived": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "要豁免的 finding id；必须覆盖全部 blocking 项",
                },
                "by": {"type": "string", "description": "放行人，默认 local"},
                "override": {
                    "type": "boolean",
                    "description": "显式接受结构硬项；仅当 waived 含硬项时使用",
                },
                "acknowledge": {
                    "type": "string",
                    "description": "结构硬项确认语，例如「我接受结构缺陷」",
                },
            },
            ["batch_id", "doc_id", "reason"],
        ),
    },
    {
        "name": "kb_ocr_reopen",
        "description": ("重开已完成批次的阶段 2：清空 stage2_session_id、release/verify，"
                        "parked 书回到 ocr_done；插件会新建阶段 2 会话。"),
        "inputSchema": _schema(
            {"batch_id": {"type": "string", "description": "批次 id"}},
            ["batch_id"],
        ),
    },
    {
        "name": "kb_ocr_annotate",
        "description": ("给某本书补页级/区域标注（P2-2）：图题、表题、手写、谱例区域等；"
                        "只写运行目录，归档时进 meta.ocr.page_annotations，"
                        "不改原 PDF。"),
        "inputSchema": _schema(
            {
                "batch_id": {"type": "string", "description": "批次 id"},
                "doc_id": {"type": "string", "description": "资料 doc_id"},
                "annotations": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "pdf_page": {"type": "integer"},
                            "book_page": {"type": "integer"},
                            "kind": {"type": "string",
                                     "description": "caption/table/figure/score/text/…"},
                            "bbox": {
                                "type": "array",
                                "items": {"type": "number"},
                                "description": "[x,y,w,h]，0..1 的页面归一化坐标",
                            },
                            "text": {"type": "string"},
                        },
                        "required": ["pdf_page", "kind"],
                    },
                },
            },
            ["batch_id", "doc_id", "annotations"],
        ),
    },
    {
        "name": "kb_ocr_page_map",
        "description": ("用已有页缓存重新组稿，给整本没有印刷页码的旧 run 补"
                        "合成页号（numbering=synthetic）、或恢复 folio/auto；"
                        "不重新 OCR、不改原 PDF。重建后应再 kb_ocr_verify。"),
        "inputSchema": _schema(
            {
                "batch_id": {"type": "string", "description": "批次 id"},
                "doc_id": {"type": "string", "description": "资料 doc_id"},
                "numbering": {
                    "type": "string",
                    "enum": ["auto", "folio", "synthetic"],
                    "description": "默认 synthetic（book_page 直接取 PDF 页号）",
                },
            },
            ["batch_id", "doc_id"],
        ),
    },
    {
        "name": "kb_ocr_duplicates",
        "description": ("登记重复页对的人工判断，解除同版式/连续规则页的 aHash 误报；"
                        "只解除 verify 的 confirmed/suspected，不删页。"),
        "inputSchema": _schema(
            {
                "batch_id": {"type": "string", "description": "批次 id"},
                "doc_id": {"type": "string", "description": "资料 doc_id"},
                "pairs": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "a": {"type": "integer"},
                            "b": {"type": "integer"},
                        },
                        "required": ["a", "b"],
                    },
                    "description": "PDF 页码对，例如 [{\"a\":3,\"b\":4}]",
                },
                "decision": {
                    "type": "string",
                    "enum": ["not_duplicate", "keep_both"],
                    "description": "默认 not_duplicate（同版式/非重复）",
                },
                "reason": {"type": "string"},
            },
            ["batch_id", "doc_id", "pairs"],
        ),
    },
    {
        "name": "kb_ocr_aux_audit",
        "description": ("审计资料库里有没有不该存在的辅助 PDF/旁路文件（P2-4）："
                        "允许的 PDF 只有 originals/；sources/、extracted/ 与运行目录"
                        "里的 PDF 会列为可疑，不自动删除。"),
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "collection": COLLECTION_PROP,
            },
            [],
        ),
    },
    {
        "name": "kb_ocr_aux_cleanup",
        "description": ("清理运行目录里遗留的临时 PDF（P2-4）；只删 "
                        ".kb-butler/ocr/runs/ 下的 PDF，绝不碰 originals/ 与正文。"),
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "collection": COLLECTION_PROP,
            },
            [],
        ),
    },
]


# ---------------------------------------------------------------------------
# JSON-RPC 处理
# ---------------------------------------------------------------------------

_MISSING = object()


def _rpc_result(msg_id, result):
    return {"jsonrpc": "2.0", "id": msg_id, "result": result}


def _rpc_error(msg_id, code, message):
    return {
        "jsonrpc": "2.0",
        "id": msg_id,
        "error": {"code": code, "message": message},
    }


def _tool_content(text, is_error=False):
    payload = {"content": [{"type": "text", "text": redact(text)}]}
    if is_error:
        payload["isError"] = True
    return payload


def _valid_rpc_id(value):
    """JSON-RPC 2.0 的 id 只能是字符串、数字（整数/浮点，不含 bool）或 null。"""
    if value is None or isinstance(value, str):
        return True
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def handle_message(message, client: DaemonClient):
    """处理一条 JSON-RPC 消息；通知返回 None（不回复）。"""
    if isinstance(message, list):
        # JSON-RPC 2.0 允许 batch，但本桥明确不支持：直接拒绝，不假装处理。
        return _rpc_error(
            None, -32600, "Invalid Request：本桥不支持 batch 数组，请逐条发送"
        )
    if not isinstance(message, dict):
        return _rpc_error(None, -32600, "Invalid Request：消息必须是 JSON 对象")

    has_id = "id" in message
    msg_id = message.get("id")
    if has_id and not _valid_rpc_id(msg_id):
        return _rpc_error(
            None, -32600, "Invalid Request：id 只能是字符串、数字或 null"
        )
    if message.get("jsonrpc") != "2.0":
        if not has_id:
            return None
        return _rpc_error(msg_id, -32600, 'Invalid Request：jsonrpc 必须是 "2.0"')

    method = message.get("method")
    if not isinstance(method, str):
        if not has_id:
            return None
        return _rpc_error(msg_id, -32600, "Invalid Request：缺少 method")
    if not has_id:
        # 通知（含 notifications/* 与未知方法）：按 JSON-RPC 静默丢弃。
        return None

    params = message.get("params")
    if params is None:
        params = {}
    if not isinstance(params, dict):
        return _rpc_error(msg_id, -32602, "Invalid params：params 必须是对象")

    if method == "initialize":
        requested = params.get("protocolVersion")
        if not isinstance(requested, str) or not requested:
            requested = PROTOCOL_FALLBACK
        if requested in SUPPORTED_PROTOCOL_VERSIONS:
            negotiated = requested
        else:
            # 只回显支持列表里的版本；不支持时回退并显式标注。
            negotiated = PROTOCOL_FALLBACK
        server_info = {"name": SERVER_NAME, "version": SERVER_VERSION}
        capabilities = {"tools": {"listChanged": False}}
        if negotiated != requested:
            server_info["protocolFallback"] = True
            server_info["requestedProtocolVersion"] = requested
            capabilities["experimental"] = {
                "protocolFallback": {
                    "requested": requested,
                    "negotiated": negotiated,
                }
            }
        return _rpc_result(
            msg_id,
            {
                "protocolVersion": negotiated,
                "capabilities": capabilities,
                "serverInfo": server_info,
            },
        )

    if method == "ping":
        return _rpc_result(msg_id, {})

    if method == "tools/list":
        return _rpc_result(msg_id, {"tools": TOOLS})

    if method == "tools/call":
        name = params.get("name")
        arguments = params.get("arguments")
        if not isinstance(name, str):
            return _rpc_error(msg_id, -32602, "Invalid params：缺少工具名 name")
        if arguments is None:
            arguments = {}
        if not isinstance(arguments, dict):
            return _rpc_error(msg_id, -32602, "Invalid params：arguments 必须是对象")
        handler = TOOL_HANDLERS.get(name)
        if handler is None:
            return _rpc_error(msg_id, -32602, "未知工具：%s" % name)
        try:
            data = handler(arguments, client)
            # MCP 文本直接给业务数据；错误统一走 {"error":{code,message}}
            text = json.dumps(data, ensure_ascii=False)
            return _rpc_result(msg_id, _tool_content(text))
        except ToolError as exc:
            text = json.dumps(exc.payload(), ensure_ascii=False)
            return _rpc_result(msg_id, _tool_content(text, is_error=True))
        except Exception as exc:  # 防御：任何未预期异常都不让进程崩
            log("工具 %s 未预期异常：%s" % (name, exc.__class__.__name__))
            traceback.print_exc(file=sys.stderr)
            payload = {
                "error": {
                    "code": "internal",
                    "message": "内部错误：%s" % exc.__class__.__name__,
                }
            }
            text = json.dumps(payload, ensure_ascii=False)
            return _rpc_result(msg_id, _tool_content(text, is_error=True))

    return _rpc_error(msg_id, -32601, "Method not found：%s" % method)


def _write_response(response) -> None:
    line = json.dumps(response, ensure_ascii=False, separators=(",", ":"))
    sys.stdout.write(line + "\n")
    sys.stdout.flush()


def serve_stdio(client: DaemonClient) -> int:
    """stdin/stdout 主循环；stdout 只写 JSON-RPC 响应。"""
    atexit.register(client.close)
    try:
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")
        sys.stdout.reconfigure(encoding="utf-8")
    except AttributeError:
        pass

    def _exit(signum, _frame):
        raise SystemExit(0)

    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            signal.signal(sig, _exit)
        except (ValueError, OSError):
            pass

    log("MCP stdio 桥就绪（server=%s, version=%s）" % (SERVER_NAME, SERVER_VERSION))
    for raw_line in sys.stdin:
        raw_line = raw_line.strip()
        if not raw_line:
            continue
        try:
            message = json.loads(raw_line)
        except ValueError as exc:
            _write_response(
                _rpc_error(None, -32700, "Parse error：%s" % exc)
            )
            continue
        response = handle_message(message, client)
        if response is not None:
            _write_response(response)
    client.close()
    return 0


# ---------------------------------------------------------------------------
# --selftest：临时目录里的 8 项检查
# ---------------------------------------------------------------------------

SELFTEST_PROBE = "selftestprobe"
SELFTEST_FILENAME = "selftest-probe.md"
SELFTEST_PAGES = {
    1: "第一页：cadence 的基本概念，探针词 %s。" % SELFTEST_PROBE,
    2: "第二页：终止式的分类。",
}
SELFTEST_DOC_TEXT = "〔p.1〕%s\n\n〔p.2〕%s" % (
    SELFTEST_PAGES[1],
    SELFTEST_PAGES[2],
)


class _StubDaemon:
    """自检兜底用的内存 daemon（当 server/butlerd.py 尚未就绪时）。

    实现自检需要的 upload / docs / search 等端点；真实 butlerd 存在时不会
    使用它，从而避免“自测通过但真实 daemon 没验证”。
    """

    def __init__(self, runtime_dir: Path, token: str, store_path: Path):
        self.runtime_dir = Path(runtime_dir)
        self.token = token
        self.store_path = Path(store_path)
        self.port = None
        self.httpd = None
        self.thread = None
        self.docs = {}

    def start(self):
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def _send(self, status, payload):
                body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                try:
                    self.wfile.write(body)
                except OSError:
                    pass

            def _auth(self):
                if self.headers.get("Authorization") != "Bearer %s" % stub.token:
                    self._send(
                        403,
                        {
                            "ok": False,
                            "error": {"code": "bad_request", "message": "unauthorized"},
                        },
                    )
                    return False
                return True

            def _read_body(self):
                length = int(self.headers.get("Content-Length") or 0)
                return self.rfile.read(length) if length > 0 else b""

            def do_GET(self):
                if not self._auth():
                    return
                path = urlparse.urlparse(self.path).path
                query = urlparse.parse_qs(urlparse.urlparse(self.path).query)
                store = {
                    "store_id": "st_selftest",
                    "name": "selftest",
                    "path": str(stub.store_path),
                    "exists": True,
                    "is_default": True,
                    "collections_count": 1,
                }
                coll = {
                    "collection_id": "selftest",
                    "name": "selftest",
                    "description": "MCP 自检临时 collection",
                    "docs": 0,
                    "notes": 0,
                    "lines": 0,
                    "index_status": "ok",
                    "last_indexed_at": None,
                    "embedding": {"model": "stub", "dim": 0},
                }
                docs = [
                    {
                        "doc_id": doc_id,
                        "kind": "source",
                        "slug": doc["slug"],
                        "title": doc["title"],
                        "format": "md",
                        "chars": len(doc["body"]),
                        "pages": len(doc["pages"]),
                        "status": "done",
                        "line_id": None,
                        "updated_at": now_iso(),
                    }
                    for doc_id, doc in stub.docs.items()
                ]
                if path == "/health":
                    self._send(
                        200,
                        {
                            "ok": True,
                            "data": {
                                "version": "stub",
                                "pid": os.getpid(),
                                "uptime_s": 0,
                                "runtime_dir": str(stub.runtime_dir),
                                "default_store": "st_selftest",
                                "has_key": bool(env_key()),
                                "daemon_state": "degraded",
                                "degraded": ["no-embedding"],
                                "stores": [dict(store, collections_count=1)],
                            },
                        },
                    )
                elif path == "/stores":
                    self._send(200, {"ok": True, "data": {"stores": [store]}})
                elif path == "/stores/st_selftest/collections":
                    self._send(
                        200, {"ok": True, "data": {"collections": [coll]}}
                    )
                elif path == "/collections/selftest/lines":
                    self._send(200, {"ok": True, "data": {"lines": []}})
                elif path == "/collections/selftest/docs":
                    self._send(
                        200,
                        {"ok": True, "data": {"docs": docs, "total": len(docs)}},
                    )
                elif path == "/collections/selftest/notes":
                    self._send(200, {"ok": True, "data": {"notes": [], "total": 0}})
                elif path == "/collections/selftest/search":
                    probe = (query.get("q") or [""])[0]
                    hit = []
                    degraded = ["no_match", "no-embedding"]
                    if SELFTEST_PROBE in probe and docs:
                        doc = docs[0]
                        hit = [
                            {
                                "kind": "source",
                                "doc_id": doc["doc_id"],
                                "slug": doc["slug"],
                                "title": doc["title"],
                                "page": 1,
                                "heading": "第一页",
                                "score": 0.99,
                                "snippet": SELFTEST_PAGES[1],
                                "citation": "[[%s#p1]]" % doc["slug"],
                                "truncated": False,
                            }
                        ]
                        degraded = []
                    self._send(
                        200,
                        {
                            "ok": True,
                            "data": {
                                "query": probe,
                                "store": "selftest",
                                "collection": "selftest",
                                "degraded": degraded,
                                "elapsed_ms": 1,
                                "results": hit,
                            },
                        },
                    )
                elif path.startswith("/docs/"):
                    doc_id = path[len("/docs/"):]
                    doc = stub.docs.get(doc_id)
                    if doc is None:
                        self._send(
                            404,
                            {
                                "ok": False,
                                "error": {
                                    "code": "not_found",
                                    "message": "stub: doc not found",
                                },
                            },
                        )
                    else:
                        page_raw = (query.get("page") or [None])[0]
                        data = {
                            "doc_id": doc_id,
                            "slug": doc["slug"],
                            "title": doc["title"],
                            "format": "md",
                            "chars": len(doc["body"]),
                            "pages": len(doc["pages"]),
                            "status": "done",
                            "kind": "source",
                            "truncated": False,
                        }
                        if page_raw is None:
                            data["body"] = doc["body"]
                        else:
                            try:
                                page = int(page_raw)
                            except (TypeError, ValueError):
                                page = 0
                            available = page in doc["pages"]
                            data.update(
                                {
                                    "page": page,
                                    "span": 1,
                                    "page_available": available,
                                    "body": doc["pages"].get(page, ""),
                                }
                            )
                            if not available:
                                data["error"] = "page_not_found"
                                data["available_pages"] = sorted(doc["pages"])
                        self._send(200, {"ok": True, "data": data})
                else:
                    self._send(
                        404,
                        {
                            "ok": False,
                            "error": {"code": "not_found", "message": "stub: not found"},
                        },
                    )

            def do_POST(self):
                if not self._auth():
                    return
                path = urlparse.urlparse(self.path).path
                if path == "/collections/selftest/upload":
                    raw = self._read_body()
                    text = raw.decode("utf-8", "replace")
                    if not text.strip():
                        self._send(
                            400,
                            {
                                "ok": False,
                                "error": {
                                    "code": "bad_request",
                                    "message": "stub: 空资料",
                                },
                            },
                        )
                        return
                    doc_id = "doc_selftest"
                    slug = Path(SELFTEST_FILENAME).stem
                    stub.docs[doc_id] = {
                        "doc_id": doc_id,
                        "slug": slug,
                        "title": "MCP 自检探针",
                        "pages": dict(SELFTEST_PAGES),
                        "body": SELFTEST_DOC_TEXT,
                    }
                    self._send(
                        200,
                        {
                            "ok": True,
                            "data": {
                                "job_id": "job_selftest",
                                "doc_id": doc_id,
                                "slug": slug,
                                "status": "done",
                            },
                        },
                    )
                    return
                if path == "/shutdown":
                    self._send(200, {"ok": True, "data": {"stopping": True}})
                    threading.Thread(target=stub.httpd.shutdown, daemon=True).start()
                    return
                self._send(
                    404,
                    {
                        "ok": False,
                        "error": {"code": "not_found", "message": "stub: not found"},
                    },
                )

            def do_PATCH(self):
                if not self._auth():
                    return
                self._send(
                    404,
                    {
                        "ok": False,
                        "error": {"code": "not_found", "message": "stub: not found"},
                    },
                )

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.httpd.daemon_threads = True
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

        self.runtime_dir.mkdir(parents=True, exist_ok=True)
        os.chmod(self.runtime_dir, 0o700)
        runtime = {
            "version": 1,
            "pid": os.getpid(),
            "port": self.port,
            "token": self.token,
            "started_at": now_iso(),
            "plugin_root": str(PLUGIN_ROOT),
        }
        path = self.runtime_dir / "runtime.json"
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(runtime, ensure_ascii=False), encoding="utf-8")
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
        return self.port

    def stop(self):
        if self.httpd is not None:
            try:
                self.httpd.shutdown()
                self.httpd.server_close()
            except Exception:
                pass


def _ensure_selftest_store(client: DaemonClient, store_path: Path):
    """真实 daemon 下：确保临时 store 和 collection 存在，返回 collection 名。"""
    stores = list_stores(client)
    target = None
    for item in stores:
        try:
            same = Path(str(item.get("path") or "")).resolve() == store_path.resolve()
        except OSError:
            same = False
        if same:
            target = item
            break
    if target is None:
        try:
            client.request(
                "POST",
                "/stores/create",
                body={
                    "path": str(store_path),
                    "name": "selftest",
                    "collections": ["selftest"],
                },
            )
        except ToolError as exc:
            log("自检创建临时 store 失败（继续用现有 store）：%s" % exc.message)
        stores = list_stores(client)
        for item in stores:
            try:
                if Path(str(item.get("path") or "")).resolve() == store_path.resolve():
                    target = item
                    break
            except OSError:
                continue
        if target is None and stores:
            target = stores[0]
    if target is None:
        raise RuntimeError("daemon 中没有可用 store")

    sid = target.get("store_id")
    collections = list_collections(client, sid)
    for coll in collections:
        if coll.get("name") == "selftest" or coll.get("collection_id") == "selftest":
            return coll.get("name") or coll.get("collection_id")
    try:
        created = client.request(
            "POST",
            "/collections",
            body={"store": sid, "name": "selftest", "description": "MCP 自检"},
        )
        name = created.get("name") or created.get("collection_id")
        if name:
            return name
    except ToolError as exc:
        log("自检创建临时 collection 失败：%s" % exc.message)
    collections = list_collections(client, sid)
    if not collections:
        raise RuntimeError("daemon 中没有任何 collection，无法自检检索")
    return collections[0].get("name") or collections[0].get("collection_id")


def _upload_selftest_doc(client: DaemonClient, collection_name):
    """直接 POST 原始字节上传探针 md（DaemonClient._do 只支持 JSON body）。"""
    runtime = client._read_runtime()
    if runtime is None:
        raise RuntimeError("runtime.json 不存在，无法上传自检资料")
    store_obj = resolve_store(client, None)
    store_id = store_obj.get("store_id")
    body = SELFTEST_DOC_TEXT.encode("utf-8")
    url = "http://127.0.0.1:%d/collections/%s/upload?store=%s" % (
        runtime["port"],
        urlparse.quote(str(collection_name), safe=""),
        urlparse.quote(str(store_id), safe=""),
    )
    request = urlrequest.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Authorization": "Bearer %s" % runtime["token"],
            "x-kb-filename": SELFTEST_FILENAME,
            "Content-Type": "text/markdown; charset=utf-8",
            "Content-Length": str(len(body)),
        },
    )
    try:
        with _NO_PROXY.open(request, timeout=HTTP_TIMEOUT) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except urlerror.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[:300]
        raise RuntimeError("上传自检资料失败（HTTP %s）：%s" % (exc.code, detail))
    except Exception as exc:
        raise RuntimeError(
            "上传自检资料失败：%s: %s" % (exc.__class__.__name__, exc)
        )
    if not payload.get("ok"):
        raise RuntimeError("上传自检资料失败：%s" % str(payload)[:300])
    data = payload.get("data") or {}
    doc_id = data.get("doc_id")
    if not doc_id:
        raise RuntimeError("上传自检资料失败：响应缺少 doc_id")
    return {"doc_id": doc_id, "slug": data.get("slug")}


def _selftest_requests(collection_name, doc_id):
    initialize = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2026-07-28",
            "capabilities": {},
            "clientInfo": {"name": "kb-mcp-selftest", "version": "0.0.1"},
        },
    }
    initialized = {"jsonrpc": "2.0", "method": "notifications/initialized"}
    tools_list = {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}
    call_list = {
        "jsonrpc": "2.0",
        "id": 3,
        "method": "tools/call",
        "params": {"name": "kb_list", "arguments": {}},
    }
    call_search = {
        "jsonrpc": "2.0",
        "id": 4,
        "method": "tools/call",
        "params": {
            "name": "kb_search",
            "arguments": {
                "query": SELFTEST_PROBE,
                "collection": collection_name,
                "k": 3,
            },
        },
    }
    call_get_doc = {
        "jsonrpc": "2.0",
        "id": 5,
        "method": "tools/call",
        "params": {"name": "kb_get", "arguments": {"doc_id": doc_id}},
    }
    call_get_page = {
        "jsonrpc": "2.0",
        "id": 6,
        "method": "tools/call",
        "params": {
            "name": "kb_get",
            "arguments": {"doc_id": doc_id, "page": 1},
        },
    }
    call_get_missing = {
        "jsonrpc": "2.0",
        "id": 7,
        "method": "tools/call",
        "params": {
            "name": "kb_get",
            "arguments": {"doc_id": doc_id, "page": 99},
        },
    }
    call_stats = {
        "jsonrpc": "2.0",
        "id": 8,
        "method": "tools/call",
        "params": {"name": "kb_stats", "arguments": {}},
    }
    messages = [
        initialize,
        initialized,
        tools_list,
        call_list,
        call_search,
        call_get_doc,
        call_get_page,
        call_get_missing,
        call_stats,
    ]
    return "\n".join(json.dumps(item, ensure_ascii=False) for item in messages) + "\n"


def _parse_tool_text(response):
    try:
        return json.loads(response["result"]["content"][0]["text"])
    except (KeyError, IndexError, TypeError, ValueError):
        return None


def run_selftest() -> int:
    """8 项检查；返回进程退出码（0=全过）。"""
    results = []  # [(ok, title, detail)]

    def add(ok, title, detail=""):
        results.append((bool(ok), title, detail))
        print(
            "  [%s] %s%s"
            % ("PASS" if ok else "FAIL", title, ("：" + detail) if detail else "")
        , flush=True)

    temp_dir = Path(tempfile.mkdtemp(prefix="kb-mcp-selftest-"))
    runtime_dir = temp_dir / "runtime"
    store_path = temp_dir / "store"
    store_path.mkdir(parents=True, exist_ok=True)
    client = None
    stub = None
    daemon_desc = ""
    keep = bool(os.environ.get("KB_SELFTEST_KEEP"))
    try:
        force_stub = (os.environ.get("KB_SELFTEST_DAEMON") or "").lower() == "stub"
        if force_stub or not BUTLERD_ENTRY.exists():
            token = secrets.token_hex(16)
            stub = _StubDaemon(runtime_dir, token, store_path)
            stub.start()
            client = DaemonClient(runtime_dir)
            collection_name = "selftest"
            daemon_desc = (
                "内置 stub"
                if force_stub
                else "内置 stub（未找到 server/butlerd.py，真实 daemon 尚未就绪）"
            )
        else:
            client = DaemonClient(runtime_dir)
            daemon_desc = "真实 server/butlerd.py"
            client._spawn(store_path=store_path, timeout=SELFTEST_SPAWN_TIMEOUT)
            collection_name = _ensure_selftest_store(client, store_path)

        print("知识管家 MCP 桥自检")
        print("  daemon：%s" % daemon_desc)
        print("  runtime：%s" % runtime_dir)
        print("")

        try:
            doc = _upload_selftest_doc(client, collection_name)
        except Exception as exc:
            add(
                False,
                "准备自检资料",
                "%s: %s" % (exc.__class__.__name__, exc),
            )
            print("")
            print(
                "结果：%d/%d PASS"
                % (sum(1 for item in results if item[0]), len(results))
            )
            return 1
        print("  探针资料：doc_id=%s" % doc["doc_id"])
        print("")

        # 通过真实子进程走 stdio，验证传输而不是直接调用内部函数
        env = dict(os.environ)
        env["KB_RUNTIME_DIR"] = str(runtime_dir)
        env["KB_ALLOW_SPAWN"] = "0"
        env.pop("SILICONFLOW_API_KEY", None)
        env["PYTHONUNBUFFERED"] = "1"
        proc = subprocess.run(
            [sys.executable, str(Path(__file__).resolve())],
            input=_selftest_requests(collection_name, doc["doc_id"]),
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=90,
            env=env,
            cwd=str(PLUGIN_ROOT),
        )
        stdout_lines = [line for line in proc.stdout.splitlines() if line.strip()]
        if proc.returncode != 0:
            add(False, "MCP 子进程", "退出码 %s；stderr 尾部：%s" % (
                proc.returncode, proc.stderr.strip()[-300:]))
            responses = {}
        elif len(stdout_lines) != 8:
            add(
                False,
                "MCP 子进程",
                "stdout 应有 8 条响应，实际 %d 条；stdout=%r；stderr=%r"
                % (len(stdout_lines), proc.stdout[:300], proc.stderr[-300:]),
            )
            responses = {}
        else:
            responses = {}
            parse_ok = True
            for line in stdout_lines:
                try:
                    item = json.loads(line)
                except ValueError:
                    parse_ok = False
                    break
                if isinstance(item, dict) and "id" in item:
                    responses[item["id"]] = item
            if not parse_ok or len(responses) != 8:
                add(False, "MCP 子进程", "stdout 不是 8 条合法 JSON-RPC 响应")
                responses = {}

        # ① initialize 握手：请求不支持的版本，必须回退并显式标注
        init = responses.get(1, {})
        result = init.get("result") or {}
        server_info = result.get("serverInfo") or {}
        ok = (
            result.get("protocolVersion") == PROTOCOL_FALLBACK
            and server_info.get("protocolFallback") is True
            and server_info.get("requestedProtocolVersion") == "2026-07-28"
            and (result.get("capabilities") or {})
            .get("tools", {})
            .get("listChanged")
            is False
            and server_info.get("name") == SERVER_NAME
            and server_info.get("version") == SERVER_VERSION
        )
        add(
            ok,
            "initialize 协议回退",
            "protocolVersion=%s，requested=%s，fallback=%s"
            % (
                result.get("protocolVersion"),
                server_info.get("requestedProtocolVersion"),
                server_info.get("protocolFallback"),
            ),
        )

        # ② tools/list：注册的工具全在，且每个有 inputSchema.properties
        tools = (responses.get(2, {}).get("result") or {}).get("tools") or []
        expected = list(TOOL_HANDLERS)
        schema_ok = all(
            isinstance(tool.get("inputSchema"), dict)
            and tool["inputSchema"].get("type") == "object"
            and isinstance(tool["inputSchema"].get("properties"), dict)
            and set(tool["inputSchema"].get("required") or [])
            <= set(tool["inputSchema"]["properties"])
            for tool in tools
        )
        ok = (
            len(tools) == len(TOOL_HANDLERS)
            and [tool.get("name") for tool in tools] == expected
            and schema_ok
            and all(tool.get("description") for tool in tools)
        )
        add(
            ok,
            "tools/list 数量与 schema",
            "%d 个工具；schema 合法=%s" % (len(tools), schema_ok),
        )

        # ③ kb_list
        payload = _parse_tool_text(responses.get(3, {}))
        call_ok = not responses.get(3, {}).get("result", {}).get("isError")
        stores = (payload or {}).get("stores") if payload else None
        ok = (
            responses.get(3, {}).get("result") is not None
            and call_ok
            and isinstance(stores, list)
            and len(stores) >= 1
        )
        detail = (
            "stores=%d" % len(stores)
            if isinstance(stores, list)
            else str(payload)[:200]
        )
        add(ok, "kb_list 返回仓库树", detail)

        # ④ kb_search：必须真的命中探针资料；no_match 不再算 PASS
        search_result = responses.get(4, {}).get("result") or {}
        payload = _parse_tool_text(responses.get(4, {}))
        if payload is None:
            add(False, "kb_search 探针命中", "响应不可解析")
        elif search_result.get("isError"):
            error = payload.get("error") or {}
            add(
                False,
                "kb_search 探针命中",
                "isError=true，code=%s，message=%s"
                % (error.get("code"), str(error.get("message"))[:120]),
            )
        else:
            hits = payload.get("results") or []
            matched = any(
                str(item.get("doc_id")) == str(doc["doc_id"])
                for item in hits
                if isinstance(item, dict)
            )
            add(
                bool(hits) and matched,
                "kb_search 探针命中",
                "命中 %d 条，doc_id 匹配=%s" % (len(hits), matched),
            )

        # ⑤ kb_get 整段（不带 page）：两页都在，带文档级 citation
        get_doc_result = responses.get(5, {}).get("result") or {}
        payload = _parse_tool_text(responses.get(5, {}))
        if payload is None:
            add(False, "kb_get 整段正文", "响应不可解析")
        elif get_doc_result.get("isError"):
            add(False, "kb_get 整段正文", "isError=true：%s" % str(payload)[:200])
        else:
            text = str(payload.get("text") or "")
            citation = str(payload.get("citation") or "")
            add(
                "第一页" in text
                and "第二页" in text
                and citation.startswith("[["),
                "kb_get 整段正文",
                "含两页=%s，citation=%s"
                % ("第一页" in text and "第二页" in text, citation or "无"),
            )

        # ⑥ kb_get 单页：只返回该页，citation 带页码
        get_page_result = responses.get(6, {}).get("result") or {}
        payload = _parse_tool_text(responses.get(6, {}))
        if payload is None:
            add(False, "kb_get 单页正文", "响应不可解析")
        elif get_page_result.get("isError"):
            add(False, "kb_get 单页正文", "isError=true：%s" % str(payload)[:200])
        else:
            text = str(payload.get("text") or "")
            citation = str(payload.get("citation") or "")
            add(
                "第一页" in text
                and "第二页" not in text
                and "#p1" in citation
                and payload.get("page_found") is True,
                "kb_get 单页正文",
                "只含第一页=%s，citation=%s，page_found=%s"
                % (
                    "第一页" in text and "第二页" not in text,
                    citation or "无",
                    payload.get("page_found"),
                ),
            )

        # ⑦ kb_get 缺页：明确 isError，且不生成任何 citation
        missing_result = responses.get(7, {}).get("result") or {}
        payload = _parse_tool_text(responses.get(7, {}))
        error = (payload or {}).get("error") or {}
        detail = error.get("detail") or {}
        raw_text = json.dumps(payload, ensure_ascii=False) if payload else ""
        ok = (
            missing_result.get("isError") is True
            and error.get("code") == "page_not_found"
            and detail.get("page_found") is False
            and "citation" not in raw_text
            and "#p99" not in raw_text
        )
        add(
            ok,
            "kb_get 缺页不造假引用",
            "code=%s，page_found=%s，citation 字段=%s"
            % (
                error.get("code"),
                detail.get("page_found"),
                "有" if "citation" in raw_text else "无",
            ),
        )

        # ⑧ kb_stats
        stats_result = responses.get(8, {}).get("result") or {}
        payload = _parse_tool_text(responses.get(8, {}))
        stats_data = payload or {}
        ok = (
            payload is not None
            and not stats_result.get("isError")
            and isinstance(stats_data.get("stores"), list)
            and isinstance(stats_data.get("totals"), dict)
        )
        add(
            ok,
            "kb_stats 状态统计",
            "totals=%s" % (stats_data.get("totals") if ok else str(payload)[:200]),
        )

        failed = [item for item in results if not item[0]]
        print("")
        print("结果：%d/%d PASS" % (len(results) - len(failed), len(results)))
        if failed:
            print("失败项：%s" % "；".join(item[1] for item in failed))
        if proc.stderr.strip():
            print("MCP stderr 摘要：%s" % proc.stderr.strip()[-500:])
        return 0 if not failed else 1
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        add(False, "自检执行", "%s: %s" % (exc.__class__.__name__, exc))
        print("")
        print("结果：%d/%d PASS" % (
            sum(1 for item in results if item[0]), len(results)))
        return 1
    finally:
        if client is not None:
            client.close()
        if stub is not None:
            stub.stop()
        if keep:
            print("临时目录保留：%s" % temp_dir)
        else:
            shutil.rmtree(temp_dir, ignore_errors=True)


# ---------------------------------------------------------------------------
# 入口
# ---------------------------------------------------------------------------


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description="知识管家 MCP stdio 桥（15 个 kb_* 工具，HTTP 转发到 butlerd）"
    )
    parser.add_argument(
        "--selftest",
        action="store_true",
        help="在临时目录起临时 store，跑 8 项自检（initialize/tools-list/kb_list/kb_search/kb_get 整段/单页/缺页/kb_stats）",
    )
    args = parser.parse_args(argv)
    if args.selftest:
        return run_selftest()
    return serve_stdio(DaemonClient())


if __name__ == "__main__":
    sys.exit(main())
