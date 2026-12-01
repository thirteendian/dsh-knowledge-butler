"""HTTP 层：路由、Bearer 鉴权、统一信封、上传、优雅退出。

信封严格按 docs/API.md：
  成功 200 {"ok": true, "data": {...}}
  失败      {"ok": false, "error": {"code", "message", "detail"}}

二进制响应（PDF、PNG）走 RawResponse：不进 JSON 信封，带自己的头，
PDF 还支持 HTTP Range（浏览器内置阅读器要靠它做随机跳页）。
"""

import hmac
import json
import logging
import mimetypes
import os
import re
import socket
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

from .errors import KBError, bad_request, not_found, path_escape, too_large

MAX_JSON_BODY = 4 * 1024 * 1024
MAX_UPLOAD_BODY = 200 * 1024 * 1024
# 单机 daemon 的并发上限：超过就直接 503，避免慢连接把线程数拖爆。
MAX_CONCURRENT_REQUESTS = 64
# 单连接读写超时（秒）：慢客户端不能无限占着线程。
REQUEST_TIMEOUT_S = 30

log = logging.getLogger("kb.http")

_CHUNK_SIZE_RE = re.compile(rb"[0-9A-Fa-f]{1,16}")


def _latin1_header(value):
    """HTTP 头必须是 latin-1：无法编码时替换而不是在发 200 之后抛异常。"""
    text = str(value)
    try:
        text.encode("latin-1")
    except UnicodeEncodeError:
        return text.encode("latin-1", "replace").decode("latin-1")
    return text


class RawResponse(object):
    """处理器返回它表示「不要包 JSON 信封，按字节发出去」。"""

    __slots__ = ("body", "content_type", "status", "headers", "file_path")

    def __init__(self, body=None, content_type="application/octet-stream",
                 status=200, headers=None, file_path=None):
        self.body = body
        self.content_type = content_type
        self.status = status
        self.headers = dict(headers or {})
        self.file_path = file_path


class KBServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, handler, service, token):
        self.service = service
        self.token = token or ""
        self._stopping = False
        self._stop_lock = threading.Lock()
        self._request_slots = threading.BoundedSemaphore(MAX_CONCURRENT_REQUESTS)
        super().__init__(address, handler)

    def process_request(self, request, client_address):
        if not self._request_slots.acquire(blocking=False):
            body = json.dumps(
                {
                    "ok": False,
                    "error": {
                        "code": "db_busy",
                        "message": "daemon 并发过高，请稍后重试",
                    },
                },
                ensure_ascii=False,
            ).encode("utf-8")
            head = (
                "HTTP/1.1 503 Service Unavailable\r\n"
                "Content-Type: application/json; charset=utf-8\r\n"
                "Connection: close\r\n"
                "Retry-After: 1\r\n"
                "Content-Length: %d\r\n\r\n" % len(body)
            ).encode("ascii")
            try:
                request.sendall(head + body)
            except OSError:
                pass
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self._request_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._request_slots.release()

    @property
    def port(self):
        return self.server_address[1]

    def request_shutdown(self):
        with self._stop_lock:
            if self._stopping:
                return
            self._stopping = True
        threading.Thread(
            target=self.shutdown, name="kb-shutdown", daemon=True
        ).start()


class Handler(BaseHTTPRequestHandler):
    server_version = "KnowledgeButler/0.1"
    timeout = REQUEST_TIMEOUT_S
    sys_version = ""
    protocol_version = "HTTP/1.1"

    # ---- 基础 -------------------------------------------------------

    def log_message(self, fmt, *args):
        log.debug("%s - %s", self.address_string(), fmt % args)

    @staticmethod
    def _repair_text(value):
        """修复原始 UTF-8 字节被 http.server 按 latin-1 解码后的乱码。"""
        if not value:
            return value
        try:
            return value.encode("latin-1").decode("utf-8")
        except (UnicodeEncodeError, UnicodeDecodeError):
            return value

    def _parse(self):
        parsed = urlparse(self.path)
        raw_parts = [p for p in parsed.path.strip("/").split("/") if p]
        parts = []
        for part in raw_parts:
            value = self._repair_text(unquote(part))
            if value in ("..", ".") or "\x00" in value:
                raise path_escape("请求路径不合法", {"path": parsed.path})
            parts.append(value)
        raw_query = parse_qs(parsed.query, keep_blank_values=True)
        query = {
            key: [self._repair_text(item) for item in values]
            for key, values in raw_query.items()
        }
        return parts, query

    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")

    def do_PATCH(self):
        self._handle("PATCH")

    def do_DELETE(self):
        self._handle("DELETE")

    def do_PUT(self):
        self._handle("PUT")

    # ---- 信封 -------------------------------------------------------

    def _send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _ok(self, data):
        self._send_json(200, {"ok": True, "data": data})

    def _fail(self, error):
        self._send_json(error.status, error.to_payload())

    # ---- 二进制（PDF / PNG） ---------------------------------------

    def _parse_range(self, length):
        """解析单段 Range。返回 (start, end inclusive) 或 None（整份发送）。

        多段 Range 不做（阅读器只会发单段）；语法不合法按 RFC 7233 忽略。
        """
        raw = (self.headers.get("Range") or "").strip()
        if not raw or not raw.startswith("bytes="):
            return None
        spec = raw[len("bytes=") :].strip()
        if "," in spec:
            return None
        start_text, _, end_text = spec.partition("-")
        try:
            if start_text == "":
                # bytes=-N：最后 N 字节
                suffix = int(end_text)
                if suffix <= 0:
                    return None
                start = max(0, length - suffix)
                return (start, length - 1)
            start = int(start_text)
            if start >= length:
                # 契约错误码里没有 416；按 RFC 7233 允许忽略 Range 后整份发送
                return None
            if end_text == "":
                return (start, length - 1)
            end = min(int(end_text), length - 1)
            if end < start:
                return None
            return (start, end)
        except ValueError:
            return None

    def _send_raw(self, response):
        """发送二进制响应；file_path 走分块读，避免整本 PDF 进内存。"""
        path = response.file_path
        if path is not None:
            try:
                length = os.path.getsize(path)
                handle = open(path, "rb")
            except OSError:
                self._fail(not_found("文件不存在"))
                return
        else:
            body = response.body or b""
            length = len(body)
            handle = None

        rng = self._parse_range(length)
        try:
            if rng is None:
                status = 200
                start, end = 0, length - 1
            else:
                status = 206
                start, end = rng
            count = 0 if length == 0 else end - start + 1
            self.send_response(status)
            self.send_header("Content-Type", response.content_type)
            self.send_header("Content-Length", str(count))
            self.send_header("Accept-Ranges", "bytes")
            if status == 206:
                self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, length))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            for name, value in response.headers.items():
                self.send_header(name, _latin1_header(value))
            self.end_headers()
            if count <= 0:
                return
            if handle is None:
                self.wfile.write(body[start : start + count])
                return
            handle.seek(start)
            remaining = count
            while remaining > 0:
                chunk = handle.read(min(256 * 1024, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            if handle is not None:
                handle.close()

    # ---- 鉴权 -------------------------------------------------------

    def _authorized(self):
        token = self.server.token
        header = self.headers.get("Authorization") or ""
        if header.startswith("Bearer "):
            supplied = header[len("Bearer ") :].strip()
        else:
            supplied = ""
        if not supplied or not token:
            return False
        return hmac.compare_digest(supplied.encode("utf-8"), token.encode("utf-8"))

    # ---- 请求体 -----------------------------------------------------

    def _content_length(self):
        raw = self.headers.get("Content-Length")
        if raw is None or raw == "":
            return None
        try:
            length = int(raw)
        except ValueError:
            raise bad_request("Content-Length 非法")
        if length < 0:
            raise bad_request("Content-Length 非法")
        return length

    def _read_body(self, limit=MAX_UPLOAD_BODY):
        if (self.headers.get("Transfer-Encoding") or "").lower() == "chunked":
            body = self._read_chunked(limit)
            self._body_read = True
            return body
        length = self._content_length()
        if length is None:
            return b""
        if length > limit:
            raise too_large(
                "请求体超过上限",
                {"size": length, "max": limit},
            )
        data = self.rfile.read(length)
        if len(data) != length:
            raise bad_request("请求体不完整")
        self._body_read = True
        return data

    def _read_chunked(self, limit=MAX_UPLOAD_BODY):
        """Host 侧代理是流式转发的，没有 Content-Length，这里按 RFC 9112 解分块。"""
        chunks = []
        total = 0
        while True:
            line = self.rfile.readline(65536)
            if not line:
                raise bad_request("chunked 请求体不完整")
            size_text = line.split(b";", 1)[0].strip()
            # 只收 RFC 9112 的十六进制长度：`-1`/`+1`/`0x10` 都会被 int(...,16)
            # 放进来，负值会绕过 total 检查并让 read(-1) 读到 EOF。
            if not _CHUNK_SIZE_RE.fullmatch(size_text):
                raise bad_request("chunked 分块长度非法")
            size = int(size_text, 16)
            if size == 0:
                # 丢掉 trailer，读到空行为止
                while True:
                    trailer = self.rfile.readline(65536)
                    if trailer in (b"\r\n", b"\n", b""):
                        break
                break
            if total + size > limit:
                raise too_large(
                    "请求体超过上限", {"size": total + size, "max": limit}
                )
            total += size
            data = self.rfile.read(size)
            if len(data) != size:
                raise bad_request("chunked 请求体不完整")
            chunks.append(data)
            if self.rfile.read(2) != b"\r\n":
                raise bad_request("chunked 分块缺少 CRLF")
        return b"".join(chunks)

    def _json_body(self):
        # JSON 上限 4MB：先看 Content-Length，绝不先读 200MB 再检查。
        length = self._content_length()
        if length is not None and length > MAX_JSON_BODY:
            # 小超限（几 MB）先读掉，避免客户端还在发 body 时直接 close 触发
            # TCP RST，让浏览器/代理连 413 都读不到；大超限仍立即断开。
            if length <= MAX_JSON_BODY + 8 * 1024 * 1024:
                try:
                    self.rfile.read(length)
                    self._body_read = True
                except OSError:
                    pass
            raise too_large(
                "JSON 请求体过大", {"size": length, "max": MAX_JSON_BODY}
            )
        data = self._read_body(MAX_JSON_BODY)
        if not data:
            return {}
        if len(data) > MAX_JSON_BODY:
            raise too_large(
                "JSON 请求体过大", {"size": len(data), "max": MAX_JSON_BODY}
            )
        try:
            payload = json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise bad_request("请求体不是合法的 UTF-8 JSON")
        if not isinstance(payload, dict):
            raise bad_request("请求体必须是 JSON 对象")
        return payload

    # ---- 分发 -------------------------------------------------------

    def _handle(self, method):
        started = time.time()
        self._body_read = False
        try:
            parts, query = self._parse()
            if not self._authorized():
                from .errors import missing_credentials

                self._fail(
                    missing_credentials(
                        "缺少或错误的 Bearer token",
                        {"header": "Authorization"},
                    )
                )
                return
            # 可选 key：只进内存
            self.server.service.apply_key(self.headers.get("x-kb-key"))
            handler = self._route(method, parts, query)
            if handler is None:
                raise not_found("接口不存在", {"method": method, "path": self.path})
            data = handler()
            if isinstance(data, RawResponse):
                self._send_raw(data)
                return
            self._ok(data)
        except KBError as exc:
            self._fail(exc)
        except (BrokenPipeError, ConnectionResetError):
            return
        except socket.timeout:
            # 慢客户端读/写超时：别再尝试写 500（socket 已经不可用），直接断开。
            log.debug("连接超时 %s %s", method, self.path)
            self.close_connection = True
            return
        except Exception as exc:  # noqa: BLE001
            log.error(
                "未处理异常 %s %s: %s\n%s",
                method,
                self.path,
                exc,
                traceback.format_exc(limit=8),
            )
            from .errors import internal

            self._fail(internal("服务器内部错误：%s" % str(exc)[:300]))
        finally:
            # 处理器没读请求体时（例如 POST 一个不接 body 的路由），残留的
            # chunked 分块会被 keep-alive 的下一轮当成请求行，客户端只会看到
            # 一句 "Parse Error"。直接关连接最省钱：让客户端换条连接。
            if not getattr(self, "_body_read", False):
                chunked = (self.headers.get("Transfer-Encoding") or "").lower() == "chunked"
                try:
                    length = self._content_length() or 0
                except KBError:
                    length = 0
                if chunked or length > 0:
                    self.close_connection = True
            log.debug(
                "%s %s %.1fms",
                method,
                urlparse(self.path).path,
                (time.time() - started) * 1000,
            )

    def _header_text(self, name):
        """HTTP 头按 latin-1 解码，这里尝试还原 UTF-8 文件名。"""
        raw = self.headers.get(name)
        if raw is None:
            return None
        try:
            return raw.encode("latin-1").decode("utf-8")
        except (UnicodeEncodeError, UnicodeDecodeError):
            return raw

    def _store_param(self, body, query):
        value = None
        if isinstance(body, dict):
            value = body.get("store")
        if value in (None, ""):
            values = query.get("store")
            if values:
                value = values[0]
        return value or None

    def _route(self, method, parts, query):
        svc = self.server.service
        routes = {
            ("GET", ("health",)): lambda: svc.health(),
            ("GET", ("stores",)): lambda: svc.list_stores(),
            ("GET", ("jobs",)): lambda: svc.list_jobs(
                state=(query.get("state") or [None])[0],
                kind=(query.get("kind") or [None])[0],
                resumable=(
                    None
                    if (query.get("resumable") or [None])[0] is None
                    else (query.get("resumable") or ["0"])[0] in ("1", "true", "yes")
                ),
            ),
            ("GET", ("provider", "models")): lambda: svc.provider_models(
                force=(query.get("force") or ["0"])[0] in ("1", "true", "yes")
            ),
            ("POST", ("provider", "probe")): lambda: svc.provider_probe(self._json_body()),
        }
        simple = routes.get((method, tuple(parts)))
        if simple is not None:
            return simple

        length = len(parts)
        if length == 2 and parts[0] == "stores" and method == "DELETE":
            return lambda: svc.remove_store(parts[1])
        if length == 3 and parts[0] == "stores" and parts[2] == "collections" and method == "GET":
            # 路径里的 {id} 优先：之前只读 ?store=，导致多仓库时永远列默认仓库的合集。
            selector = parts[1] or self._store_param(None, query)
            return lambda: svc.list_collections(selector)
        if length == 2 and parts[0] == "stores" and method == "POST":
            body = self._json_body() if parts[1] in ("inspect", "create", "join", "relocate") else {}
            if parts[1] == "inspect":
                return lambda: svc.inspect_store(body.get("path"))
            if parts[1] == "create":
                return lambda: svc.create_store(
                    body.get("path"),
                    name=body.get("name"),
                    collections=body.get("collections"),
                )
            if parts[1] == "join":
                return lambda: svc.join_store(body.get("path"))
            if parts[1] == "relocate":
                return lambda: svc.relocate_store(
                    body.get("store_id")
                    or body.get("id")
                    or self._store_param(body, query),
                    body.get("path"),
                )

        if length == 1 and parts[0] == "collections" and method == "POST":
            body = self._json_body()
            store_sel = self._store_param(body, query)
            return lambda: svc.create_collection(
                store_sel, body.get("name"), body.get("description") or ""
            )
        if length == 2 and parts[0] == "collections" and method == "PATCH":
            body = self._json_body()
            store_sel = self._store_param(body, query)
            return lambda: svc.patch_collection(parts[1], store_sel, body)
        if length == 2 and parts[0] == "collections" and method == "DELETE":
            # 挪进回收站而不是真删：误删的资料库还能「加入仓库」救回来。
            return lambda: svc.remove_collection(
                parts[1], self._store_param(None, query)
            )

        if length == 3 and parts[0] == "collections":
            cid, tail = parts[1], parts[2]
            if tail == "upload" and method == "POST":
                filename = self._header_text("x-kb-filename")
                data = self._read_body()
                return lambda: svc.upload(
                    cid, filename, data, store_selector=self._store_param(None, query)
                )
            if tail == "docs" and method == "GET":
                return lambda: svc.list_docs(
                    self._store_param(None, query), cid
                )
            if tail == "notes" and method == "GET":
                return lambda: svc.list_notes(
                    note_type=(query.get("type") or [None])[0],
                    q=(query.get("q") or [None])[0],
                    tag=(query.get("tag") or [None])[0],
                    limit=self._int_param(query.get("limit")) or 100,
                    offset=self._int_param(query.get("offset")) or 0,
                    status=(query.get("status") or [None])[0],
                    include_inactive=(
                        (query.get("include_superseded") or query.get("include_inactive") or ["0"])[0]
                    )
                    in ("1", "true", "yes"),
                )
            if tail == "notes" and method == "POST":
                body = self._json_body()
                return lambda: svc.create_note(
                    body.get("title"),
                    body=body.get("body") or "",
                    note_type=body.get("type"),
                    tags=body.get("tags"),
                    sources=body.get("sources"),
                    status=body.get("status"),
                    dedupe_key=body.get("dedupe_key"),
                )
            if tail == "lines" and method == "GET":
                return lambda: svc.list_lines(
                    self._store_param(None, query), cid
                )
            if tail == "lines" and method == "POST":
                body = self._json_body()
                store_sel = self._store_param(body, query)
                return lambda: svc.create_line(
                    store_sel,
                    cid,
                    body.get("title"),
                    goal=body.get("goal") or "",
                    status=body.get("status"),
                    line_id=body.get("line_id"),
                )
            if tail == "search" and method == "GET":
                params = self._search_params(query)
                store_sel = params.pop("store")
                search_q = params.pop("q")
                return lambda: svc.search(store_sel, cid, search_q, **params)
            if tail == "outline" and method == "GET":
                return lambda: svc.outline(
                    self._store_param(None, query),
                    cid,
                    (query.get("doc") or [None])[0],
                )
            if tail == "catalogue" and method == "GET":
                return lambda: svc.catalogue_read(
                    self._store_param(None, query),
                    cid,
                    (query.get("file") or [None])[0],
                )
            if tail == "catalogue" and method == "POST":
                return lambda: svc.catalogue_rebuild(
                    self._store_param(None, query), cid
                )
            if tail == "anchors" and method == "GET":
                return lambda: svc.anchors(
                    self._store_param(None, query),
                    cid,
                    doc_id=(query.get("doc_id") or [None])[0],
                    q=(query.get("q") or [None])[0],
                )
            if tail == "attach-pdf" and method == "POST":
                # 老语料补关联：把已有 md 指到仓库外的原始 PDF（默认不复制）。
                body = self._json_body()
                return lambda: svc.attach_pdf(
                    body.get("doc_id"),
                    self._store_param(body, query),
                    cid,
                    path=body.get("path"),
                    copy=bool(body.get("copy")),
                    page_offset=body.get("page_offset"),
                    book_pages=body.get("book_pages"),
                    slug=body.get("slug"),
                    book_to_pdf=body.get("book_to_pdf"),
                )

        if length == 2 and method == "GET" and parts[0] == "docs":
            page = self._int_param(query.get("page"))
            pages = self._int_param(query.get("pages"))
            return lambda: svc.get_doc(
                parts[1],
                self._store_param(None, query),
                (query.get("collection") or [None])[0],
                page=page,
                pages=pages,
            )

        # ---- PDF / 页图 / catalogue / 存储 ---------------------------------
        if length == 3 and parts[0] == "docs" and method == "GET":
            doc_id, tail = parts[1], parts[2]
            store_sel = self._store_param(None, query)
            col_sel = (query.get("collection") or [None])[0]
            if tail == "pdf":
                return lambda: svc.doc_pdf(doc_id, store_sel, col_sel)
            if tail == "pdfinfo":
                return lambda: svc.doc_pdf_info(
                    doc_id,
                    store_sel,
                    col_sel,
                    page=self._int_param(query.get("page")),
                    pdf_page=self._int_param(query.get("pdf_page")),
                )
            if tail == "page.png":
                return lambda: svc.doc_page_png(
                    doc_id,
                    store_sel,
                    col_sel,
                    number=self._int_param(query.get("n")) or 1,
                    dpi=self._int_param(query.get("dpi")) or 150,
                )

        if length == 2 and parts[0] == "open-external" and method == "POST":
            body = self._json_body()
            return lambda: svc.open_external(
                body.get("doc_id"),
                self._store_param(body, query),
                body.get("collection"),
                page=self._int_param_text(body.get("page")),
                app=body.get("app") or "skim",
            )

        if length == 1 and parts[0] == "storage" and method == "GET":
            return lambda: svc.storage_usage(self._store_param(None, query))
        if length == 2 and parts[0] == "storage" and parts[1] == "prune" and method == "POST":
            body = self._json_body()
            return lambda: svc.storage_prune(
                self._store_param(body, query),
                keep_ocr=bool(body.get("keep_ocr")),
                max_bytes=self._int_param_text(body.get("max_bytes")),
                dry_run=bool(body.get("dry_run")),
                empty_trash=bool(body.get("empty_trash")),
            )

        if length == 1 and parts[0] == "anchors" and method == "GET":
            return lambda: svc.anchors(
                self._store_param(None, query),
                (query.get("collection") or [None])[0],
                doc_id=(query.get("doc_id") or [None])[0],
                q=(query.get("q") or [None])[0],
            )
        if length == 2 and method == "DELETE" and parts[0] == "docs":
            return lambda: svc.delete_doc(
                parts[1],
                self._store_param(None, query),
                (query.get("collection") or [None])[0],
                rebuild_catalogue=(query.get("rebuild_catalogue") or ["0"])[0]
                in ("1", "true", "yes"),
            )
        if length == 3 and parts[0] == "docs" and parts[2] == "ocr" and method == "POST":
            body = self._json_body() if self._has_body() else {}
            return lambda: svc.start_ocr(
                parts[1],
                self._store_param(body, query),
                body.get("collection") or (query.get("collection") or [None])[0],
                force=bool(body.get("force")),
            )
        if length == 3 and parts[0] == "docs" and parts[2] == "annotations" and method == "GET":
            return lambda: svc.doc_annotations(
                parts[1],
                self._store_param(None, query),
                (query.get("collection") or [None])[0],
                pdf_page=(query.get("pdf_page") or [None])[0],
                book_page=(query.get("book_page") or [None])[0],
            )
        if length == 2 and parts[0] == "ocr" and parts[1] == "aux-audit" and method == "GET":
            return lambda: svc.aux_audit(
                self._store_param(None, query),
                (query.get("collection") or [None])[0],
            )
        if length == 2 and parts[0] == "ocr" and parts[1] == "aux-cleanup" and method == "POST":
            body = self._json_body() if self._has_body() else {}
            return lambda: svc.aux_cleanup(
                self._store_param(body, query),
                body.get("collection") or (query.get("collection") or [None])[0],
            )
        if length == 1 and parts[0] == "notes" and method == "GET":
            return lambda: svc.list_notes(
                note_type=(query.get("type") or [None])[0],
                q=(query.get("q") or [None])[0],
                tag=(query.get("tag") or [None])[0],
                limit=self._int_param(query.get("limit")) or 100,
                offset=self._int_param(query.get("offset")) or 0,
                status=(query.get("status") or [None])[0],
                include_inactive=(
                    (query.get("include_superseded") or query.get("include_inactive") or ["0"])[0]
                )
                in ("1", "true", "yes"),
            )
        if length == 1 and parts[0] == "notes" and method == "POST":
            body = self._json_body()
            return lambda: svc.create_note(
                body.get("title"),
                body=body.get("body") or "",
                note_type=body.get("type"),
                tags=body.get("tags"),
                sources=body.get("sources"),
                status=body.get("status"),
                dedupe_key=body.get("dedupe_key"),
            )
        if length == 2 and parts[0] == "notes" and parts[1] == "search" and method == "GET":
            return lambda: svc.global_notes.search(
                (query.get("q") or [""])[0],
                k=self._int_param(query.get("k")) or 6,
                mode=(query.get("mode") or ["hybrid"])[0],
                debug=(query.get("debug") or ["0"])[0] in ("1", "true", "yes"),
                include_inactive=(
                    (query.get("include_superseded") or query.get("include_inactive") or ["0"])[0]
                )
                in ("1", "true", "yes"),
                status=(query.get("status") or [None])[0],
                expand_links=(query.get("expand_links") or ["0"])[0]
                in ("1", "true", "yes"),
            )
        if length == 2 and parts[0] == "notes" and parts[1] == "reset" and method == "POST":
            body = self._json_body() if self._has_body() else {}
            return lambda: svc.reset_notes(move_files=bool(body.get("move_files", True)))
        if length == 2 and parts[0] == "notes" and parts[1] == "rebuild" and method == "POST":
            body = self._json_body() if self._has_body() else {}
            return lambda: svc.rebuild_notes(vectors=bool(body.get("vectors", True)))
        if length == 2 and parts[0] == "notes" and parts[1] == "trash" and method == "GET":
            return lambda: svc.list_trash(
                limit=self._int_param(query.get("limit")) or 100
            )
        if length == 2 and parts[0] == "notes" and parts[1] == "import" and method == "POST":
            body = self._json_body()
            return lambda: svc.import_notes(
                body.get("path"), dry_run=bool(body.get("dry_run", True))
            )
        if length == 2 and parts[0] == "notes" and parts[1] == "resolve" and method == "GET":
            return lambda: svc.resolve_note_ref(
                (query.get("ref") or query.get("slug") or [""])[0]
            )
        if length == 2 and parts[0] == "notes" and parts[1] == "by-source" and method == "GET":
            return lambda: svc.notes_for_source(
                (query.get("slug") or [""])[0],
                page=self._int_param(query.get("page")),
                limit=self._int_param(query.get("limit")) or 50,
            )
        if length == 3 and parts[0] == "notes" and parts[1] == "by-slug" and method == "GET":
            return lambda: svc.get_note_by_slug(parts[2])
        if length == 4 and parts[0] == "notes" and parts[1] == "trash" and parts[3] == "restore" and method == "POST":
            return lambda: svc.restore_note(parts[2])
        if length == 3 and parts[0] == "notes" and parts[2] == "links" and method == "GET":
            return lambda: svc.note_links(parts[1])
        if length == 2 and parts[0] == "claims" and parts[1] == "contradictions" and method == "GET":
            return lambda: svc.contradictions(
                domain=(query.get("domain") or [None])[0],
                limit=self._int_param(query.get("limit")) or 50,
            )
        if length == 2 and parts[0] == "claims" and parts[1] == "coverage" and method == "GET":
            return lambda: svc.claim_coverage(
                domain=(query.get("domain") or [None])[0]
            )
        if length == 2 and parts[0] == "claims" and method == "GET":
            return lambda: svc.get_claim(parts[1])
        if length == 1 and parts[0] == "claims" and method == "GET":
            return lambda: svc.list_claims(
                domain=(query.get("domain") or [None])[0],
                slot=(query.get("slot") or [None])[0],
                status=(query.get("status") or [None])[0],
                q=(query.get("q") or [None])[0],
                note_id=(query.get("note_id") or [None])[0],
                limit=self._int_param(query.get("limit")) or 50,
            )
        if length == 2 and method == "GET" and parts[0] == "notes":
            return lambda: svc.get_note(parts[1])
        if length == 2 and method == "PATCH" and parts[0] == "notes":
            body = self._json_body()
            return lambda: svc.patch_note(
                parts[1],
                body=body.get("body"),
                base_rev=body.get("base_rev"),
                title=body.get("title"),
                tags=body.get("tags"),
                note_type=body.get("type"),
                sources=body.get("sources"),
                status=body.get("status"),
            )
        if length == 2 and method == "DELETE" and parts[0] == "notes":
            body = self._json_body() if self._has_body() else {}
            return lambda: svc.delete_note(parts[1], base_rev=body.get("base_rev"))
        if length == 2 and method == "GET" and parts[0] == "lines":
            return lambda: svc.get_line(
                parts[1],
                self._store_param(None, query),
                (query.get("collection") or [None])[0],
            )
        if length == 2 and method == "PATCH" and parts[0] == "lines":
            body = self._json_body()
            store_sel = self._store_param(body, query)
            col_sel = body.get("collection") or (query.get("collection") or [None])[0]
            return lambda: svc.patch_line(
                parts[1],
                store_sel,
                col_sel,
                body.get("rev"),
                body.get("patch"),
            )
        if length == 2 and method == "GET" and parts[0] == "chunks":
            return lambda: svc.get_chunk(
                parts[1],
                self._store_param(None, query),
                (query.get("collection") or [None])[0],
            )
        if length == 2 and method == "GET" and parts[0] == "jobs":
            return lambda: svc.get_job(parts[1])

        if length == 2 and parts[0] == "admin" and method == "POST":
            if parts[1] == "reload":
                return lambda: svc.reload()
            if parts[1] == "reindex":
                body = self._json_body()
                return lambda: svc.reindex(
                    body.get("store"),
                    body.get("collection"),
                    body.get("mode") or "full",
                    body.get("docs"),
                )
            if parts[1] == "key":
                return lambda: svc.admin_key(self.headers.get("x-kb-key"))
        if parts and parts[0] == "ocr" and len(parts) >= 2 and parts[1] == "batches":
            mgr = svc.batches
            tail = parts[2:]
            if not tail:
                if method == "GET":
                    raw_active = (query.get("active") or ["0"])[0]
                    raw_all = (query.get("all") or query.get("include_all") or ["0"])[0]
                    active = raw_active in ("1", "true", "yes") and raw_all not in ("1", "true", "yes")
                    return lambda: mgr.list(active=active)
                if method == "POST":
                    body = self._json_body()
                    return lambda: mgr.create(
                        body.get("doc_ids") or [],
                        self._store_param(body, query),
                        body.get("collection") or (query.get("collection") or [None])[0],
                        force=bool(body.get("force")),
                    )
            if len(tail) == 1 and method == "GET":
                return lambda: mgr.get(tail[0])
            if len(tail) == 2:
                batch_id, action = tail
                if action == "cancel" and method == "POST":
                    return lambda: mgr.cancel(batch_id)
                if action == "retry" and method == "POST":
                    body = self._json_body() if self._has_body() else {}
                    return lambda: mgr.retry(batch_id, body.get("doc_ids"), body)
                if action == "restore-src" and method == "POST":
                    return lambda: mgr.restore_src(batch_id)
                if action == "sessions" and method == "POST":
                    body = self._json_body()
                    return lambda: mgr.set_sessions(batch_id, body)
            if len(tail) == 3 and tail[1] == "stage1" and tail[2] == "done" and method == "POST":
                body = self._json_body() if self._has_body() else {}
                return lambda: mgr.stage1_done(tail[0], body)
            if len(tail) == 3 and tail[1] == "stage2" and tail[2] == "reopen" and method == "POST":
                return lambda: mgr.reopen_stage2(tail[0])
            if len(tail) >= 3 and tail[1] == "books":
                batch_id, doc_id = tail[0], tail[2]
                rest = tail[3:]
                if not rest and method == "GET":
                    return lambda: mgr.review(batch_id, doc_id)
                if rest and rest[0] == "review" and method == "GET":
                    try:
                        offset = int((query.get("offset") or ["0"])[0])
                    except ValueError:
                        raise bad_request("offset 必须是整数")
                    raw_limit = (query.get("limit") or [""])[0]
                    limit = None
                    if raw_limit:
                        try:
                            limit = int(raw_limit)
                        except ValueError:
                            raise bad_request("limit 必须是整数")
                    return lambda: mgr.review(batch_id, doc_id, offset=offset, limit=limit)
                if rest and rest[0] == "verify" and method == "GET":
                    return lambda: mgr.verify(batch_id, doc_id)
                if rest and rest[0] == "release" and method == "POST":
                    body = self._json_body() if self._has_body() else {}
                    waived = body.get("waived") or []
                    if not isinstance(waived, list):
                        raise bad_request("waived 必须是 finding id 数组")
                    return lambda: mgr.release(
                        batch_id,
                        doc_id,
                        body.get("reason") or "",
                        [str(x) for x in waived],
                        by=body.get("by") or "local",
                        override=bool(body.get("override")),
                        acknowledge=body.get("acknowledge") or "",
                    )
                if rest and rest[0] == "sample" and method == "GET":
                    raw = (query.get("pages") or [""])[0]
                    pages = []
                    for part in raw.split(","):
                        part = part.strip()
                        if part:
                            try:
                                pages.append(int(part))
                            except ValueError:
                                raise bad_request("pages 必须是逗号分隔的整数")
                    return lambda: mgr.sample(batch_id, doc_id, pages or None)
                if rest and rest[0] == "pages" and len(rest) == 3 and rest[1] == "pdf" and method == "GET":
                    return lambda: mgr.page(batch_id, doc_id, pdf_page=rest[2])
                if rest and rest[0] == "pages" and len(rest) == 2 and method == "GET":
                    return lambda: mgr.page(batch_id, doc_id, rest[1])
                if rest and rest[0] == "fix" and method == "POST":
                    body = self._json_body()
                    return lambda: mgr.fix(batch_id, doc_id, body.get("fixes") or [])
                if rest and rest[0] == "annotations" and method == "POST":
                    body = self._json_body()
                    return lambda: mgr.annotate(
                        batch_id, doc_id, body.get("annotations") or [])
                if rest and rest[0] == "page-map" and method == "POST":
                    body = self._json_body()
                    return lambda: mgr.rebuild_page_map(
                        batch_id, doc_id, body.get("numbering") or "synthetic")
                if rest and rest[0] == "duplicates" and method == "POST":
                    body = self._json_body()
                    return lambda: mgr.duplicates_decision(
                        batch_id, doc_id, body.get("pairs") or [],
                        decision=body.get("decision") or "not_duplicate",
                        reason=body.get("reason") or "",
                        by=body.get("by") or "local")
                if rest and rest[0] == "reassemble" and method == "POST":
                    return lambda: mgr.reassemble(batch_id, doc_id)
                if rest and rest[0] == "archive" and method == "POST":
                    body = self._json_body() if self._has_body() else {}
                    return lambda: mgr.archive(batch_id, doc_id, force=bool(body.get("force")))
                if rest and rest[0] == "park" and method == "POST":
                    body = self._json_body() if self._has_body() else {}
                    return lambda: mgr.park(batch_id, doc_id, body.get("reason") or "")
        if parts == ["shutdown"] and method == "POST":
            return self._shutdown
        if length == 2 and parts[0] == "provider" and parts[1] == "test" and method == "POST":
            return lambda: svc.provider_test()
        if length >= 1 and parts[0] == "learning":
            return self._learning_route(method, parts, query)
        return None

    # ---- 学习图谱 / 训练事件（/learning/*） ---------------------------

    def _learning_route(self, method, parts, query):
        svc = self.server.service
        body = self._json_body() if method in ("POST", "PUT", "PATCH") else {}
        store = self._store_param(body, query)
        rest = list(parts[1:])

        def q(name, default=None):
            values = query.get(name)
            return values[0] if values else default

        def number(name, default=None):
            raw = q(name)
            if raw is None or str(raw).strip() == "":
                return default
            try:
                return int(str(raw).strip())
            except (TypeError, ValueError):
                raise bad_request("%s 必须是整数" % name)

        def body_number(name, default=None):
            value = body.get(name)
            if value is None or value == "":
                return default
            if isinstance(value, bool):
                raise bad_request("%s 必须是数字" % name)
            try:
                return float(value)
            except (TypeError, ValueError):
                raise bad_request("%s 必须是数字" % name)

        def body_int(name):
            value = body.get(name)
            if value is None or value == "":
                return None
            if isinstance(value, bool):
                raise bad_request("%s 必须是整数" % name)
            try:
                return int(value)
            except (TypeError, ValueError):
                raise bad_request("%s 必须是整数" % name)

        def relations():
            values = query.get("relation_types") or []
            out = []
            for value in values:
                out.extend(
                    item.strip() for item in str(value).split(",") if item.strip()
                )
            return out or None

        length = len(rest)

        # Domain
        if length == 1 and rest[0] == "domains":
            if method == "GET":
                return lambda: svc.list_learning_domains(store)
            if method == "POST":
                return lambda: svc.upsert_learning_domain(
                    body.get("title"),
                    store_selector=store,
                    domain_id=body.get("domain_id"),
                    slug=body.get("slug"),
                    parent_id=body.get("parent_id"),
                    metadata=body.get("metadata"),
                )
        if length == 2 and rest[0] == "domains" and method == "GET":
            return lambda: svc.get_learning_domain(rest[1], store)
        if (
            length == 3
            and rest[0] == "domains"
            and rest[2] == "progress"
            and method == "GET"
        ):
            return lambda: svc.get_learning_domain_progress(rest[1], store)

        # Concept / ConceptDomain
        if length == 1 and rest[0] == "concepts":
            if method == "GET":
                return lambda: svc.list_learning_concepts(
                    store, domain_id=q("domain_id")
                )
            if method == "POST":
                return lambda: svc.upsert_learning_concept(
                    body.get("title"),
                    store_selector=store,
                    concept_id=body.get("concept_id"),
                    slug=body.get("slug"),
                    kind=body.get("kind"),
                    domain_ids=body.get("domain_ids"),
                    metadata=body.get("metadata"),
                )
        if length == 2 and rest[0] == "concepts" and method == "GET":
            return lambda: svc.get_learning_concept(rest[1], store)
        if (
            length == 3
            and rest[0] == "concepts"
            and rest[2] == "domains"
            and method == "POST"
        ):
            return lambda: svc.assign_learning_concept_domain(
                rest[1],
                body.get("domain_id"),
                store,
                role=body.get("role") or "member",
            )

        # Edge
        if length == 1 and rest[0] == "edges" and method == "POST":
            return lambda: svc.link_learning_concepts(
                body.get("source_concept_id") or body.get("src"),
                body.get("target_concept_id") or body.get("dst"),
                body.get("relation"),
                store_selector=store,
                edge_id=body.get("edge_id"),
                metadata=body.get("metadata"),
            )

        # Sync policy
        if length == 1 and rest[0] == "policies" and method == "POST":
            return lambda: svc.create_learning_policy(
                body.get("name"),
                body.get("target_scope_type"),
                store_selector=store,
                policy_id=body.get("policy_id"),
                relation=body.get("relation"),
                source_domain_id=body.get("source_domain_id"),
                target_domain_id=body.get("target_domain_id"),
                target_line_id=body.get("target_line_id"),
                weight=body_number("weight", 1.0),
                enabled=body.get("enabled") if "enabled" in body else True,
                metadata=body.get("metadata"),
            )
        if length == 2 and rest[0] == "policies" and method == "GET":
            return lambda: svc.get_learning_policy(rest[1], store)

        # Progress / graph / resume
        if length == 1 and rest[0] == "progress" and method == "GET":
            return lambda: svc.get_learning_progress(
                store,
                concept_id=q("concept_id"),
                scope_type=q("scope_type"),
                domain_id=q("domain_id"),
                line_id=q("line_id"),
            )
        if length == 1 and rest[0] == "graph" and method == "GET":
            return lambda: svc.learning_graph(
                store,
                root_concept_id=q("root_concept_id"),
                domain_id=q("domain_id"),
                depth=number("depth", 1),
                relation_types=relations(),
                direction=q("direction", "both"),
                max_nodes=number("max_nodes", 200),
            )
        if length == 1 and rest[0] == "resume" and method == "GET":
            return lambda: svc.learning_resume(
                store,
                line_id=q("line_id") or q("line"),
                session_id=q("session_id"),
                workspace_id=q("workspace_id"),
            )

        # TrainingEvent
        if length == 1 and rest[0] == "trainings" and method == "POST":
            return lambda: svc.record_learning_training(
                body.get("concept_id"),
                body_number("delta"),
                store_selector=store,
                event_id=body.get("event_id"),
                scope_type=body.get("scope_type") or "shared",
                domain_id=body.get("domain_id"),
                line_id=body.get("line_id"),
                kind=body.get("kind") or "practice",
                session_id=body.get("session_id"),
                workspace_id=body.get("workspace_id"),
                evidence=body.get("evidence"),
                metadata=body.get("metadata"),
                policy_ids=body.get("policy_ids"),
                occurred_at=body.get("occurred_at"),
            )
        if (
            length == 3
            and rest[0] == "trainings"
            and rest[2] == "revert"
            and method == "POST"
        ):
            return lambda: svc.revert_learning_training(
                rest[1],
                body.get("revert_event_id"),
                store_selector=store,
                reason=body.get("reason") or "",
            )
        if length == 1 and rest[0] == "events" and method == "GET":
            return lambda: svc.list_learning_events(
                store,
                line_id=q("line_id") or q("line"),
                concept_id=q("concept_id"),
                limit=number("limit", 20),
            )
        if length == 2 and rest[0] == "events" and method == "GET":
            return lambda: svc.get_learning_event(rest[1], store)

        # LineState
        if length == 2 and rest[0] == "lines" and method == "GET":
            return lambda: svc.get_learning_line_state(rest[1], store)
        if length == 2 and rest[0] == "lines" and method == "PUT":
            return lambda: svc.upsert_learning_line_state(
                rest[1],
                store,
                current_concept_id=body.get("current_concept_id"),
                current_domain_id=body.get("current_domain_id"),
                current_position=body.get("current_position"),
                status=body.get("status"),
                last_active_at=body.get("last_active_at"),
                expected_rev=body_int("expected_rev"),
                session_id=body.get("session_id"),
                workspace_id=body.get("workspace_id"),
            )
        if (
            length == 3
            and rest[0] == "lines"
            and rest[2] == "bind"
            and method == "POST"
        ):
            return lambda: svc.bind_learning_session(
                body.get("session_id"),
                rest[1],
                store,
                workspace_id=body.get("workspace_id"),
            )

        # 旧学习线映射
        if rest == ["legacy", "import"] and method == "POST":
            return lambda: svc.import_learning_legacy(
                body.get("domain_id"),
                store,
                line=body.get("line"),
                items=body.get("items"),
                field=body.get("field") or "topic",
                collection_selector=body.get("collection") or q("collection"),
                line_id=body.get("line_id") or "",
                mastered=bool(body.get("mastered")),
            )
        return None

    def _search_params(self, query):
        try:
            k = int((query.get("k") or ["6"])[0])
        except (TypeError, ValueError):
            raise bad_request("k 必须是整数")
        debug = (query.get("debug") or ["0"])[0]
        return {
            "store": (query.get("store") or [None])[0],
            "q": (query.get("q") or [None])[0],
            "k": k,
            "mode": (query.get("mode") or ["hybrid"])[0],
            "target": (query.get("target") or ["all"])[0],
            "line": (query.get("line") or [None])[0],
            "debug": debug not in ("0", "false", "False", ""),
        }

    def _int_param(self, values):
        """可选的整数查询参数；空值给 None，非整数直接 400。"""
        if not values:
            return None
        raw = values[0]
        if raw is None or str(raw).strip() == "":
            return None
        try:
            return int(str(raw).strip())
        except (TypeError, ValueError):
            raise bad_request("page / pages 必须是整数")

    def _int_param_text(self, value):
        """同 _int_param，但接受请求体里的裸值（int 或字符串）。"""
        if value is None:
            return None
        if isinstance(value, bool):
            return None
        if isinstance(value, int):
            return value
        text = str(value).strip()
        if text == "":
            return None
        try:
            return int(text)
        except ValueError:
            raise bad_request("page / pages 必须是整数")

    def _has_body(self):
        length = self._content_length()
        if length is not None and length > 0:
            return True
        return (self.headers.get("Transfer-Encoding") or "").lower() == "chunked"

    def _shutdown(self):
        data = self.server.service.shutdown()
        self.server.request_shutdown()
        return data
