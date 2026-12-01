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
import concurrent.futures
import hashlib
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
# 跨库检索：所有 collection 并行；整个 fan-out 有明确总预算，慢库不能无限拖。
MCP_CROSS_SEARCH_BUDGET = 30.0
# 跨库结果只按库内名次做 RRF 融合，绝不直接混排各库的局部（rerank）score。
RRF_K = 60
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


def _collection_matches(selector, coll):
    if selector in (None, ""):
        return True
    wanted = str(selector).strip()
    return wanted in {
        str(coll.get("collection_id") or ""),
        str(coll.get("name") or ""),
    }


def _doc_scope_label(store_obj, coll):
    return "%s / %s" % (
        (store_obj or {}).get("name") or (store_obj or {}).get("store_id") or "?",
        (coll or {}).get("name") or (coll or {}).get("collection_id") or "?",
    )


def _ambiguous(kind, selector, matches):
    detail = [
        {
            "store": store_obj.get("name"),
            "collection": coll.get("name"),
            "collection_id": coll.get("collection_id"),
            "doc_id": doc.get("doc_id"),
            "slug": doc.get("slug"),
            "title": doc.get("title"),
        }
        for store_obj, coll, doc in matches
    ]
    places = "、".join(
        "%s（doc_id %s）" % (_doc_scope_label(store_obj, coll), doc.get("doc_id"))
        for store_obj, coll, doc in matches
    )
    raise ToolError(
        kind,
        "%s「%s」在 %d 个 collection 中都存在：%s；请用 collection 指定范围。"
        % (
            "slug" if kind == "ambiguous_slug" else "doc_id",
            selector,
            len(matches),
            places,
        ),
        {"matches": detail},
    )


def find_doc_by_slug(client: DaemonClient, slug, store=None, collection=None):
    """按 slug（或 doc_id）在 store/collection 中定位文档。

    collection 给定时只在该 collection 里找；跨 collection 同名时不再静默取第一个。
    """
    if store:
        stores = [resolve_store(client, store)]
    else:
        stores = list_stores(client)
    wanted = str(slug).strip()
    matches = []
    seen = set()
    for store_obj in stores:
        for coll in list_collections(client, store_obj.get("store_id")):
            if not _collection_matches(collection, coll):
                continue
            for doc in list_docs(
                client, store_obj.get("store_id"), coll.get("collection_id")
            ):
                if doc.get("slug") != wanted and str(doc.get("doc_id")) != wanted:
                    continue
                key = (
                    store_obj.get("store_id"),
                    coll.get("collection_id"),
                    doc.get("doc_id"),
                )
                if key in seen:
                    continue
                seen.add(key)
                matches.append((store_obj, coll, doc))
    if not matches:
        raise ToolError(
            "not_found",
            "找不到 slug/doc_id 为「%s」的资料%s"
            % (
                slug,
                "（限定 collection：%s）" % collection
                if collection not in (None, "")
                else "",
            ),
        )
    if len(matches) > 1:
        _ambiguous("ambiguous_slug", slug, matches)
    return matches[0]


def find_doc_location(client: DaemonClient, doc_id, store=None, collection=None):
    """已知 doc_id 但缺 store/collection 时定位它（用于 404 兜底）。

    collection 给定时只在该 collection 里找；跨 collection 同 doc_id 视为歧义。
    """
    if store:
        stores = [resolve_store(client, store)]
    else:
        stores = list_stores(client)
    matches = []
    seen = set()
    for store_obj in stores:
        for coll in list_collections(client, store_obj.get("store_id")):
            if not _collection_matches(collection, coll):
                continue
            for doc in list_docs(
                client, store_obj.get("store_id"), coll.get("collection_id")
            ):
                if str(doc.get("doc_id")) != str(doc_id):
                    continue
                key = (
                    store_obj.get("store_id"),
                    coll.get("collection_id"),
                    doc.get("doc_id"),
                )
                if key in seen:
                    continue
                seen.add(key)
                matches.append((store_obj, coll, doc))
    if len(matches) > 1:
        _ambiguous("ambiguous_doc_id", doc_id, matches)
    return matches[0] if matches else None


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
# 笔记写入口的草稿（proposal）机制
#
# 所有笔记写工具（kb_note_create / kb_note_append / kb_note_patch /
# kb_note_delete / kb_capture / kb_session_log）都只返回待确认草稿：
# 绝不 POST / PATCH / DELETE /notes，kb_session_log 也绝不 PATCH /lines。
# 真正的落库只能由用户在知识管家 UI 里点击确认后发生。
# ---------------------------------------------------------------------------

DRAFT_MESSAGE = (
    "草稿未保存：本工具只生成待确认草稿，不会直接写入 daemon；"
    "只有在知识管家 UI 中由用户点击确认后才会落库。"
)


def _canonical_json(value) -> str:
    """稳定序列化：同一份内容在任何进程里都得到同一个哈希输入。"""
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    )


def _sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _draft_id(operation, payload, dedupe_key):
    """draft_hash 绑定 operation+payload+dedupe_key；draft_id 是它的稳定派生。"""
    draft_hash = _sha256_hex(
        _canonical_json(
            {
                "operation": operation,
                "payload": payload,
                "dedupe_key": dedupe_key,
            }
        )
    )
    return "draft-" + draft_hash[:24], draft_hash


def _draft(args, operation, payload, dedupe_key=None, extra=None):
    """构造一份不会被持久化的待确认草稿。

    - draft_hash：拟议内容的 SHA-256（同一份提案恒定）；
    - draft_id：``draft-`` + draft_hash 前 24 位，稳定、可重复；
    - dedupe_key：调用方未传时按拟议内容派生，绝不凭空编造；
    - session_id / message_id：只回显调用方参数，缺失时为空字符串。
    """
    payload = dict(payload) if isinstance(payload, dict) else payload
    if not dedupe_key and isinstance(payload, dict):
        dedupe_key = payload.get("dedupe_key") or None
    if not dedupe_key:
        base = (
            {k: v for k, v in payload.items() if k != "dedupe_key"}
            if isinstance(payload, dict)
            else payload
        )
        dedupe_key = "auto:" + _sha256_hex(
            _canonical_json({"operation": operation, "payload": base})
        )[:32]
    if isinstance(payload, dict) and "dedupe_key" in payload:
        payload["dedupe_key"] = dedupe_key

    draft_id, draft_hash = _draft_id(operation, payload, dedupe_key)
    draft = {
        "status": "draft",
        "draft_id": draft_id,
        "draft_hash": draft_hash,
        "operation": operation,
        "payload": payload,
        "dedupe_key": dedupe_key,
        "requires_ui_confirmation": True,
        "persisted": False,
        "session_id": _str_arg(args, "session_id", max_len=200) or "",
        "message_id": _str_arg(args, "message_id", max_len=200) or "",
        "message": DRAFT_MESSAGE,
    }
    if extra:
        draft.update(extra)
    return draft


DRAFT_QUEUE_DIRNAME = "note-drafts"
DRAFT_RECEIPT_DIRNAME = "receipts"
DRAFT_TTL_MS = 30 * 60 * 1000
DRAFT_WRITE_TOOLS = frozenset(
    {
        "kb_note_create",
        "kb_note_append",
        "kb_note_patch",
        "kb_note_delete",
        "kb_capture",
        "kb_session_log",
    }
)
QUEUED_MESSAGE = (
    "草稿已按 session_id 进入会话收件箱：等待用户在知识管家 UI 里确认后才会正式落库；"
    "persisted=false。"
)
UNQUEUED_MESSAGE = (
    "缺少 session_id：草稿没有进入会话收件箱，UI 无法绑定确认；"
    "请带上 session_id 重新生成，或把草稿内容转给用户手工保存。"
)


def _draft_queue_dir(client):
    try:
        return client.runtime_dir() / DRAFT_QUEUE_DIRNAME
    except Exception:  # 运行目录不可用不应让工具崩掉
        return None


def _read_json_file(path):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def _atomic_json_write(directory, name, record):
    """同目录临时文件 + os.replace：读到一半的草稿永远不会出现。"""
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, tmp_name = tempfile.mkstemp(prefix=".tmp-", dir=str(directory))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(record, handle, ensure_ascii=False, sort_keys=True, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp_name, 0o600)
        os.replace(tmp_name, str(directory / name))
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _queue_draft(client, draft):
    """把 MCP 草稿写成收件箱里的一个提案文件；Host 仍是唯一确认权威。

    只有调用方提供了 session_id 才入队：没有会话归属的草稿 UI 无法绑定，
    写进去只会变成永远没人确认的垃圾。已确认（回执存在）或 Host 正在提交
    / 用户已修订的版本绝不覆盖。
    """
    session_id = (draft.get("session_id") or "").strip()
    draft_id = draft.get("draft_id") or ""
    if not session_id:
        draft["queued"] = False
        draft["queue_note"] = UNQUEUED_MESSAGE
        return draft
    directory = _draft_queue_dir(client)
    if directory is None:
        draft["queued"] = False
        draft["queue_note"] = "运行目录不可用：草稿未入队，但仍未写入正式库。"
        return draft
    receipt_path = directory / DRAFT_RECEIPT_DIRNAME / ("%s.json" % draft_id)
    receipt = _read_json_file(receipt_path)
    if receipt:
        draft["queued"] = False
        draft["committed"] = True
        draft["persisted"] = True
        draft["requires_ui_confirmation"] = False
        draft["receipt"] = receipt
        draft["queue_note"] = "这份提案已经由用户在 UI 确认提交，见 receipt。"
        return draft

    existing = _read_json_file(directory / ("%s.json" % draft_id))
    if existing and (
        existing.get("status") in ("committing", "committed")
        or existing.get("host_revised")
    ):
        draft["queued"] = False
        draft["queue_note"] = (
            "收件箱里已有同一份提案的更新版本（用户修订或正在提交），未覆盖。"
        )
        return draft

    created = int(time.time() * 1000)
    payload = draft.get("payload") if isinstance(draft.get("payload"), dict) else {}
    record = {
        "schema": 1,
        "source": "mcp",
        "draft_id": draft_id,
        "draft_hash": draft.get("draft_hash"),
        "proposal_hash": draft.get("draft_hash"),
        "operation": draft.get("operation"),
        "payload": payload,
        "dedupe_key": draft.get("dedupe_key"),
        "session_id": session_id,
        "message_id": draft.get("message_id") or "",
        "note_id": draft.get("note_id") or payload.get("note_id") or "",
        "base_rev": draft.get("base_rev") or payload.get("base_rev") or 0,
        "origin": "mcp",
        "status": "draft",
        "persisted": False,
        "requires_ui_confirmation": True,
        "created_at": created,
        "expires_at": created + DRAFT_TTL_MS,
        "target": draft.get("target"),
        "progress_target": draft.get("progress_target"),
        "line_id": draft.get("line_id"),
        "citations": draft.get("citations"),
    }
    try:
        _atomic_json_write(directory, "%s.json" % draft_id, record)
    except OSError as exc:
        draft["queued"] = False
        draft["queue_note"] = "草稿收件箱写入失败（%s）；仍未写入正式库。" % exc.__class__.__name__
        return draft
    draft["queued"] = True
    draft["queue_note"] = QUEUED_MESSAGE
    draft["queued_until"] = record["expires_at"]
    return draft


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


def _num(value):
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


def _real_flags(flags):
    """去掉空 lane 的 no_match，只留真正的降级原因。"""
    out = []
    for flag in flags or []:
        text = str(flag)
        if text and text != "no_match" and text not in out:
            out.append(text)
    return out


def _rrf_fuse(groups):
    """按库内名次融合：score = 1/(RRF_K + rank)。"""
    rows = []
    for group_index, group in enumerate(groups):
        for rank, hit in enumerate(group.get("hits") or [], 1):
            if not isinstance(hit, dict):
                continue
            row = dict(hit)
            row["collection"] = group.get("name") or group.get("id")
            row["collection_id"] = group.get("id")
            row["local_score"] = _num(hit.get("score"))
            row["local_rank"] = rank
            row["score"] = 1.0 / (RRF_K + rank)
            row["score_kind"] = "rrf"
            rows.append((group_index, row))
    rows.sort(key=lambda item: (-item[1]["score"], item[0], item[1]["local_rank"]))
    return [row for _group_index, row in rows]


def _run_parallel(fetchers, deadline):
    """并行跑 fetchers，返回与输入同序的 [(result, ToolError|None)]。

    到了总预算还没回来的，一律记 timeout；已完成的照常返回。
    """
    outcomes = [(None, None)] * len(fetchers)
    if not fetchers:
        return outcomes
    pending = {}
    pool = concurrent.futures.ThreadPoolExecutor(
        max_workers=max(1, min(len(fetchers), 8))
    )
    try:
        for index, fetcher in enumerate(fetchers):
            pending[pool.submit(fetcher)] = index
        while pending:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            done, _not_done = concurrent.futures.wait(
                list(pending), timeout=remaining
            )
            if not done:
                break
            for future in done:
                index = pending.pop(future)
                try:
                    outcomes[index] = (future.result(), None)
                except ToolError as exc:
                    outcomes[index] = (None, exc)
                except Exception as exc:  # noqa: BLE001 - 单库异常不能打挂整次检索
                    outcomes[index] = (None, ToolError("internal", str(exc)))
        for future, index in list(pending.items()):
            future.cancel()
            outcomes[index] = (
                None,
                ToolError(
                    "timeout",
                    "跨库检索超出总预算（%.0f 秒）" % MCP_CROSS_SEARCH_BUDGET,
                ),
            )
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    return outcomes


def _assemble_cross_results(groups, note_result, k):
    """Host/MCP 共用的跨库合并口径（RRF + 分 collection/section 状态）。"""
    limit = max(1, min(int(k or 6), 12))
    normalized = []
    for group in groups:
        hits = [
            hit for hit in (group.get("hits") or []) if isinstance(hit, dict)
        ]
        error = group.get("error") or None
        flags = _real_flags(group.get("degraded"))
        normalized.append(
            {
                "id": group.get("id"),
                "name": group.get("name") or group.get("id"),
                "hits": hits,
                "degraded": flags,
                "error": error,
                "state": "error" if error else ("ok" if hits else "no_match"),
            }
        )
    fused = _rrf_fuse(normalized)
    errors = [
        {"collection": group["name"], "message": group["error"]}
        for group in normalized
        if group["error"]
    ]

    note_given = note_result is not None
    note_hits_all = []
    note_flags = []
    note_error = None
    if note_given:
        note_hits_all = [
            dict(hit)
            for hit in (note_result.get("hits") or [])
            if isinstance(hit, dict)
        ]
        for hit in note_hits_all:
            hit["collection"] = "笔记"
        note_flags = _real_flags(note_result.get("degraded"))
        note_error = note_result.get("error") or None

    q_note = int(limit * 0.25) if limit >= 4 else 0
    q_note = max(0, min(len(note_hits_all), q_note))
    source_hits = fused[: max(0, limit - q_note)]
    merged = []
    si = ni = 0
    while len(merged) < limit and (si < len(source_hits) or ni < q_note):
        if si < len(source_hits):
            merged.append(source_hits[si])
            si += 1
        if ni < q_note and (si % 3 == 0 or si >= len(source_hits)):
            merged.append(note_hits_all[ni])
            ni += 1
        if si >= len(source_hits) and ni >= q_note:
            break

    degraded = []
    for group in normalized:
        for flag in group["degraded"]:
            if flag not in degraded:
                degraded.append(flag)
    for flag in note_flags:
        if flag not in degraded:
            degraded.append(flag)
    if errors:
        degraded.append("partial_errors")
    if not merged and not errors and normalized:
        degraded.append("no_match")

    failed = sum(1 for group in normalized if group["state"] == "error")
    empty = sum(1 for group in normalized if group["state"] == "no_match")
    succeeded = sum(1 for group in normalized if group["state"] == "ok")
    source_degraded = []
    for group in normalized:
        for flag in group["degraded"]:
            if flag not in source_degraded:
                source_degraded.append(flag)
    # sources 的状态只看资料 lane：只有笔记命中时，资料来源仍是 no_match。
    if source_hits:
        source_state = "partial" if failed else "ok"
    elif normalized and failed == len(normalized):
        source_state = "error"
    else:
        source_state = "no_match"

    return {
        "results": merged,
        "sections": {
            "sources": source_hits,
            "notes": note_hits_all[:q_note],
        },
        "collections": [
            {
                "collection_id": group["id"],
                "collection": group["name"],
                "state": group["state"],
                "count": len(group["hits"]),
                "degraded": group["degraded"],
                "error": group["error"],
            }
            for group in normalized
        ],
        "section_status": {
            "sources": {
                "state": source_state,
                "count": len(source_hits),
                "collections": len(normalized),
                "ok": succeeded,
                "no_match": empty,
                "failed": failed,
                "degraded": source_degraded,
            },
            "notes": (
                {
                    "state": (
                        "error"
                        if note_error
                        else "ok"
                        if note_hits_all
                        else "no_match"
                    ),
                    "count": len(note_hits_all),
                    "used": q_note,
                    "degraded": note_flags,
                    "error": note_error,
                }
                if note_given
                else {
                    "state": "skipped",
                    "count": 0,
                    "used": 0,
                    "degraded": [],
                    "error": None,
                }
            ),
        },
        "degraded": degraded,
        "errors": errors,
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
        if args.get("collection"):
            # 显式 collection 就是 scope：all_collections 也不能越界查别的库。
            store_obj, only_coll = resolve_collection(
                client, args.get("store"), args.get("collection")
            )
            collections = [only_coll]
        else:
            collections = list_collections(client, store_obj.get("store_id"))
        if not collections:
            raise ToolError("invalid_collection", "该 store 下没有任何 collection")
        deadline = time.monotonic() + MCP_CROSS_SEARCH_BUDGET
        base_query = {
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
        }

        def fetch_collection(coll):
            path = "/collections/%s/search" % urlparse.quote(
                str(coll.get("collection_id")), safe=""
            )
            timeout = max(
                1.0,
                min(float(HTTP_SEARCH_TIMEOUT), deadline - time.monotonic()),
            )
            return client.request(
                "GET", path, query=dict(base_query), timeout=timeout
            )

        def fetch_notes():
            timeout = max(
                1.0,
                min(float(HTTP_SEARCH_TIMEOUT), deadline - time.monotonic()),
            )
            return client.request(
                "GET",
                "/notes/search",
                query={
                    "q": query,
                    "k": max(1, int(k * 0.25)),
                    "mode": mode,
                    "debug": debug,
                    "include_superseded": include_superseded,
                    "status": status,
                    "expand_links": expand_links,
                },
                timeout=timeout,
            )

        fetchers = [(coll, (lambda c=coll: fetch_collection(c))) for coll in collections]
        if target == "all":
            # 笔记与各 collection 一起并行；空笔记只记 notes 状态，不污染 sources。
            fetchers.append((None, fetch_notes))
        outcomes = _run_parallel([item[1] for item in fetchers], deadline)

        groups = []
        errors = []
        note_result = None
        for index, coll in enumerate(collections):
            data, exc = outcomes[index]
            name = coll.get("name") or coll.get("collection_id")
            if exc is not None:
                if exc.code == "no_match":
                    groups.append(
                        {
                            "id": coll.get("collection_id"),
                            "name": name,
                            "hits": [],
                            "degraded": ["no_match"],
                            "error": None,
                        }
                    )
                    continue
                groups.append(
                    {
                        "id": coll.get("collection_id"),
                        "name": name,
                        "hits": [],
                        "degraded": [],
                        "error": exc.message,
                    }
                )
                errors.append(
                    {
                        "collection": name,
                        "code": exc.code,
                        "message": exc.message,
                    }
                )
                continue
            hits = []
            for item in (data or {}).get("results") or []:
                row = dict(item)
                row["store"] = store_obj.get("name")
                row["collection"] = name
                hits.append(row)
            groups.append(
                {
                    "id": coll.get("collection_id"),
                    "name": name,
                    "hits": hits,
                    "degraded": [str(flag) for flag in (data or {}).get("degraded") or []],
                    "error": None,
                }
            )

        if target == "all":
            notes_data, notes_exc = outcomes[len(collections)]
            if notes_exc is not None:
                note_result = {
                    "hits": [],
                    "degraded": ["no_match"] if notes_exc.code == "no_match" else [],
                    "error": None if notes_exc.code == "no_match" else notes_exc.message,
                }
            else:
                note_result = {
                    "hits": list((notes_data or {}).get("results") or []),
                    "degraded": [
                        str(flag) for flag in (notes_data or {}).get("degraded") or []
                    ],
                    "error": None,
                }

        assembled = _assemble_cross_results(groups, note_result, k)
        merged = assembled["results"]
        if not merged:
            if errors and len(errors) == len(collections):
                # 全部 collection 都失败：如实报错，不能伪装成“无命中”
                raise ToolError(
                    errors[0]["code"],
                    "全部 %d 个 collection 检索失败：%s"
                    % (len(collections), errors[0]["message"]),
                    {
                        "collections": assembled["collections"],
                        "collection_errors": errors,
                        "section_status": assembled["section_status"],
                    },
                )
            status_parts = [
                "%s 无命中" % row["collection"]
                for row in assembled["collections"]
                if row["state"] == "no_match"
            ]
            notes_status = assembled["section_status"]["notes"]
            if notes_status["state"] == "no_match":
                status_parts.append("笔记无命中")
            elif notes_status["state"] == "error":
                status_parts.append("笔记检索失败")
            raise ToolError(
                "no_match",
                "在 %d 个 collection 中没有检索到与「%s」匹配的内容%s；不要编造引用。"
                % (
                    len(collections),
                    query,
                    ("（%s）" % "；".join(status_parts)) if status_parts else "",
                ),
                {
                    "collections": assembled["collections"],
                    "section_status": assembled["section_status"],
                    "collection_errors": errors,
                    "degraded": assembled["degraded"],
                },
            )
        return {
            "query": query,
            "store": store_obj.get("name"),
            "all_collections": True,
            "degraded": assembled["degraded"],
            "collection_errors": errors,
            "collections": assembled["collections"],
            "section_status": assembled["section_status"],
            "sections": assembled["sections"],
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
            if (
                exc.code != "not_found"
                or args.get("store")
                or args.get("collection")
            ):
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
            store_obj, coll, doc = find_doc_by_slug(
                client, slug, args.get("store"), args.get("collection")
            )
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
        if args.get("collection"):
            # 显式 collection 就是 scope：别的库里有也不兜底，避免越界取资料。
            raise ToolError(
                "not_found",
                "doc_id「%s」不在指定的 collection「%s」中%s"
                % (
                    doc_id,
                    args.get("collection"),
                    "（store：%s）" % args.get("store")
                    if args.get("store")
                    else "",
                ),
                {
                    "doc_id": doc_id,
                    "store": args.get("store"),
                    "collection": args.get("collection"),
                },
            )
        found = find_doc_location(client, doc_id, args.get("store"))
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
    dedupe_key = _str_arg(args, "dedupe_key", max_len=128) or None
    payload = {
        "title": title,
        "body": body,
        "type": note_type,
        "tags": tags,
        "sources": sources,
        "status": status,
        "dedupe_key": dedupe_key,
    }
    return _draft(
        args,
        "note.create",
        payload,
        dedupe_key=dedupe_key,
        extra={"target": {"method": "POST", "path": "/notes"}},
    )


def tool_kb_note_append(args, client):
    note_id = _str_arg(args, "note_id", required=True)
    body = _str_arg(args, "body", required=True)
    _bytes_check(body, "body", 100 * 1024)
    sources = _sources(args)
    dedupe_key = _str_arg(args, "dedupe_key", max_len=128) or None
    # 只读 GET：读取当前正文与 rev 来组提案，绝不 PATCH。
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
    payload = {
        "note_id": note_id,
        "slug": note.get("slug"),
        "base_rev": rev,
        "body": new_body,
        "appended_chars": len(body),
    }
    return _draft(
        args,
        "note.append",
        payload,
        dedupe_key=dedupe_key,
        extra={
            "note_id": note_id,
            "slug": note.get("slug"),
            "target": {
                "method": "PATCH",
                "path": "/notes/%s" % urlparse.quote(str(note_id), safe=""),
            },
        },
    )


def tool_kb_note_patch(args, client):
    note_id = _str_arg(args, "note_id", required=True)
    dedupe_key = _str_arg(args, "dedupe_key", max_len=128) or None
    # 只读 GET：读取当前 rev 来组提案，绝不 PATCH。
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
    payload = {
        "note_id": note_id,
        "slug": note.get("slug"),
        "base_rev": rev,
    }
    payload.update(body)
    return _draft(
        args,
        "note.patch",
        payload,
        dedupe_key=dedupe_key,
        extra={
            "note_id": note_id,
            "slug": note.get("slug"),
            "target": {
                "method": "PATCH",
                "path": "/notes/%s" % urlparse.quote(str(note_id), safe=""),
            },
        },
    )


def tool_kb_note_delete(args, client):
    note_id = _str_arg(args, "note_id", required=True)
    dedupe_key = _str_arg(args, "dedupe_key", max_len=128) or None
    # 只读 GET：读取 slug / rev 来组提案，绝不 DELETE。
    note = get_note(client, note_id)
    rev = args.get("base_rev")
    if rev is None:
        rev = note.get("rev")
    payload = {
        "note_id": note_id,
        "slug": note.get("slug"),
        "base_rev": rev,
    }
    return _draft(
        args,
        "note.delete",
        payload,
        dedupe_key=dedupe_key,
        extra={
            "note_id": note_id,
            "slug": note.get("slug"),
            "target": {
                "method": "DELETE",
                "path": "/notes/%s" % urlparse.quote(str(note_id), safe=""),
            },
        },
    )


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
    dedupe_key = _str_arg(args, "dedupe_key", max_len=128) or None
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
    payload = {
        "title": title,
        "body": body,
        "type": "answer",
        "tags": tags,
        "citations": citations,
        "dedupe_key": dedupe_key,
    }
    return _draft(
        args,
        "note.capture",
        payload,
        dedupe_key=dedupe_key,
        extra={
            "citations": citations,
            "target": {"method": "POST", "path": "/notes"},
        },
    )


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
    dedupe_key = _str_arg(args, "dedupe_key", max_len=128) or None

    # 只读：读取学习线当前 rev 来组拟议进度，绝不 PATCH /lines。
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

    session_entry = {
        "date": date,
        "summary": summary,
    }
    if artifacts:
        session_entry["artifacts"] = artifacts
    patch = {"sessions": [session_entry]}
    if next_actions:
        patch["next_actions"] = {"set": [{"action": item} for item in next_actions]}
    payload = {
        "note": {
            "title": "学习会话 · %s · %s" % (date, summary[:40]),
            "body": body,
            "type": "session",
            "tags": ["session"],
        },
        "progress": {
            "line_id": line_id,
            "store": store_obj.get("store_id"),
            "collection": coll.get("collection_id"),
            "rev": line_obj.get("rev"),
            "patch": patch,
        },
    }
    return _draft(
        args,
        "session.log",
        payload,
        dedupe_key=dedupe_key,
        extra={
            "line_id": line_id,
            "date": date,
            "progress_updated": False,
            "target": {"method": "POST", "path": "/notes"},
            "progress_target": {
                "method": "PATCH",
                "path": "/lines/%s" % urlparse.quote(str(line_id), safe=""),
            },
        },
    )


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


# ---- 学习图谱 / 训练事件（kb_learning_*） ---------------------------
#
# 学习数据按 store 隔离（store 根级 learning.sqlite）；训练事件只更新学习进度，
# 绝不写正式笔记。kb_note_* / kb_capture / kb_session_log 的草稿语义保持不变。

LEARNING_RELATIONS = (
    "part_of",
    "prerequisite",
    "related",
    "instantiates",
    "assesses",
    "trains_with",
)
LEARNING_SCOPES = ("shared", "domain", "line")


def _learning_store(client, args):
    return resolve_store(client, _str_arg(args, "store"))


def _learning_float_arg(args, name, required=False):
    value = args.get(name)
    if value is None or value == "":
        if required:
            raise ToolError("bad_request", "缺少必填参数 %s" % name)
        return None
    if isinstance(value, bool):
        raise ToolError("bad_request", "参数 %s 必须是数字" % name)
    try:
        return float(value)
    except (TypeError, ValueError):
        raise ToolError("bad_request", "参数 %s 必须是数字" % name)


def _learning_dict_arg(args, name):
    value = args.get(name)
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ToolError("bad_request", "参数 %s 必须是对象" % name)
    return value


def _learning_required_enum(args, name, allowed):
    value = _enum_arg(args, name, allowed)
    if not value:
        raise ToolError("bad_request", "缺少必填参数 %s" % name)
    return value


def _learning_payload(data, store):
    if isinstance(data, dict):
        data = dict(data)
        data["store"] = store.get("name")
        return data
    return {"store": store.get("name"), "data": data}


def tool_kb_learning_domains(args, client):
    store = _learning_store(client, args)
    data = client.request(
        "GET", "/learning/domains", query={"store": store["store_id"]}
    )
    return {"store": store.get("name"), "domains": data.get("domains") or []}


def tool_kb_learning_upsert_domain(args, client):
    store = _learning_store(client, args)
    body = {
        "store": store["store_id"],
        "title": _str_arg(args, "title", required=True, max_len=200),
    }
    for key in ("domain_id", "slug", "parent_id"):
        value = _str_arg(args, key, max_len=200)
        if value:
            body[key] = value
    metadata = _learning_dict_arg(args, "metadata")
    if metadata is not None:
        body["metadata"] = metadata
    data = client.request(
        "POST",
        "/learning/domains",
        query={"store": store["store_id"]},
        body=body,
    )
    return _learning_payload(data, store)


def tool_kb_learning_concepts(args, client):
    store = _learning_store(client, args)
    query = {"store": store["store_id"]}
    domain_id = _str_arg(args, "domain_id")
    if domain_id:
        query["domain_id"] = domain_id
    data = client.request("GET", "/learning/concepts", query=query)
    return {"store": store.get("name"), "concepts": data.get("concepts") or []}


def tool_kb_learning_upsert_concept(args, client):
    store = _learning_store(client, args)
    body = {
        "store": store["store_id"],
        "title": _str_arg(args, "title", required=True, max_len=300),
    }
    for key in ("concept_id", "slug", "kind"):
        value = _str_arg(args, key, max_len=200)
        if value:
            body[key] = value
    domain_ids = _str_list_arg(args, "domain_ids", default=None)
    if domain_ids:
        body["domain_ids"] = domain_ids
    metadata = _learning_dict_arg(args, "metadata")
    if metadata is not None:
        body["metadata"] = metadata
    data = client.request(
        "POST",
        "/learning/concepts",
        query={"store": store["store_id"]},
        body=body,
    )
    return _learning_payload(data, store)


def tool_kb_learning_concept_domain(args, client):
    store = _learning_store(client, args)
    concept_id = _str_arg(args, "concept_id", required=True)
    domain_id = _str_arg(args, "domain_id", required=True)
    data = client.request(
        "POST",
        "/learning/concepts/%s/domains" % urlparse.quote(concept_id, safe=""),
        query={"store": store["store_id"]},
        body={
            "store": store["store_id"],
            "domain_id": domain_id,
            "role": _str_arg(args, "role") or "member",
        },
    )
    return _learning_payload(data, store)


def tool_kb_learning_link(args, client):
    store = _learning_store(client, args)
    body = {
        "store": store["store_id"],
        "source_concept_id": _str_arg(args, "source_concept_id", required=True),
        "target_concept_id": _str_arg(args, "target_concept_id", required=True),
        "relation": _learning_required_enum(args, "relation", LEARNING_RELATIONS),
    }
    edge_id = _str_arg(args, "edge_id")
    if edge_id:
        body["edge_id"] = edge_id
    metadata = _learning_dict_arg(args, "metadata")
    if metadata is not None:
        body["metadata"] = metadata
    data = client.request(
        "POST", "/learning/edges", query={"store": store["store_id"]}, body=body
    )
    return _learning_payload(data, store)


def tool_kb_learning_policy_create(args, client):
    store = _learning_store(client, args)
    body = {
        "store": store["store_id"],
        "name": _str_arg(args, "name", required=True, max_len=200),
        "target_scope_type": _learning_required_enum(
            args, "target_scope_type", LEARNING_SCOPES
        ),
    }
    relation = _enum_arg(args, "relation", LEARNING_RELATIONS)
    if relation in ("related", "part_of"):
        raise ToolError(
            "bad_request", "同步策略不接受 related / part_of（它们不产生迁移）"
        )
    if relation:
        body["relation"] = relation
    for key in ("policy_id", "source_domain_id", "target_domain_id", "target_line_id"):
        value = _str_arg(args, key)
        if value:
            body[key] = value
    weight = _learning_float_arg(args, "weight")
    if weight is not None:
        body["weight"] = weight
    if "enabled" in args:
        body["enabled"] = _bool_arg(args, "enabled", True)
    metadata = _learning_dict_arg(args, "metadata")
    if metadata is not None:
        body["metadata"] = metadata
    data = client.request(
        "POST", "/learning/policies", query={"store": store["store_id"]}, body=body
    )
    return _learning_payload(data, store)


def tool_kb_learning_progress(args, client):
    store = _learning_store(client, args)
    query = {"store": store["store_id"]}
    concept_id = _str_arg(args, "concept_id")
    domain_id = _str_arg(args, "domain_id")
    line_id = _str_arg(args, "line_id") or _str_arg(args, "line")
    scope = _enum_arg(args, "scope_type", LEARNING_SCOPES)
    if concept_id:
        query["concept_id"] = concept_id
        if scope:
            query["scope_type"] = scope
        if domain_id:
            query["domain_id"] = domain_id
        if line_id:
            query["line_id"] = line_id
        data = client.request("GET", "/learning/progress", query=query)
        data["store"] = store.get("name")
        return data
    if domain_id:
        query["domain_id"] = domain_id
    if line_id:
        query["line_id"] = line_id
    data = client.request("GET", "/learning/progress", query=query)
    return {"store": store.get("name"), "progress": data.get("progress") or []}


def tool_kb_learning_domain_progress(args, client):
    store = _learning_store(client, args)
    domain_id = _str_arg(args, "domain_id", required=True)
    data = client.request(
        "GET",
        "/learning/domains/%s/progress" % urlparse.quote(domain_id, safe=""),
        query={"store": store["store_id"]},
    )
    return _learning_payload(data, store)


def tool_kb_learning_graph(args, client):
    store = _learning_store(client, args)
    query = {
        "store": store["store_id"],
        "depth": _int_arg(args, "depth", default=1, minimum=0, maximum=8),
        "max_nodes": _int_arg(
            args, "max_nodes", default=200, minimum=1, maximum=1000
        ),
        "direction": _enum_arg(
            args, "direction", ("out", "in", "both"), default="both"
        ),
    }
    for key in ("root_concept_id", "domain_id"):
        value = _str_arg(args, key)
        if value:
            query[key] = value
    relations = _str_list_arg(args, "relation_types", default=None)
    if relations:
        query["relation_types"] = ",".join(relations)
    data = client.request("GET", "/learning/graph", query=query)
    return _learning_payload(data, store)


def tool_kb_learning_resume(args, client):
    store = _learning_store(client, args)
    query = {"store": store["store_id"]}
    line_id = _str_arg(args, "line_id") or _str_arg(args, "line")
    for key, value in (
        ("line_id", line_id),
        ("session_id", _str_arg(args, "session_id")),
        ("workspace_id", _str_arg(args, "workspace_id")),
    ):
        if value:
            query[key] = value
    data = client.request("GET", "/learning/resume", query=query)
    return _learning_payload(data, store)


def tool_kb_learning_record(args, client):
    store = _learning_store(client, args)
    body = {
        "store": store["store_id"],
        "concept_id": _str_arg(args, "concept_id", required=True),
        "delta": _learning_float_arg(args, "delta", required=True),
    }
    event_id = _str_arg(args, "event_id")
    if event_id:
        body["event_id"] = event_id
    scope = _enum_arg(args, "scope_type", LEARNING_SCOPES)
    if scope:
        body["scope_type"] = scope
    for key in (
        "domain_id",
        "line_id",
        "kind",
        "session_id",
        "workspace_id",
        "occurred_at",
    ):
        value = _str_arg(args, key)
        if value:
            body[key] = value
    for key in ("evidence", "metadata"):
        value = _learning_dict_arg(args, key)
        if value is not None:
            body[key] = value
    policy_ids = _str_list_arg(args, "policy_ids", default=None)
    if policy_ids:
        body["policy_ids"] = policy_ids
    data = client.request(
        "POST",
        "/learning/trainings",
        query={"store": store["store_id"]},
        body=body,
    )
    return _learning_payload(data, store)


def tool_kb_learning_revert(args, client):
    store = _learning_store(client, args)
    event_id = _str_arg(args, "event_id", required=True)
    body = {"store": store["store_id"]}
    revert_event_id = _str_arg(args, "revert_event_id")
    if revert_event_id:
        body["revert_event_id"] = revert_event_id
    reason = _str_arg(args, "reason")
    if reason:
        body["reason"] = reason
    data = client.request(
        "POST",
        "/learning/trainings/%s/revert" % urlparse.quote(event_id, safe=""),
        query={"store": store["store_id"]},
        body=body,
    )
    return _learning_payload(data, store)


def tool_kb_learning_events(args, client):
    store = _learning_store(client, args)
    query = {
        "store": store["store_id"],
        "limit": _int_arg(args, "limit", default=20, minimum=1, maximum=100),
    }
    line_id = _str_arg(args, "line_id") or _str_arg(args, "line")
    if line_id:
        query["line_id"] = line_id
    concept_id = _str_arg(args, "concept_id")
    if concept_id:
        query["concept_id"] = concept_id
    data = client.request("GET", "/learning/events", query=query)
    return {"store": store.get("name"), "events": data.get("events") or []}


def tool_kb_learning_line_state(args, client):
    store = _learning_store(client, args)
    line_id = _str_arg(args, "line_id", required=True)
    data = client.request(
        "GET",
        "/learning/lines/%s" % urlparse.quote(line_id, safe=""),
        query={"store": store["store_id"]},
    )
    return _learning_payload(data, store)


def tool_kb_learning_update_line_state(args, client):
    store = _learning_store(client, args)
    line_id = _str_arg(args, "line_id", required=True)
    body = {"store": store["store_id"]}
    for key in (
        "current_concept_id",
        "current_domain_id",
        "status",
        "last_active_at",
        "session_id",
        "workspace_id",
    ):
        value = _str_arg(args, key)
        if value:
            body[key] = value
    position = _learning_dict_arg(args, "current_position")
    if position is not None:
        body["current_position"] = position
    expected_rev = _int_arg(args, "expected_rev", minimum=0)
    if expected_rev is not None:
        body["expected_rev"] = expected_rev
    data = client.request(
        "PUT",
        "/learning/lines/%s" % urlparse.quote(line_id, safe=""),
        query={"store": store["store_id"]},
        body=body,
    )
    return _learning_payload(data, store)


def tool_kb_learning_bind_session(args, client):
    store = _learning_store(client, args)
    line_id = _str_arg(args, "line_id", required=True)
    body = {
        "store": store["store_id"],
        "session_id": _str_arg(args, "session_id", required=True),
    }
    workspace_id = _str_arg(args, "workspace_id")
    if workspace_id:
        body["workspace_id"] = workspace_id
    data = client.request(
        "POST",
        "/learning/lines/%s/bind" % urlparse.quote(line_id, safe=""),
        query={"store": store["store_id"]},
        body=body,
    )
    return _learning_payload(data, store)


def tool_kb_learning_import_legacy(args, client):
    store = _learning_store(client, args)
    domain_id = _str_arg(args, "domain_id", required=True)
    line = args.get("line")
    items = args.get("items")
    line_id = _str_arg(args, "line_id")
    if line is not None and not isinstance(line, dict):
        raise ToolError("bad_request", "参数 line 必须是对象")
    if line is None and items is None and line_id:
        # 只读旧学习线详情，不 PATCH 旧 line
        try:
            line = client.request(
                "GET",
                "/lines/%s" % urlparse.quote(line_id, safe=""),
                query={"store": store["store_id"]},
            )
        except ToolError as exc:
            raise ToolError(exc.code, "读取旧学习线失败：%s" % exc.message)
    if line is None and items is None:
        raise ToolError("bad_request", "必须提供 line、items 或 line_id 之一")
    body = {"store": store["store_id"], "domain_id": domain_id}
    if line is not None:
        body["line"] = line
    if items is not None:
        if not isinstance(items, list):
            raise ToolError("bad_request", "参数 items 必须是数组")
        body["items"] = items
        field = _str_arg(args, "field")
        if field:
            body["field"] = field
        if line_id:
            body["line_id"] = line_id
        if "mastered" in args:
            body["mastered"] = _bool_arg(args, "mastered")
    collection = _str_arg(args, "collection")
    if collection:
        body["collection"] = collection
    data = client.request(
        "POST",
        "/learning/legacy/import",
        query={"store": store["store_id"]},
        body=body,
    )
    return _learning_payload(data, store)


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
    # 学习图谱 / 训练事件：只读写 store 根级 learning.sqlite，不创建正式笔记。
    "kb_learning_domains": tool_kb_learning_domains,
    "kb_learning_upsert_domain": tool_kb_learning_upsert_domain,
    "kb_learning_concepts": tool_kb_learning_concepts,
    "kb_learning_upsert_concept": tool_kb_learning_upsert_concept,
    "kb_learning_concept_domain": tool_kb_learning_concept_domain,
    "kb_learning_link": tool_kb_learning_link,
    "kb_learning_policy_create": tool_kb_learning_policy_create,
    "kb_learning_progress": tool_kb_learning_progress,
    "kb_learning_domain_progress": tool_kb_learning_domain_progress,
    "kb_learning_graph": tool_kb_learning_graph,
    "kb_learning_resume": tool_kb_learning_resume,
    "kb_learning_record": tool_kb_learning_record,
    "kb_learning_revert": tool_kb_learning_revert,
    "kb_learning_events": tool_kb_learning_events,
    "kb_learning_line_state": tool_kb_learning_line_state,
    "kb_learning_update_line_state": tool_kb_learning_update_line_state,
    "kb_learning_bind_session": tool_kb_learning_bind_session,
    "kb_learning_import_legacy": tool_kb_learning_import_legacy,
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
SESSION_ID_PROP = {
    "type": "string",
    "maxLength": 200,
    "description": (
        "会话 id：传入后草稿会进入该会话的待确认收件箱，用户可在 UI 里确认落库；"
        "不传时仍返回草稿回执，但不入队（UI 无法绑定确认）。"
    ),
}
MESSAGE_ID_PROP = {
    "type": "string",
    "maxLength": 200,
    "description": "可选：消息 id，仅写入草稿便于 UI 溯源；不传则返回空字符串",
}
DEDUPE_KEY_PROP = {
    "type": "string",
    "maxLength": 128,
    "description": "可选幂等键；不传时按草稿内容派生，同一份提案得到同一个 key",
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
                    "description": (
                        "为 true 时在该 store 的全部 collection 中并行检索，"
                        "按库内名次 RRF 融合（不混用各库局部 rerank 分数），k 为总数；"
                        "响应带 collections/section_status，单库失败或空库不会污染其它库。"
                    ),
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
            "引用必须可复核，不得编造页码。store/collection 是检索范围：限定后不会去别的库取资料，"
            "跨 collection 同名 slug/doc_id 会报 ambiguous_slug/ambiguous_doc_id。"
        ),
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "collection": COLLECTION_PROP,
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
            "为「新建全局笔记」（concept/session/plan/speculation/answer）生成待确认草稿；"
            "不写入 daemon，只返回 status=draft、draft_id/draft_hash、payload、"
            "requires_ui_confirmation=true、persisted=false；"
            "只有用户在知识管家 UI 点击确认后才会落库。sources 引用必须可复核。"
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
                "dedupe_key": DEDUPE_KEY_PROP,
                "session_id": SESSION_ID_PROP,
                "message_id": MESSAGE_ID_PROP,
            },
            ["title", "body"],
        ),
    },
    {
        "name": "kb_note_append",
        "description": (
            "为「向已有笔记末尾追加内容」生成待确认草稿：只 GET 读取当前 body/rev 组提案，"
            "绝不 PATCH /notes；返回 status=draft、draft_id/draft_hash、payload、"
            "requires_ui_confirmation=true、persisted=false；"
            "只有用户在知识管家 UI 点击确认后才会落库。"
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
                "dedupe_key": DEDUPE_KEY_PROP,
                "session_id": SESSION_ID_PROP,
                "message_id": MESSAGE_ID_PROP,
            },
            ["note_id", "body"],
        ),
    },
    {
        "name": "kb_note_patch",
        "description": (
            "为「局部更新全局笔记」（正文/标题/tags/type/sources/status 至少一项）生成待确认草稿："
            "只 GET 读取当前 rev 组提案，绝不 PATCH /notes；返回 status=draft、"
            "draft_id/draft_hash、payload、requires_ui_confirmation=true、persisted=false；"
            "只有用户在知识管家 UI 点击确认后才会落库。"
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
                "dedupe_key": DEDUPE_KEY_PROP,
                "session_id": SESSION_ID_PROP,
                "message_id": MESSAGE_ID_PROP,
            },
            ["note_id"],
        ),
    },
    {
        "name": "kb_note_delete",
        "description": (
            "为「删除全局笔记」（md 移入回收站，可 restore）生成待确认草稿："
            "只 GET 读取 slug/rev 组提案，绝不 DELETE /notes；返回 status=draft、"
            "draft_id/draft_hash、payload、requires_ui_confirmation=true、persisted=false；"
            "只有用户在知识管家 UI 点击确认后才会落库。"
        ),
        "inputSchema": _schema(
            {
                "note_id": {"type": "string", "description": "目标笔记 id"},
                "base_rev": {
                    "type": "integer",
                    "description": "并发保护；省略时不校验 rev",
                },
                "dedupe_key": DEDUPE_KEY_PROP,
                "session_id": SESSION_ID_PROP,
                "message_id": MESSAGE_ID_PROP,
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
        "description": (
            "为「把一次问答整理成全局 type=answer 笔记」生成待确认草稿（正文含问题、回答、"
            "引用与生成时间）；不写入 daemon，只返回 status=draft、draft_id/draft_hash、"
            "payload、requires_ui_confirmation=true、persisted=false；"
            "只有用户在知识管家 UI 点击确认后才会落库。"
        ),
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
                "dedupe_key": DEDUPE_KEY_PROP,
                "session_id": SESSION_ID_PROP,
                "message_id": MESSAGE_ID_PROP,
            },
            ["query", "answer"],
        ),
    },
    {
        "name": "kb_session_log",
        "description": (
            "为「学习会话笔记 + 学习线进度更新」生成待确认草稿：payload.note 是拟议笔记，"
            "payload.progress 是拟议进度；不 POST /notes、不 PATCH /lines，"
            "返回 status=draft、draft_id/draft_hash、requires_ui_confirmation=true、"
            "persisted=false、progress_updated=false；只有用户在知识管家 UI 点击确认后才会落库。"
        ),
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
                "dedupe_key": DEDUPE_KEY_PROP,
                "session_id": SESSION_ID_PROP,
                "message_id": MESSAGE_ID_PROP,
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
        "name": "kb_learning_domains",
        "description": "列出 store 的学习领域；只读 learning.sqlite，不返回笔记或检索索引。",
        "inputSchema": _schema({"store": STORE_PROP}),
    },
    {
        "name": "kb_learning_upsert_domain",
        "description": (
            "按 domain_id 或 slug 幂等创建/更新学习领域；同 ID 同内容返回 "
            "idempotent=true，同 ID 改标题等字段返回 conflict。"
        ),
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "title": {"type": "string", "minLength": 1, "description": "领域标题"},
                "domain_id": {
                    "type": "string",
                    "description": "显式稳定 ID；省略时生成 dom_*",
                },
                "slug": {"type": "string", "description": "唯一 slug，默认取标题"},
                "parent_id": {"type": "string", "description": "父领域 ID"},
                "metadata": {"type": "object", "description": "自定义元数据"},
            },
            ["title"],
        ),
    },
    {
        "name": "kb_learning_concepts",
        "description": "列出学习知识点；可按 domain_id 过滤，返回其领域成员关系。",
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "domain_id": {"type": "string", "description": "只列该领域下的知识点"},
            }
        ),
    },
    {
        "name": "kb_learning_upsert_concept",
        "description": (
            "按 concept_id 或 slug 幂等创建/更新知识点；domain_ids 为领域成员关系。"
            "只写学习库，不创建正式笔记。"
        ),
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "title": {"type": "string", "minLength": 1, "description": "知识点标题"},
                "concept_id": {
                    "type": "string",
                    "description": "显式稳定 ID；省略时生成 con_*",
                },
                "slug": {"type": "string", "description": "唯一 slug，默认取标题"},
                "kind": {
                    "type": "string",
                    "description": "concept / pattern / gesture 等语义分类，默认 concept",
                },
                "domain_ids": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "所属领域 ID 列表；共享 pattern 可传多个",
                },
                "metadata": {"type": "object", "description": "自定义元数据"},
            },
            ["title"],
        ),
    },
    {
        "name": "kb_learning_concept_domain",
        "description": "把知识点加入领域（ConceptDomain 幂等 upsert），可指定 role。",
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "concept_id": {"type": "string", "description": "知识点 ID"},
                "domain_id": {"type": "string", "description": "领域 ID"},
                "role": {"type": "string", "description": "成员角色，默认 member"},
            },
            ["concept_id", "domain_id"],
        ),
    },
    {
        "name": "kb_learning_link",
        "description": (
            "幂等创建知识点关系（part_of/prerequisite/related/instantiates/"
            "assesses/trains_with）；part_of 与 prerequisite 会拒绝自环和环。"
        ),
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "source_concept_id": {"type": "string", "description": "起点知识点 ID"},
                "target_concept_id": {"type": "string", "description": "终点知识点 ID"},
                "relation": {
                    "type": "string",
                    "enum": list(LEARNING_RELATIONS),
                    "description": "关系类型",
                },
                "edge_id": {
                    "type": "string",
                    "description": "显式稳定 ID；省略时生成 edge_*",
                },
                "metadata": {"type": "object", "description": "自定义元数据"},
            },
            ["source_concept_id", "target_concept_id", "relation"],
        ),
    },
    {
        "name": "kb_learning_policy_create",
        "description": (
            "幂等创建显式训练同步策略；只有策略命中的关系才产生 transfer。"
            "related / part_of 不是同步关系，会被拒绝。"
        ),
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "name": {"type": "string", "minLength": 1, "description": "策略名称"},
                "target_scope_type": {
                    "type": "string",
                    "enum": list(LEARNING_SCOPES),
                    "description": "迁移目标作用域",
                },
                "policy_id": {
                    "type": "string",
                    "description": "显式稳定 ID；省略时生成 pol_*",
                },
                "relation": {
                    "type": "string",
                    "enum": ["prerequisite", "instantiates", "assesses", "trains_with"],
                    "description": "触发迁移的关系类型",
                },
                "source_domain_id": {"type": "string", "description": "源领域过滤"},
                "target_domain_id": {"type": "string", "description": "目标领域"},
                "target_line_id": {"type": "string", "description": "目标学习线"},
                "weight": {
                    "type": "number",
                    "description": "迁移权重，默认 1.0",
                },
                "enabled": {
                    "type": "boolean",
                    "description": "是否启用，默认 true",
                },
                "metadata": {"type": "object", "description": "自定义元数据"},
            },
            ["name", "target_scope_type"],
        ),
    },
    {
        "name": "kb_learning_progress",
        "description": (
            "读取知识点进度（direct/transfer/effective）；省略 concept_id 时列出"
            "按 domain_id/line_id 过滤的进度行。"
        ),
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "concept_id": {"type": "string", "description": "知识点 ID"},
                "scope_type": {
                    "type": "string",
                    "enum": list(LEARNING_SCOPES),
                    "description": "读取的作用域；省略则按 concept 推导",
                },
                "domain_id": {"type": "string", "description": "领域 ID"},
                "line_id": {"type": "string", "description": "学习线 ID（也接受 line）"},
                "line": {"type": "string", "description": "学习线 ID 的别名"},
            }
        ),
    },
    {
        "name": "kb_learning_domain_progress",
        "description": "读取领域派生进度（成员 effective 分数聚合，is_derived=true）。",
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "domain_id": {"type": "string", "description": "领域 ID"},
            },
            ["domain_id"],
        ),
    },
    {
        "name": "kb_learning_graph",
        "description": (
            "读取概念图谱子图；可按 root_concept_id/domain_id 限定，depth 0-8、"
            "max_nodes 1-1000，truncated 表示是否截断。"
        ),
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "root_concept_id": {"type": "string", "description": "根知识点 ID"},
                "domain_id": {"type": "string", "description": "限定领域 ID"},
                "depth": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 8,
                    "description": "深度，默认 1",
                },
                "max_nodes": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 1000,
                    "description": "节点上限，默认 200",
                },
                "direction": {
                    "type": "string",
                    "enum": ["out", "in", "both"],
                    "description": "边方向，默认 both",
                },
                "relation_types": {
                    "type": "array",
                    "items": {"type": "string", "enum": list(LEARNING_RELATIONS)},
                    "description": "只保留这些关系类型",
                },
            }
        ),
    },
    {
        "name": "kb_learning_resume",
        "description": (
            "续学：按 line_id/line、session_id 或 workspace_id 解析当前位置、"
            "进度、附近图谱与候选线；无匹配返回 not_found。"
        ),
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "line_id": {"type": "string", "description": "学习线 ID"},
                "line": {"type": "string", "description": "学习线 ID 的别名"},
                "session_id": {"type": "string", "description": "会话 ID"},
                "workspace_id": {"type": "string", "description": "工作区 ID"},
            }
        ),
    },
    {
        "name": "kb_learning_record",
        "description": (
            "记录一次训练事件并原子更新进度；event_id 是幂等键。只改进度，"
            "不创建正式笔记；显式 policy_ids 才产生跨域 transfer。"
        ),
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "concept_id": {"type": "string", "description": "训练的知识点 ID"},
                "delta": {
                    "type": "number",
                    "description": "本次增量（可正可负）",
                },
                "event_id": {
                    "type": "string",
                    "description": "幂等事件 ID；省略时生成 evt_*",
                },
                "scope_type": {
                    "type": "string",
                    "enum": list(LEARNING_SCOPES),
                    "description": "作用域，默认 shared",
                },
                "domain_id": {"type": "string", "description": "domain 作用域 ID"},
                "line_id": {"type": "string", "description": "line 作用域 ID"},
                "kind": {"type": "string", "description": "事件类型，默认 practice"},
                "session_id": {"type": "string", "description": "会话 ID"},
                "workspace_id": {"type": "string", "description": "工作区 ID"},
                "occurred_at": {
                    "type": "string",
                    "description": "事件发生时间（ISO-8601）；省略用当前时间",
                },
                "evidence": {
                    "type": "object",
                    "description": "显式实践证据，如 {drill, tempo, notes}",
                },
                "metadata": {"type": "object", "description": "自定义元数据"},
                "policy_ids": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "显式启用的同步策略 ID 列表",
                },
            },
            ["concept_id", "delta"],
        ),
    },
    {
        "name": "kb_learning_revert",
        "description": (
            "撤销一条训练事件：生成补偿事件并回滚进度；只能撤销一层，"
            "revert_event_id 是补偿事件幂等键。"
        ),
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "event_id": {"type": "string", "description": "要撤销的训练事件 ID"},
                "revert_event_id": {
                    "type": "string",
                    "description": "补偿事件 ID；省略时生成 evt_*",
                },
                "reason": {"type": "string", "description": "撤销原因"},
            },
            ["event_id"],
        ),
    },
    {
        "name": "kb_learning_events",
        "description": "列出训练事件审计记录，可按 line_id/line 或 concept_id 过滤。",
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "line_id": {"type": "string", "description": "学习线 ID"},
                "line": {"type": "string", "description": "学习线 ID 的别名"},
                "concept_id": {"type": "string", "description": "知识点 ID"},
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 100,
                    "description": "返回条数，默认 20",
                },
            }
        ),
    },
    {
        "name": "kb_learning_line_state",
        "description": "读取学习线当前位置与 rev；不存在返回 not_found。",
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "line_id": {"type": "string", "description": "学习线 ID"},
            },
            ["line_id"],
        ),
    },
    {
        "name": "kb_learning_update_line_state",
        "description": (
            "更新学习线当前位置/状态；传 expected_rev 做 CAS，rev 不匹配返回 conflict。"
        ),
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "line_id": {"type": "string", "description": "学习线 ID"},
                "current_concept_id": {"type": "string", "description": "当前知识点"},
                "current_domain_id": {"type": "string", "description": "当前领域"},
                "current_position": {
                    "type": "object",
                    "description": "当前位置，如 {doc_id, slug, page, heading}",
                },
                "status": {
                    "type": "string",
                    "description": "学习线状态，如 active/paused/done",
                },
                "last_active_at": {
                    "type": "string",
                    "description": "最后活跃时间（ISO-8601）",
                },
                "expected_rev": {
                    "type": "integer",
                    "minimum": 0,
                    "description": "CAS 期望 rev；省略则强制覆盖",
                },
                "session_id": {"type": "string", "description": "最近会话 ID"},
                "workspace_id": {"type": "string", "description": "最近工作区 ID"},
            },
            ["line_id"],
        ),
    },
    {
        "name": "kb_learning_bind_session",
        "description": "把会话绑定到学习线；同一会话重复绑定幂等。",
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "line_id": {"type": "string", "description": "学习线 ID"},
                "session_id": {"type": "string", "description": "会话 ID"},
                "workspace_id": {"type": "string", "description": "工作区 ID"},
            },
            ["line_id", "session_id"],
        ),
    },
    {
        "name": "kb_learning_import_legacy",
        "description": (
            "把旧学习线/条目迁移为学习领域映射；line、items、line_id 三选一。"
            "迁移只写 learning_legacy_* 映射，不改旧学习线 JSON。"
        ),
        "inputSchema": _schema(
            {
                "store": STORE_PROP,
                "domain_id": {"type": "string", "description": "承载迁移项的领域 ID"},
                "line": {
                    "type": "object",
                    "description": "旧学习线详情对象（milestones/open/mastered 等）",
                },
                "items": {
                    "type": "array",
                    "items": {},
                    "description": "旧条目数组；与 line 二选一",
                },
                "line_id": {
                    "type": "string",
                    "description": "旧学习线 ID；未传 line/items 时只读读取 /lines/{id}",
                },
                "field": {
                    "type": "string",
                    "description": "items 模式下取哪个字段，默认 topic",
                },
                "collection": {
                    "type": "string",
                    "description": "旧条目所属 collection（可选）",
                },
                "mastered": {
                    "type": "boolean",
                    "description": "items 模式下是否标记为已掌握",
                },
            },
            ["domain_id"],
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
            # 六个笔记写入口统一进收件箱：工具本身仍不写正式库；
            # 入队失败不影响草稿回执，只把原因写回 queued/queue_note。
            if name in DRAFT_WRITE_TOOLS and isinstance(data, dict):
                data = _queue_draft(client, data)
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
