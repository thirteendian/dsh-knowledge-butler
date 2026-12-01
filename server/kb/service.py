"""业务编排：store/collection 解析、锁、各 HTTP 端点对应的操作。

单写者：所有写路径都在 per-collection 锁内串行；读路径（search/docs）不加写锁。
"""

import hashlib
import glob
import json
import os
import shutil
import subprocess
import threading
import time
from urllib.parse import quote

from . import (
    chunking,
    global_notes as global_notes_mod,
    ingest,
    jobs as jobs_mod,
    learning_store as learning_store_mod,
    lines as lines_mod,
    search as search_mod,
    store as store_mod,
    util,
)
from . import embed as embed_mod
from .errors import (
    KBError,
    bad_request,
    conflict,
    invalid_collection,
    invalid_store,
    internal,
    missing_credentials,
    not_found,
    path_escape,
)
from .registry import Registry

SERVICE_NAME = "knowledge-butler"

# 删除一份资料时跟着一起删掉的目录。这些是「这本书自己的产物」。
# catalogue/ 这类由索引生成的目录刻意不在里面：删一本书不该把生成文件也删掉
# （重建 catalogue 会重写它们，见 catalogue.rebuild）。
_DOC_OWNED_DIRS = ("sources", "extracted", "originals", "notes")


def _content_disposition(name):
    """RFC 5987 下载头：ASCII fallback + UTF-8 百分号编码的中文文件名。"""
    raw = os.path.basename(str(name or "").strip()) or "document.pdf"
    fallback = "".join(
        ch if 32 <= ord(ch) < 127 and ch not in '"\\' else "_" for ch in raw
    ) or "document.pdf"
    return 'inline; filename="%s"; filename*=UTF-8\'\'%s' % (
        fallback,
        quote(raw, safe=""),
    )


def _compute_build_id(plugin_root):
    """插件代码指纹：升级后宿主据此重启旧 daemon。"""
    server_dir = os.path.join(plugin_root, "server")
    paths = [
        os.path.join(server_dir, "butlerd.py"),
        os.path.join(server_dir, "mcp_server.py"),
    ]
    paths += glob.glob(os.path.join(server_dir, "kb", "*.py"))
    paths += glob.glob(os.path.join(server_dir, "ocr", "*.py"))
    digest = hashlib.sha1()
    for path in sorted(paths):
        try:
            st = os.stat(path)
        except OSError:
            continue
        rel = os.path.relpath(path, plugin_root)
        digest.update(rel.encode("utf-8"))
        digest.update(b"\0")
        digest.update(str(int(st.st_mtime)).encode("ascii"))
        digest.update(b"\0")
        digest.update(str(st.st_size).encode("ascii"))
    return digest.hexdigest()[:16]

# 正文接口的截断上限（plan §7.3）
BODY_LIMIT = 12000


_FRONTMATTER_KEYS = (
    "book",
    "author",
    "year",
    "slug",
    "source_pdf",
    "pdf_pages",
    "book_pages",
    "page_offset",
    "numbering",
)


def _fix_ocr_markdown(text, doc, pdf_block):
    """OCR 组稿产出的 frontmatter 是「猜」出来的（书名来自运行页眉），写回前换成
    资料自己的 slug/标题；同时清掉识别噪声里的控制字符（真实语料里出现过 NUL）。"""
    if not text:
        return text
    cleaned = "".join(
        ch for ch in text if ch in "\n\t" or (ord(ch) >= 32 and ord(ch) != 127)
    )
    if not cleaned.startswith("---\n"):
        return cleaned
    end = cleaned.find("\n---", 4)
    if end == -1:
        return cleaned
    head = cleaned[4:end]
    body = cleaned[end + 4 :]
    values = {}
    for line in head.splitlines():
        if ":" not in line:
            continue
        key, _, value = line.partition(":")
        key = key.strip()
        if key in _FRONTMATTER_KEYS:
            values[key] = value.strip()
    # doc.title 在上传时常常就是文件名 slug；这种情况下保留 OCR 运行稿里
    # 识别出的真实书名，避免归档把 "From Partimento..." 改写成
    # "Serebrennikov-PartimentoFugueThoroughbass-2009"。
    doc_slug = str(doc.get("slug") or "")
    doc_title = str(doc.get("title") or "").strip()
    if doc_title and doc_title != doc_slug and doc_title != str(doc.get("doc_id") or ""):
        values["book"] = '"%s"' % doc_title.replace('"', "'")
    elif not values.get("book"):
        values["book"] = '"%s"' % (doc_title or doc_slug).replace('"', "'")
    values["slug"] = '"%s"' % (doc.get("slug") or doc.get("doc_id") or "")
    # source_pdf 必须是原始 PDF：第一次归档后 doc.source_path 已经变成
    # extracted/*.md，二次归档不能再拿它当 source_pdf。
    source = pdf_block.get("rel_path") or pdf_block.get("source_path") or ""
    if not str(source).lower().endswith(".pdf"):
        doc_source = str(doc.get("source_path") or "")
        if doc_source.lower().endswith(".pdf"):
            source = doc_source
    if source:
        values["source_pdf"] = '"%s"' % os.path.basename(source)
    else:
        values.setdefault("source_pdf", '""')
    offset = pdf_block.get("page_offset")
    if offset:
        values["page_offset"] = '"%s"' % str(offset).replace('"', "'")
    book_pages = pdf_block.get("book_pages")
    if isinstance(book_pages, (list, tuple)) and len(book_pages) == 2:
        values["book_pages"] = '"%d-%d"' % (int(book_pages[0]), int(book_pages[1]))
    pages = pdf_block.get("pages")
    if pages:
        values["pdf_pages"] = str(int(pages))
    lines = ["---"]
    for key in _FRONTMATTER_KEYS:
        if key in values and values[key] != "":
            lines.append("%s: %s" % (key, values[key]))
    lines.append("---")
    return "\n".join(lines) + "\n" + body


def _open_in_app(path, page, app):
    """在系统阅读器里打开 PDF 并尽量跳到第 page 页。

    Skim 有 AppleScript 的 `current page`，能精确定位；
    Preview 没有跳页 API，只能打开到第一页（面板里的内嵌阅读器才是主力）。
    """
    path = os.path.abspath(path)
    # 路径只经 osascript 的 argv 传入，绝不拼进 AppleScript 源码：
    # 旧实现只把 `"` 替换成 `\"`，路径里出现 `\"` 就能闭合字符串执行 shell。
    if any(ch in path for ch in ("\x00", "\r", "\n")):
        raise KBError("bad_request", "PDF 路径包含控制字符", {"path": path})
    if app in ("skim", "auto") and os.path.isdir("/Applications/Skim.app"):
        script = (
            "on run argv\n"
            "  set theFile to POSIX file (item 1 of argv)\n"
            '  tell application "Skim"\n'
            "    set theDoc to open theFile\n"
            "    if (count of argv) > 1 then\n"
            "      tell theDoc to set current page to page (item 2 of argv as integer)\n"
            "    end if\n"
            "  end tell\n"
            "end run\n"
        )
        args = ["osascript", "-e", script, "--", path]
        if page:
            args.append(str(int(page)))
        try:
            subprocess.run(
                args,
                check=True,
                capture_output=True,
                timeout=20,
            )
            return {"opened": True, "app": "skim", "page": page}
        except (OSError, subprocess.SubprocessError) as exc:
            detail = str(exc)[:200]
            try:
                subprocess.run(
                    ["open", "-a", "Skim", path],
                    check=True,
                    capture_output=True,
                    timeout=20,
                )
                return {"opened": True, "app": "skim", "page": None, "warning": detail}
            except (OSError, subprocess.SubprocessError):
                raise KBError("internal", "用 Skim 打开失败：%s" % detail, {"path": path})
    try:
        subprocess.run(["open", path], check=True, capture_output=True, timeout=20)
    except (OSError, subprocess.SubprocessError) as exc:
        raise KBError("internal", "打开 PDF 失败：%s" % str(exc)[:200], {"path": path})
    return {
        "opened": True,
        "app": "default",
        "page": None,
        "warning": "系统默认阅读器不支持指定页码；要按页跳转请用面板里的阅读器",
    }


def _ocr_quality(ocr):
    """把 OCR 质检报告压成列表页要的几个数字。

    真库里的结构（``apply_assembled`` 写回）::

        meta.ocr = {
          "run_dir": ..., "pages": 164, "reviewed": True,
          "passed": False, "score": 0.833,
          "qa": {"checks": [{"id": "reference_resolution", "ok": True,
                             "value": 97.6, "detail": "正文引用 42 条，解析 41 条"}, ...],
                 "passed": False, "score": 0.833, "summary": "5/6 项通过",
                 "stats": {"refs": 42, "resolved": 41, "anchors": 40, ...}},
        }

    列表行只需要回答两件事：**正文有多脏**（质检分/通过项）与**能不能按页
    引用**（引用解析率）。整份 QA 报告不进列表响应（一本书几十个 check 太肥）。
    """
    if not isinstance(ocr, dict):
        return None
    qa = ocr.get("qa") if isinstance(ocr.get("qa"), dict) else {}
    checks = qa.get("checks") if isinstance(qa.get("checks"), list) else []
    stats = qa.get("stats") if isinstance(qa.get("stats"), dict) else {}
    citation_rate = None
    for check in checks:
        if isinstance(check, dict) and check.get("id") == "reference_resolution":
            value = check.get("value")
            if isinstance(value, (int, float)):
                citation_rate = float(value)
    refs = stats.get("refs")
    resolved = stats.get("resolved")
    if citation_rate is None and isinstance(refs, (int, float)) and refs:
        if isinstance(resolved, (int, float)):
            citation_rate = round(float(resolved) / float(refs) * 100.0, 2)
    ok_checks = sum(1 for check in checks if isinstance(check, dict) and check.get("ok"))
    anchors = stats.get("anchors")
    return {
        "score": ocr.get("score"),
        "passed": ocr.get("passed") if ocr.get("passed") is not None else None,
        "reviewed": bool(ocr.get("reviewed")),
        "pages": ocr.get("pages"),
        # checks 是「有几项质检、过了几项」；没跑质检时两者都是 None。
        "checks": len(checks) or None,
        "checks_ok": ok_checks if checks else None,
        "citation_rate": citation_rate,
        "refs": refs if isinstance(refs, (int, float)) else None,
        "resolved": resolved if isinstance(resolved, (int, float)) else None,
        "anchors": anchors if isinstance(anchors, (int, float)) else None,
        "summary": qa.get("summary"),
    }


def _load_ocr_module():
    try:
        from server import ocr  # noqa: F401  (与 butlerd 的 sys.path 对齐)

        return ocr
    except ImportError:
        pass
    try:
        import ocr as ocr_mod  # noqa: F401

        return ocr_mod
    except ImportError as exc:
        raise KBError(
            "internal",
            "OCR 模块不可用：%s" % str(exc)[:160],
            {"hint": "确认 server/ocr/ 已就位"},
        )


def _ocr_run_dir(col, doc_id, pdf_sha=None):
    """OCR 工作目录。

    同一份 PDF（sha256 相同）已经有跑过的目录时就复用它：页缓存、plan、page_map
    都在里面，重跑只需要重新组装 + 重新索引（秒级），不用再识别 160 多页。
    """
    base = os.path.join(col.path, ".kb-butler", "ocr", "runs")
    if pdf_sha:
        try:
            names = sorted(os.listdir(base), reverse=True)
        except OSError:
            names = []
        for name in names:
            if not name.startswith(doc_id + "-"):
                continue
            plan_path = os.path.join(base, name, "plan.json")
            try:
                with open(plan_path, encoding="utf-8") as handle:
                    plan = json.load(handle)
            except (OSError, ValueError):
                continue
            if plan.get("pdf_sha256") == pdf_sha:
                return os.path.join(base, name)
    return os.path.join(base, "%s-%s" % (doc_id, time.strftime("%Y%m%d%H%M%S")))


def slice_pages(text, page, pages=1):
    """按 〔p.N〕 标记切出连续几页；返回 (正文, 是否命中, 可用页号列表)。

    资料正文里的页标记是摄入时统一规范化过的，这里只读不写。
    找不到目标页时返回空串并把可用页号带出去，让面板能提示。
    """
    matches = list(chunking.PAGE_RE.finditer(text or ""))
    if not matches:
        return "", False, []
    starts = {}
    for match in matches:
        number = int(match.group(1))
        starts.setdefault(number, match.start())
    wanted = max(1, int(pages or 1))
    if page not in starts:
        return "", False, sorted(starts)
    begin = starts[page]
    # 页标可能不连续（跨页扫描只标左页、文章跳页）。不能只找 page+1；
    # 否则 page+1 缺号时会把整本剩余正文都当成这一页返回。
    last = page + wanted - 1
    end = len(text)
    for number in sorted(starts):
        if number > last:
            end = starts[number]
            break
    return text[begin:end].strip(), True, sorted(starts)
EMBED_KEYS = ("provider", "base_url", "model", "dim", "batch", "concurrency")
RERANK_KEYS = ("provider", "base_url", "model", "enabled")

_TRUE_WORDS = ("true", "1", "yes", "on")
_FALSE_WORDS = ("false", "0", "no", "off")


def _strict_bool(value, field="enabled"):
    """写入路径的布尔校验：只收 bool / 明确写法 / 0-1。

    不能让 ``bool("false")`` 这类隐式转换进配置——否则用户明确关掉的
    rerank 会在下一次检索时被当成开启。
    """
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        text = value.strip().lower()
        if text in _TRUE_WORDS:
            return True
        if text in _FALSE_WORDS:
            return False
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    raise bad_request("%s 必须是布尔值（true/false）" % field, {"value": value})


def _now():
    return util.now_iso()


class Service:
    def __init__(self, runtime_dir, plugin_root=None):
        self.runtime_dir = runtime_dir
        self.plugin_root = plugin_root or os.path.dirname(
            os.path.dirname(os.path.abspath(__file__))
        )
        self.build_id = _compute_build_id(self.plugin_root)
        util.ensure_dir(runtime_dir, 0o700)
        self.start_time = time.time()
        self.registry = Registry(runtime_dir)
        self._stop_event = threading.Event()
        self.provider = embed_mod.Provider(
            api_key=os.environ.get("SILICONFLOW_API_KEY"),
            stop_event=self._stop_event,
        )
        # 任务落盘：daemon 重启后能把 running/queued 标成 interrupted 并给出续跑入口。
        self.jobs = jobs_mod.JobManager(os.path.join(runtime_dir, "jobs"))
        # 笔记是跨 store 的独立子系统：不放在任何 store/collection 下。
        self.global_notes = global_notes_mod.GlobalNotes(
            runtime_dir, provider=self.provider
        )
        self.global_notes.ensure()
        self._normalize_global_notes_rerank()
        from . import batches as batches_mod

        self.batches = batches_mod.BatchManager(self)
        try:
            resumed = self.jobs.load_pending()
            if resumed:
                print(f"[kb] 载入未完成任务 {len(resumed)} 条（已标记 interrupted，可续跑）", flush=True)
        except Exception as exc:  # noqa: BLE001 - 坏了不能拖垮启动
            print(f"[kb] 载入任务状态失败：{exc}", flush=True)
        self._lock = threading.RLock()
        self._stores = {}
        self._learning_stores = {}
        self._collections = {}
        self._store_errors = {}
        self._shutting_down = False
        self._validate_registry()
        try:
            global_notes_mod.drop_legacy_notes(
                list(self._stores.values()), log=lambda msg: print("[kb] " + msg, flush=True)
            )
        except Exception as exc:  # noqa: BLE001 - 旧测试笔记清不掉不能拖垮启动
            print("[kb] drop legacy notes failed: %s" % exc, flush=True)

    # ---- 启动校验 ---------------------------------------------------

    def _validate_registry(self):
        for entry in self.registry.stores():
            try:
                self._load_store(entry)
            except Exception as exc:  # noqa: BLE001 - 单个仓库坏了不能拖垮 daemon
                self._store_errors[entry["store_id"]] = getattr(
                    exc, "message", str(exc)
                )

    # ---- key / provider --------------------------------------------

    def apply_key(self, key):
        """只保留在内存；绝不落盘、不进日志。"""
        if isinstance(key, str) and key.strip():
            self.provider.set_key(key.strip())

    @property
    def has_key(self):
        return self.provider.has_key

    def provider_models(self, force=False):
        return self.provider.models(force=force)

    def provider_test(self):
        return self.provider.test()

    def provider_probe(self, body=None):
        body = body or {}
        embedding = body.get("embedding")
        rerank = body.get("rerank")
        for label, value in (("embedding", embedding), ("rerank", rerank)):
            if value is not None and (not isinstance(value, str) or not value.strip()):
                raise bad_request("%s 必须是非空字符串" % label)
        return self.provider.probe(
            embedding_model=embedding if isinstance(embedding, str) else None,
            rerank_model=rerank if isinstance(rerank, str) else None,
        )

    def admin_key(self, header_key=None):
        self.apply_key(header_key)
        if not self.provider.has_key:
            raise missing_credentials(
                "未配置 SILICONFLOW_API_KEY，无法启用向量检索",
                {"env": "SILICONFLOW_API_KEY"},
            )
        return {"has_key": True}

    # ---- health -----------------------------------------------------

    def health(self, pid=None):
        degraded = []
        stores = []
        for entry in self.registry.stores():
            exists = os.path.isdir(entry["path"])
            item = {
                "store_id": entry["store_id"],
                "name": entry.get("name") or entry["store_id"],
                "path": entry["path"],
                "exists": exists,
                "is_default": entry["store_id"] == self.registry.default_store,
            }
            # host 的「全部资料库」范围要靠这里拿到 collection 列表；只给
            # collections_count 时 host 拿不到 id，默认范围会退化成空集合。
            collections = []
            if exists:
                try:
                    store = self._load_store(entry)
                    collections = [
                        {
                            "collection_id": col.collection_id,
                            "id": col.collection_id,
                            "name": col.name,
                            "description": col.description,
                        }
                        for col in store.collections()
                    ]
                except Exception:  # noqa: BLE001 - 单个仓库读坏不应让 /health 失败
                    collections = []
            item["collections"] = collections
            item["collections_count"] = len(collections)
            stores.append(item)
            if not exists:
                degraded.append("store_missing")
        if not self.provider.has_key:
            degraded.append("no-embedding")
        if self.registry.data.get("invalid"):
            degraded.append("invalid_registry")
        default_store = self.registry.default_store
        if default_store is None and stores:
            degraded.append("no-default-store")
        state = "degraded" if degraded else "ready"
        return {
            "version": util.APP_VERSION,
            "build_id": self.build_id,
            "pid": pid or os.getpid(),
            "uptime_s": int(time.time() - self.start_time),
            "runtime_dir": self.runtime_dir,
            "default_store": default_store,
            "has_key": self.provider.has_key,
            "daemon_state": state,
            "degraded": degraded,
            "stores": stores,
        }

    # ---- store ------------------------------------------------------

    def _load_store(self, entry):
        store_id = entry["store_id"]
        cached = self._stores.get(store_id)
        target = os.path.realpath(entry["path"])
        if cached is not None and os.path.realpath(cached.path) == target:
            cached.reload_meta()
            return cached
        try:
            loaded = store_mod.Store.open(entry["path"])
        except Exception as exc:
            self._store_errors[store_id] = getattr(exc, "message", str(exc))
            raise
        if loaded.store_id != store_id:
            raise invalid_store(
                "仓库的 store_id 与注册信息不一致，拒绝打开",
                {"registered": store_id, "found": loaded.store_id},
            )
        with self._lock:
            self._stores[store_id] = loaded
            self._store_errors.pop(store_id, None)
        return loaded

    def resolve_store(self, selector=None):
        if selector in (None, ""):
            store_id = self.registry.default_store
            if not store_id:
                raise invalid_store(
                    "尚未注册任何仓库，请先创建或加入仓库",
                    {"hint": "POST /stores/create"},
                )
            entry = self.registry.find(store_id)
            if entry is None:
                raise invalid_store(
                    "默认仓库不在注册表中", {"store_id": store_id}
                )
            return self._load_store(entry)
        if not isinstance(selector, str):
            raise bad_request("store 参数必须是字符串")
        if ".." in selector or "/" in selector or "\\" in selector:
            raise path_escape(
                "store 参数不能包含路径分隔符", {"store": selector}
            )
        entry = self.registry.find(selector)
        if entry is None:
            for item in self.registry.stores():
                if item.get("name") == selector:
                    entry = item
                    break
        if entry is None:
            raise not_found("仓库不存在", {"store": selector})
        return self._load_store(entry)

    def list_stores(self):
        out = []
        default = self.registry.default_store
        for entry in self.registry.stores():
            count = 0
            try:
                store = self._load_store(entry)
                count = len(store.collections())
            except Exception:
                count = 0
            out.append(
                {
                    "store_id": entry["store_id"],
                    "name": entry.get("name") or entry["store_id"],
                    "path": entry["path"],
                    "exists": os.path.isdir(entry["path"]),
                    "is_default": entry["store_id"] == default,
                    "collections_count": count,
                    "last_opened": entry.get("last_opened"),
                }
            )
        return {"stores": out}

    def inspect_store(self, path):
        if not isinstance(path, str) or not path.strip():
            raise bad_request("缺少仓库路径 path")
        return store_mod.inspect_store_path(path)

    def create_store(self, path, name=None, collections=None):
        if not isinstance(path, str) or not path.strip():
            raise bad_request("缺少仓库路径 path")
        self.registry._assert_mutable()
        existing = self.registry.find_by_path(os.path.expanduser(path))
        if existing is not None:
            raise invalid_store(
                "该目录已在注册表中", {"path": existing["path"], "store_id": existing["store_id"]}
            )
        store, created = store_mod.create_store(path, name=name, collections=collections)
        self.registry.register(store.store_id, store.name, store.path, touch=True)
        self.registry.touch(store.store_id)
        with self._lock:
            self._stores[store.store_id] = store
        data = self._store_payload(store)
        data["collections"] = [
            {
                "id": col.collection_id,
                "name": col.name,
                "description": col.description,
            }
            for col in store.collections()
        ]
        return data

    def join_store(self, path):
        if not isinstance(path, str) or not path.strip():
            raise bad_request("缺少仓库路径 path")
        self.registry._assert_mutable()
        store = store_mod.Store.open(path)
        existing = self.registry.find_by_path(store.path)
        if existing is not None and existing["store_id"] != store.store_id:
            raise invalid_store(
                "该目录注册的是另一个仓库",
                {"path": store.path, "store_id": existing["store_id"]},
            )
        entry = self.registry.register(
            store.store_id, store.name, store.path, touch=True
        )
        with self._lock:
            self._stores[store.store_id] = store
        data = self._store_payload(store)
        data["collections"] = [
            {
                "id": col.collection_id,
                "name": col.name,
                "description": col.description,
            }
            for col in store.collections()
        ]
        return data

    def relocate_store(self, store_id, path):
        """把仓库挪到新位置（或重新指向已经手动挪好的目录）。

        两种情形都支持：
        - 目标目录还不存在 → 直接把整个仓库目录搬过去（跨磁盘也可以）；
        - 目标目录已存在且是同一个仓库 → 只更新登记表里的路径。
        目标目录若已是**别的**仓库，或者是一个非空非仓库目录，一律拒绝，不覆盖数据。
        """
        self.registry._assert_mutable()
        entry = None
        if isinstance(store_id, str) and store_id:
            entry = self.registry.find(store_id)
            if entry is None:
                for item in self.registry.stores():
                    if item.get("name") == store_id:
                        entry = item
                        break
        if entry is None:
            raise not_found("仓库不存在", {"store_id": store_id})
        store_id = entry["store_id"]
        if not isinstance(path, str) or not path.strip():
            raise bad_request("缺少新路径 path")

        current = os.path.abspath(entry.get("path") or "")
        target = util.checked_absolute_path(path, "新路径").rstrip(os.sep) or "/"
        # /var 在 macOS 上是 /private/var 的软链，比较一律用 realpath
        if os.path.realpath(target) == os.path.realpath(current):
            raise bad_request("新路径与当前位置相同")
        if current and (os.path.realpath(target) + os.sep).startswith(os.path.realpath(current) + os.sep):
            raise path_escape("不能把仓库挪进它自己里面", {"path": target})

        moved_files = False
        if not os.path.exists(target):
            parent = os.path.dirname(target)
            try:
                os.makedirs(parent, mode=0o700, exist_ok=True)
                shutil.move(current, target)
                moved_files = True
            except OSError as exc:
                raise invalid_store("无法移动到新位置", {"path": target, "reason": str(exc)}) from exc
        else:
            probe = store_mod.Store.open(target)
            if probe.store_id != store_id:
                raise invalid_store(
                    "目标目录已存在，且不是这个仓库",
                    {"path": target, "expected": store_id, "found": probe.store_id},
                )

        moved = store_mod.Store.open(target)
        if moved.store_id != store_id:
            raise invalid_store(
                "目标目录的 store_id 与要迁移的仓库不一致",
                {"expected": store_id, "found": moved.store_id},
            )
        other = self.registry.find_by_path(moved.path)
        if other is not None and other["store_id"] != store_id:
            raise invalid_store(
                "目标目录已注册为另一个仓库", {"store_id": other["store_id"]}
            )
        updated = self.registry.relocate(store_id, moved.path)
        with self._lock:
            self._stores[store_id] = moved
            stale = [
                key
                for key in self._collections
                if key[0] == store_id
            ]
            for key in stale:
                self._collections.pop(key, None)
        return {
            "store_id": store_id,
            "name": updated.get("name") if updated else moved.name,
            "path": moved.path,
            "moved": moved_files,
        }

    def remove_store(self, store_id):
        self.registry._assert_mutable()
        entry = self.registry.find(store_id)
        if entry is None:
            raise not_found("仓库不存在", {"store_id": store_id})
        self.registry.remove(store_id)
        with self._lock:
            self._stores.pop(store_id, None)
            self._store_errors.pop(store_id, None)
            for key in [k for k in self._collections if k[0] == store_id]:
                self._collections.pop(key, None)
        return {"store_id": store_id}

    def reload(self):
        with self._lock:
            self.registry.load()
            self._stores.clear()
            self._collections.clear()
            self._store_errors.clear()
        self._validate_registry()
        return {
            "default_store": self.registry.default_store,
            "stores": self.list_stores()["stores"],
        }

    def _store_payload(self, store):
        return {
            "store_id": store.store_id,
            "name": store.name,
            "path": store.path,
        }

    # ---- collection 解析 -------------------------------------------

    def _collection_obj(self, store, col):
        key = (store.store_id, col.collection_id)
        self._normalize_collection_flags(col)
        cached = self._collections.get(key)
        if cached is not None and os.path.realpath(cached.path) == os.path.realpath(
            col.path
        ):
            cached.reload()
            self._normalize_collection_flags(cached)
            return cached
        with self._lock:
            self._collections[key] = col
        return col

    @staticmethod
    def _normalize_collection_flags(col):
        """把历史配置里的字符串布尔就地规范化，检索层只看到真正的 bool。"""
        meta = getattr(col, "meta", None)
        if not isinstance(meta, dict):
            return col
        rerank = meta.get("rerank")
        if isinstance(rerank, dict) and "enabled" in rerank:
            rerank["enabled"] = util.coerce_bool(rerank.get("enabled"), True)
        return col

    def _normalize_global_notes_rerank(self):
        """notes.json 的历史 rerank 配置同样按读侧规范化。"""
        rerank = getattr(self.global_notes, "rerank", None)
        if isinstance(rerank, dict) and "enabled" in rerank:
            rerank["enabled"] = util.coerce_bool(rerank.get("enabled"), True)

    def resolve_collection(self, store, selector=None):
        if selector in ("", None):
            col = store.default_collection()
            if col is None:
                raise invalid_collection(
                    "该仓库还没有合集，请先创建",
                    {"store_id": store.store_id},
                )
            return self._collection_obj(store, col)
        col = store.get_collection(selector)
        if col is None:
            raise not_found(
                "collection 不存在",
                {"store_id": store.store_id, "collection": selector},
            )
        return self._collection_obj(store, col)

    def all_collections(self, store):
        return [self._collection_obj(store, col) for col in store.collections()]

    def list_collections(self, store_selector=None):
        store = self.resolve_store(store_selector)
        return {"collections": [col.summary() for col in self.all_collections(store)]}

    def create_collection(self, store_selector, name, description=""):
        store = self.resolve_store(store_selector)
        if not isinstance(name, str) or not name.strip():
            raise bad_request("collection 名称不能为空")
        with store.lock:
            col = store.create_collection(name.strip(), description or "")
        store.audit(
            {
                "tool": "collections.create",
                "collection": col.collection_id,
                "target": col.collection_id,
                "result": "ok",
            }
        )
        col = self._collection_obj(store, col)
        return {
            "collection_id": col.collection_id,
            "name": col.name,
            "description": col.description,
            "store_id": store.store_id,
        }

    def patch_collection(self, collection_id, store_selector, body):
        store = self.resolve_store(store_selector)
        col = store.get_collection(collection_id)
        if col is None:
            raise not_found("collection 不存在", {"collection": collection_id})
        col = self._collection_obj(store, col)
        rebuild_required = False
        with col.lock:
            changed = False
            name = body.get("name")
            if name is not None:
                if not isinstance(name, str) or not name.strip():
                    raise bad_request("collection 名称不能为空")
                new_name = name.strip()
                for other in self.all_collections(store):
                    if other.collection_id != col.collection_id and other.name == new_name:
                        raise invalid_collection(
                            "同名 collection 已存在", {"name": new_name}
                        )
                if new_name != col.name:
                    col.meta["name"] = new_name
                    changed = True
                    self._rename_store_entry(store, col.collection_id, new_name)
            if "description" in body:
                desc = body.get("description") or ""
                if not isinstance(desc, str):
                    raise bad_request("description 必须是字符串")
                if desc != col.description:
                    col.meta["description"] = desc
                    changed = True
            if "embedding" in body and body["embedding"] is not None:
                patch = body["embedding"]
                if not isinstance(patch, dict):
                    raise bad_request("embedding 必须是对象")
                current = dict(col.meta.get("embedding") or {})
                before = (current.get("model"), current.get("dim"))
                for key in patch:
                    if key not in EMBED_KEYS:
                        raise bad_request(
                            "不支持的 embedding 字段", {"field": key}
                        )
                current.update(patch)
                if not isinstance(current.get("model"), str) or not current["model"]:
                    raise bad_request("embedding.model 必须是非空字符串")
                try:
                    dim_value = int(current.get("dim") or 0)
                except (TypeError, ValueError):
                    raise bad_request("embedding.dim 必须是整数")
                model_changed = before[0] != current.get("model")
                if model_changed and "dim" not in patch:
                    # 换了模型却没给维度：向 provider 探一次真实维度，
                    # 免得把不匹配的向量写进索引。没有密钥时这一步会抛
                    # missing_credentials，提示用户先配 key。
                    try:
                        dim_value = self.provider.dim_for(current["model"])
                    except KBError as exc:
                        raise KBError(
                            exc.code,
                            "切换向量模型需要确认维度，但探测失败：%s"
                            % getattr(exc, "message", str(exc)),
                            dict(getattr(exc, "detail", None) or {}, model=current["model"]),
                        )
                if dim_value <= 0:
                    raise bad_request("embedding.dim 必须大于 0")
                current["dim"] = dim_value
                if current.get("base_url") and not str(
                    current["base_url"]
                ).startswith(("http://", "https://")):
                    raise bad_request("embedding.base_url 必须是 http(s) URL")
                col.meta["embedding"] = current
                changed = True
                if before != (current.get("model"), current.get("dim")):
                    rebuild_required = True
            if "rerank" in body and body["rerank"] is not None:
                patch = body["rerank"]
                if not isinstance(patch, dict):
                    raise bad_request("rerank 必须是对象")
                current = dict(col.meta.get("rerank") or {})
                for key in patch:
                    if key not in RERANK_KEYS:
                        raise bad_request("不支持的 rerank 字段", {"field": key})
                for key in ("provider", "model", "base_url"):
                    if (
                        key in patch
                        and patch[key] is not None
                        and not isinstance(patch[key], str)
                    ):
                        raise bad_request("rerank.%s 必须是字符串" % key)
                if "enabled" in patch:
                    patch = dict(patch)
                    patch["enabled"] = _strict_bool(patch["enabled"], "rerank.enabled")
                base_url = str(
                    patch.get("base_url")
                    if "base_url" in patch
                    else (current.get("base_url") or "")
                ).strip()
                if base_url and not base_url.startswith(("http://", "https://")):
                    raise bad_request("rerank.base_url 必须是 http(s) URL")
                current.update(patch)
                col.meta["rerank"] = current
                changed = True
            if changed:
                col.write_meta()
        if rebuild_required:
            col.mark_stale("embedding_changed")
            try:
                with col.db.tx() as conn:
                    conn.execute("DELETE FROM vec")
            except Exception:
                pass
        if changed:
            store.audit(
                {
                    "tool": "collections.update",
                    "collection": col.collection_id,
                    "target": col.collection_id,
                    "result": "ok",
                }
            )
        data = col.summary()
        data["rebuild_required"] = bool(rebuild_required)
        return data

    def _rename_store_entry(self, store, collection_id, name):
        entries = store.meta.get("collections") or []
        for entry in entries:
            if isinstance(entry, dict) and entry.get("id") == collection_id:
                entry["name"] = name
        store.write_meta()

    # ---- docs -------------------------------------------------------

    def _text_layer_info(self, collection, row, meta):
        """这本书的正文是不是「整页扫描图 + 别人那次 OCR 的叠层」。

        老库没有记过这个判定（`meta.text_layer`），所以列表第一次遇到就补算
        一次并写回 meta：开 PDF 只在这个兜底分支发生，之后都命中缓存。
        判定失败一律当作「不是扫描件」——不敢凭空说一本书要重 OCR。
        """
        cached = meta.get("text_layer")
        if isinstance(cached, dict):
            return cached
        if str(row.get("format") or "").lower() != "pdf":
            return {}
        if row.get("status") == "needs_ocr" or isinstance(meta.get("ocr"), dict):
            return {}
        pdf_meta = meta.get("pdf")
        if not isinstance(pdf_meta, dict):
            pdf_meta = {}
        rel = pdf_meta.get("rel_path") or row.get("source_path") or row.get("rel_path") or ""
        if not rel:
            return {}
        try:
            path = util.safe_join(collection.path, rel)
        except Exception:  # noqa: BLE001 - 路径不合法就当没有原件
            return {}
        if not os.path.isfile(path):
            return {}
        try:
            info = ingest.pdf_layer_scan(path)
        except Exception:  # noqa: BLE001 - 判定失败不影响列表
            return {}
        try:
            patched = dict(meta)
            patched["text_layer"] = info
            collection.db.set_doc_meta(row.get("doc_id"), patched)
        except Exception:  # noqa: BLE001 - 写回失败只是下次再算一遍
            pass
        return info

    def list_docs(self, store_selector, collection_selector):
        """资料列表：除了 doc 行本身的字段，还要说清两件「状态」的事。

        1. **正文从哪来**（``text_source``）：PDF 自带文本层 / OCR 识别 / 还没有
           可用正文。以前只回 ``status``，于是「有文本层的 PDF」和「OCR 过的
           PDF」在列表里长得一模一样，"是不是扫描件、要不要 OCR" 全靠猜。
        2. **向量算没算**（``chunks`` / ``vectors`` / ``vector_status``）：新加
           的书通常切块了但没算 embedding，列表却只写「已索引」，用户看不出
           需要补算——补算入口还藏在设置里。按 doc 给出覆盖率，页面才能逐行
           标「需补算」，并在顶上给一个直接补算的按钮。
        """
        store = self.resolve_store(store_selector)
        col = self.resolve_collection(store, collection_selector)
        embedding = col.embedding or {}
        current_model = embedding.get("model")
        dim = embedding.get("dim")
        expected_dim = int(dim) if str(dim or "").isdigit() else None
        try:
            vstats = col.db.doc_vector_stats(
                current_model=current_model, expected_dim=expected_dim
            )
        except Exception:  # noqa: BLE001 - 统计失败不能拖垮列表
            vstats = {}
        docs = []
        missing_docs = 0
        missing_chunks = 0
        mismatch_docs = 0
        for row in col.db.list_docs():
            try:
                meta = json.loads(row.get("meta_json") or "{}")
            except (TypeError, ValueError):
                meta = {}
            if not isinstance(meta, dict):
                meta = {}
            anchors_meta = meta.get("anchors")
            if not isinstance(anchors_meta, (list, tuple)):
                anchors_meta = []
            fmt = str(row.get("format") or "").lower()
            ocr = meta.get("ocr") if isinstance(meta.get("ocr"), dict) else None
            layer = self._text_layer_info(col, row, meta)
            if fmt == "pdf":
                if row.get("status") == "needs_ocr" or not (
                    meta.get("extracted") or ocr
                ):
                    text_source = "none"
                elif ocr:
                    text_source = "ocr"
                elif layer.get("scan"):
                    # 扫描页 + 别人那次 OCR 的叠层：抽得出字，但正文不可信。
                    text_source = "scan_ocr"
                else:
                    text_source = "text_layer"
            else:
                text_source = "file"
            vec = vstats.get(str(row.get("doc_id") or "")) or {}
            # 统计里没有这一行 = 这篇还没有任何 chunk（扫描件、或还没切块）。
            # 明说 no_chunks，别让页面显示 "unknown" 让人以为统计坏了。
            vec_status = vec.get("status") or "no_chunks"
            chunks = int(vec.get("chunks") or 0)
            vectors = int(vec.get("vectors") or 0)
            needs = vec_status in ("empty", "partial")
            if needs and chunks > 0:
                missing_docs += 1
                missing_chunks += max(0, chunks - vectors)
            if vec_status in ("model_mismatch", "dim_mismatch"):
                mismatch_docs += 1
            docs.append(
                {
                    "doc_id": row.get("doc_id"),
                    "kind": row.get("kind"),
                    "slug": row.get("slug"),
                    "title": row.get("title"),
                    "format": row.get("format"),
                    "chars": row.get("chars") or 0,
                    "pages": row.get("pages") or 0,
                    "status": row.get("status"),
                    "line_id": row.get("line_id"),
                    "updated_at": row.get("updated_at"),
                    # 正文来源：file=文本文件 / text_layer=PDF 自带（排版出来的）
                    # 文本层 / scan_ocr=扫描页 + PDF 自带的 OCR 叠层 / ocr=本站
                    # OCR 识别出来的 / none=没有可用正文（需 OCR）。
                    "text_source": text_source,
                    # 扫描件判定（整页图 + 文本层）：页面据此提示「文本层是别家
                    # 的 OCR，建议勾选后重做」，和「需补算」是两件事。
                    "scan_pdf": bool(layer.get("scan")),
                    "ocr": (
                        {
                            "passed": bool(ocr.get("passed")),
                            "score": ocr.get("score"),
                            "reviewed": bool(ocr.get("reviewed")),
                        }
                        if ocr
                        else None
                    ),
                    # 文本质量：OCR 质检分 + 引用解析率（能不能按页引用）。
                    # 没有 OCR 记录（纯文本层 / md）时为 None，页面显示「未质检」。
                    "quality": _ocr_quality(ocr),
                    # 锚点数（meta.anchors）：谱例/页码锚点，引用解析的原料。
                    "anchors": len(anchors_meta) if anchors_meta else 0,
                    # 向量覆盖：chunks 是「应该算多少块」，vectors 是「算了几块」。
                    "chunks": chunks,
                    "vectors": vectors,
                    "vector_status": vec_status,
                    "needs_vectors": bool(needs and chunks > 0),
                }
            )
        return {
            "docs": docs,
            "total": len(docs),
            "embedding": {
                "model": current_model,
                "dim": expected_dim,
                "has_key": self.provider.has_key,
            },
            # 页面顶部的「N 份资料需补算」直接读这里，不用自己再数一遍。
            "vectors": {
                "missing_docs": missing_docs,
                "missing_chunks": missing_chunks,
                "mismatch_docs": mismatch_docs,
                "needs_backfill": bool(missing_docs > 0),
                "needs_rebuild": bool(mismatch_docs > 0),
            },
        }

    def _find_doc(self, store, doc_id, collection_selector=None):
        if collection_selector not in (None, ""):
            col = self.resolve_collection(store, collection_selector)
            row = col.db.doc(doc_id)
            if row is None:
                raise not_found("文档不存在", {"doc_id": doc_id})
            return col, row
        for col in self.all_collections(store):
            row = col.db.doc(doc_id)
            if row is not None:
                return col, row
        raise not_found("文档不存在", {"doc_id": doc_id})

    def get_doc(self, doc_id, store_selector, collection_selector=None, page=None, pages=None):
        store = self.resolve_store(store_selector)
        col, doc = self._find_doc(store, doc_id, collection_selector)
        body, error = ingest.source_body(col, doc)
        data = {
            "doc_id": doc.get("doc_id"),
            "slug": doc.get("slug"),
            "title": doc.get("title"),
            "format": doc.get("format"),
            "chars": doc.get("chars") or 0,
            "pages": doc.get("pages") or 0,
            "status": doc.get("status"),
            "kind": doc.get("kind"),
        }
        if page is None:
            text, truncated = util.truncate(body, BODY_LIMIT)
            data["body"] = text
            data["truncated"] = bool(truncated)
            if error:
                data["error"] = error
            return data

        # 单页取原文：资料视图不再整篇吐给面板，引用/搜索只按页核对。
        wanted_pages = max(1, min(20, int(pages or 1)))
        text, found, available = slice_pages(body, int(page), wanted_pages)
        data["page"] = int(page)
        data["span"] = wanted_pages
        data["page_available"] = bool(found)
        data["body"] = text if found else ""
        data["truncated"] = False
        if error:
            data["error"] = error
        elif not found:
            data["error"] = "page_not_found"
            data["available_pages"] = available[:50]
        return data

    def delete_doc(self, doc_id, store_selector, collection_selector=None,
                   rebuild_catalogue=False):
        """永久删除一份资料：文件就地删掉 + 数据库行级删除。

        删的是这本书自己的产物，不是整个仓库的：``rel_path``（语料书是
        ``sources/*.md``、上传的 PDF 是 ``originals/*.pdf``）、``meta.extracted``、
        ``meta.pdf.rel_path`` 三处引用一起删；**被别的资料共用的原件不删**
        （``attach_pdf(copy=True)`` 按 sha256 复用同一份原件，删一本不能连累另一本）。
        没有回收站：文件删掉即不可恢复。
        """
        store = self.resolve_store(store_selector)
        col, doc = self._find_doc(store, doc_id, collection_selector)
        removed = []
        kept = []
        with col.lock:
            shared = self._referenced_rel_paths(col, doc_id)
            for role, rel in self._doc_file_refs(doc):
                if self._norm_rel(rel) in shared:
                    kept.append({"role": role, "path": rel, "reason": "shared"})
                    continue
                try:
                    path = util.safe_join(col.path, rel)
                except Exception:  # noqa: BLE001 - 非法路径不该挡住删除
                    continue
                if self._delete_file(path):
                    removed.append({"role": role, "path": rel})
            # OCR 工作目录（页图 + 中间产物）跟着资料走，否则会永远留在磁盘上。
            ocr_removed = self._delete_ocr_runs(col, doc_id)
            col.db.delete_doc(doc_id)
            self._catalogue().invalidate_anchors(col)
            catalogue = (
                self._rebuild_catalogue_after_delete(col) if rebuild_catalogue else None
            )
        store.audit(
            {
                "tool": "docs.delete",
                "collection": col.collection_id,
                "target": doc.get("rel_path"),
                "doc_id": doc_id,
                "result": "deleted",
                "files": len(removed),
                "kept_shared": len(kept),
                "ocr_runs": len(ocr_removed),
                "catalogue_rebuilt": bool(catalogue),
            }
        )
        return {
            "doc_id": doc_id,
            "deleted": True,
            "files": removed,
            "shared_files": kept,
            "ocr_runs": ocr_removed,
            "catalogue": catalogue,
        }

    @staticmethod
    def _delete_file(path):
        """删掉一个文件；本来就不在就当删过了（幂等）。"""
        try:
            os.unlink(path)
        except FileNotFoundError:
            return False
        return True

    @staticmethod
    def _norm_rel(value):
        """把 rel_path 归一化成可比较的键（Windows 分隔符与大小写都不敏感）。"""
        if not isinstance(value, str):
            return ""
        text = value.strip()
        if not text:
            return ""
        return os.path.normcase(os.path.normpath(text.replace("\\", "/")))

    def _doc_file_refs(self, doc):
        """doc 行引用到的、属于这本书的仓库内文件：``[(角色, 相对路径)]``。"""
        meta = ingest._doc_meta(doc)
        refs = []
        seen = set()

        def _add(value, role):
            if not isinstance(value, str):
                return
            raw = value.strip()
            if not raw or os.path.isabs(raw):
                return
            if raw.replace("\\", "/").split("/", 1)[0] not in _DOC_OWNED_DIRS:
                return
            key = self._norm_rel(raw)
            if not key or key in seen:
                return
            seen.add(key)
            refs.append((role, raw))

        _add(doc.get("rel_path"), "source")
        _add(meta.get("extracted"), "extracted")
        pdf_meta = meta.get("pdf")
        if isinstance(pdf_meta, dict):
            _add(pdf_meta.get("rel_path"), "pdf")
        return refs

    def _referenced_rel_paths(self, col, doc_id):
        """除 doc_id 之外，同一资料库里其它资料引用到的文件（相对路径集合）。"""
        refs = set()
        for row in col.db.list_docs():
            if row.get("doc_id") == doc_id:
                continue
            meta = ingest._doc_meta(row)
            values = [row.get("rel_path"), meta.get("extracted")]
            pdf_meta = meta.get("pdf")
            if isinstance(pdf_meta, dict):
                values.append(pdf_meta.get("rel_path"))
            for value in values:
                key = self._norm_rel(value)
                if key:
                    refs.add(key)
        return refs

    def _delete_ocr_runs(self, col, doc_id):
        """删掉这份资料的 OCR 工作目录，返回删掉的目录名。"""
        runs = os.path.join(col.path, ".kb-butler", "ocr", "runs")
        try:
            names = sorted(os.listdir(runs))
        except OSError:
            return []
        removed = []
        for name in names:
            if not name.startswith(doc_id + "-"):
                continue
            try:
                shutil.rmtree(os.path.join(runs, name))
            except OSError:
                continue
            removed.append(name)
        return removed

    def _rebuild_catalogue_after_delete(self, col):
        """删完资料重建 catalogue；失败只记录，不回滚已经生效的删除。"""
        try:
            result = self._catalogue().rebuild(col)
        except Exception as exc:  # noqa: BLE001 - 删除已经生效，目录晚点重建也行
            return {"error": "internal", "message": str(exc)[:200]}
        try:
            result["indexed"] = ingest.index_catalogue(col, provider=self.provider)
        except Exception as exc:  # noqa: BLE001 - 总索引进检索失败不影响删除
            result["indexed"] = {"error": "internal", "message": str(exc)[:200]}
        return result

    def remove_collection(self, collection_selector, store_selector=None):
        """永久删除一个资料库：整目录删掉并从登记表摘掉。

        没有回收站：``originals/`` 原件、笔记、索引一起消失，误删只能靠备份。
        「最后一个库不许删」的检查和删除动作必须在一个锁里：否则并发下两个请求
        都能通过检查，最后把库删空（P2-11）。
        """
        store = self.resolve_store(store_selector)
        col = self.resolve_collection(store, collection_selector)
        with store.lock:
            remaining = [
                c for c in store.collections() if c.collection_id != col.collection_id
            ]
            if not remaining:
                raise bad_request(
                    "这是最后一个资料库，不能删除",
                    {"collection": col.collection_id},
                )
            closer = getattr(col, "close", None)
            if callable(closer):
                try:
                    closer()
                except Exception:  # noqa: BLE001 - 关连接失败不该挡住磁盘操作
                    pass
            path = col.path
            if os.path.isdir(path):
                shutil.rmtree(path)
            store.remove_collection_meta_entry(col.collection_id)
            with self._lock:
                for key in [k for k in self._collections if k[0] == store.store_id and k[1] == col.collection_id]:
                    self._collections.pop(key, None)
        store.audit(
            {
                "tool": "collections.remove",
                "collection": col.collection_id,
                "target": col.collection_id,
                "result": "deleted",
            }
        )
        return {
            "collection_id": col.collection_id,
            "removed": path,
            "remaining": [c.collection_id for c in remaining],
        }

    # ---- 上传 -------------------------------------------------------

    def upload(self, collection_selector, filename, data, store_selector=None):
        store = self.resolve_store(store_selector)
        col = self.resolve_collection(store, collection_selector)
        job_id = self.jobs.create("ingest", total=4, message="排队中")
        self.jobs.start(job_id)
        handle = jobs_mod.JobHandle(self.jobs, job_id)
        with col.lock:
            try:
                result = ingest.ingest_upload(
                    col, filename, data, handle=handle, provider=self.provider
                )
            except Exception as exc:
                self.jobs.fail(
                    job_id,
                    getattr(exc, "code", "internal"),
                    getattr(exc, "message", str(exc)),
                    getattr(exc, "detail", None),
                )
                raise
            self._catalogue().invalidate_anchors(col)
        self.jobs.finish(job_id, result)
        result["job_id"] = job_id
        return result

    # ---- notes ------------------------------------------------------

    def list_notes(
        self,
        note_type=None,
        q=None,
        tag=None,
        limit=100,
        offset=0,
        status=None,
        include_inactive=False,
    ):
        notes, total = self.global_notes.list_notes(
            note_type=note_type,
            q=q,
            tag=tag,
            limit=limit,
            offset=offset,
            status=status,
            include_inactive=include_inactive,
        )
        return {
            "notes": notes,
            "total": total,
            "scope": "global",
            "index": self.global_notes.summary(),
        }

    def get_note(self, note_id):
        return self.global_notes.get_note(note_id)

    def get_note_by_slug(self, slug):
        return self.global_notes.get_note_by_slug(slug)

    def create_note(
        self,
        title,
        body="",
        note_type=None,
        tags=None,
        sources=None,
        status=None,
        dedupe_key=None,
    ):
        result = self.global_notes.create_note(
            title,
            body=body,
            note_type=note_type,
            tags=tags,
            sources=sources,
            status=status,
            dedupe_key=dedupe_key,
            provider=self.provider,
        )
        if result.get("duplicate_of"):
            return {
                "note_id": result["note_id"],
                "duplicate_of": True,
                "rev": result["rev"],
            }
        return {
            "note_id": result["note_id"],
            "slug": result["slug"],
            "title": result["title"],
            "rev": result["rev"],
            "status": result.get("status"),
            "sources": result.get("sources") or [],
            "duplicate_of": False,
        }

    def patch_note(
        self,
        note_id,
        body=None,
        base_rev=None,
        title=None,
        tags=None,
        note_type=None,
        sources=None,
        status=None,
    ):
        return self.global_notes.update_note(
            note_id,
            body=body,
            base_rev=base_rev,
            title=title,
            tags=tags,
            note_type=note_type,
            sources=sources,
            status=status,
            provider=self.provider,
        )

    def delete_note(self, note_id, base_rev=None):
        return self.global_notes.delete_note(note_id, base_rev=base_rev)

    def list_trash(self, limit=100):
        return {"items": self.global_notes.list_trash(limit=limit)}

    def restore_note(self, name):
        return self.global_notes.restore_note(name, provider=self.provider)

    def import_notes(self, path, dry_run=True):
        return self.global_notes.import_notes(
            path, dry_run=dry_run, provider=self.provider
        )

    def resolve_note_ref(self, ref):
        try:
            return self.global_notes.resolve_ref(ref)
        except Exception as exc:
            if getattr(exc, "code", "") != "not_found":
                raise
            slug = str(ref or "").strip().strip("[]").split("|", 1)[0].split("#", 1)[0].strip()
            for store in self._stores.values():
                for col in self.all_collections(store):
                    doc = col.db.doc_by_slug(slug)
                    if doc is not None and doc.get("kind") == "source":
                        return {
                            "kind": "source",
                            "doc_id": doc.get("doc_id"),
                            "slug": doc.get("slug"),
                            "title": doc.get("title"),
                            "citation": "[[%s]]" % doc.get("slug"),
                        }
            raise

    def notes_for_source(self, slug, page=None, limit=50):
        return {
            "source": {"slug": slug, "page": page},
            "notes": self.global_notes.notes_for_source(
                slug, page=page, limit=limit
            ),
        }

    def note_links(self, note_id):
        return {
            "note_id": note_id,
            "outgoing": self.global_notes.outgoing(note_id),
            "backlinks": self.global_notes.backlinks(
                self.global_notes.get_note(note_id)["slug"]
            ),
            "related": self.global_notes.related(note_id),
        }

    def list_claims(self, **kwargs):
        return {"claims": self.global_notes.list_claims(**kwargs)}

    def get_claim(self, claim_id):
        return self.global_notes.get_claim(claim_id)

    def contradictions(self, domain=None, limit=50):
        return {"contradictions": self.global_notes.contradictions(domain, limit)}

    def claim_coverage(self, domain=None):
        return self.global_notes.claim_coverage(domain)

    def notes_summary(self):
        return self.global_notes.summary()

    def reset_notes(self, move_files=True):
        return self.global_notes.reset(move_files=move_files)

    def rebuild_notes(self, vectors=True):
        return self.global_notes.rebuild(
            provider=self.provider if vectors else None,
            vectors=bool(vectors),
        )

    # ---- lines ------------------------------------------------------

    def list_lines(self, store_selector, collection_selector):
        store = self.resolve_store(store_selector)
        col = self.resolve_collection(store, collection_selector)
        lines = lines_mod.list_lines(col)
        return {"lines": lines}

    def create_line(
        self,
        store_selector,
        collection_selector,
        title,
        goal="",
        status=None,
        line_id=None,
    ):
        store = self.resolve_store(store_selector)
        col = self.resolve_collection(store, collection_selector)
        with col.lock:
            data = lines_mod.create_line(
                col, title, goal=goal, status=status or "active", line_id=line_id
            )
        return data

    def _find_line(self, store, line_id, collection_selector=None):
        if collection_selector not in (None, ""):
            col = self.resolve_collection(store, collection_selector)
            return col, lines_mod.get_line(col, line_id)
        for col in self.all_collections(store):
            try:
                return col, lines_mod.get_line(col, line_id)
            except Exception as exc:
                if getattr(exc, "code", "") == "not_found":
                    continue
                raise
        raise not_found("学习线不存在", {"line_id": line_id})

    def get_line(self, line_id, store_selector=None, collection_selector=None):
        store = self.resolve_store(store_selector)
        _col, data = self._find_line(store, line_id, collection_selector)
        return data

    def patch_line(
        self, line_id, store_selector, collection_selector, rev, patch
    ):
        store = self.resolve_store(store_selector)
        col, _data = self._find_line(store, line_id, collection_selector)
        with col.lock:
            return lines_mod.patch_line(col, line_id, rev, patch)

    # ---- learning graph / training ---------------------------------

    def _learning_store_for(self, store):
        """单个 store 只保留一个 LearningStore；按 realpath 去重，跨 cwd 同库。"""
        path = os.path.realpath(store.path)
        with self._lock:
            cached = self._learning_stores.get(path)
        if cached is not None:
            return cached
        try:
            created = learning_store_mod.LearningStore(path)
        except KBError:
            raise
        except Exception as exc:  # noqa: BLE001 - 初始化失败要给出可读错误
            raise internal(
                "学习数据库初始化失败：%s" % str(exc)[:200],
                {"store": getattr(store, "store_id", None), "path": path},
            ) from exc
        with self._lock:
            existing = self._learning_stores.get(path)
            if existing is not None:
                return existing
            self._learning_stores[path] = created
            return created

    def learning_store(self, store_selector=None):
        return self._learning_store_for(self.resolve_store(store_selector))

    @staticmethod
    def _learning_find(lookup, *args):
        try:
            return lookup(*args)
        except KBError as exc:
            if exc.code == "not_found":
                return None
            raise

    @staticmethod
    def _learning_replay(existing, label, fields):
        """同一 id/slug 的重复请求必须完全一致；不一致是 conflict，不是静默覆盖。"""
        for key in (
            "title",
            "slug",
            "kind",
            "parent_id",
            "name",
            "relation",
            "source_domain_id",
            "target_scope_type",
            "target_domain_id",
            "target_line_id",
        ):
            if key not in existing:
                continue
            wanted = fields.get(key)
            if wanted is not None and existing.get(key) != wanted:
                raise conflict(
                    "%s已存在但请求内容不同" % label,
                    {"field": key, "existing": existing.get(key), "requested": wanted},
                )
        metadata = fields.get("metadata")
        if metadata is not None and existing.get("metadata") != metadata:
            raise conflict("%s已存在但 metadata 不同" % label, {"field": "metadata"})
        weight = fields.get("weight")
        if weight is not None and float(existing.get("weight", 0)) != float(weight):
            raise conflict("%s已存在但 weight 不同" % label, {"field": "weight"})
        enabled = fields.get("enabled")
        if enabled is not None and bool(existing.get("enabled")) != bool(enabled):
            raise conflict("%s已存在但 enabled 不同" % label, {"field": "enabled"})

    # Domain

    def list_learning_domains(self, store_selector=None):
        store = self.learning_store(store_selector)
        return {"domains": store.list_domains()}

    def get_learning_domain(self, domain_id, store_selector=None):
        return self.learning_store(store_selector).get_domain(domain_id)

    def upsert_learning_domain(
        self,
        title,
        store_selector=None,
        domain_id=None,
        slug=None,
        parent_id=None,
        metadata=None,
    ):
        if not isinstance(title, str) or not title.strip():
            raise bad_request("title 不能为空")
        store = self.learning_store(store_selector)
        target_slug = slug or util.slugify(title)
        fields = {
            "title": title,
            "slug": target_slug,
            "parent_id": parent_id,
            "metadata": metadata,
        }
        existing = None
        if domain_id:
            existing = self._learning_find(store.get_domain, domain_id)
        else:
            for item in store.list_domains():
                if item["slug"] == target_slug:
                    existing = item
                    break
        if existing is not None:
            self._learning_replay(existing, "学习领域", fields)
            data = dict(existing)
            data["idempotent"] = True
            return data
        try:
            data = store.create_domain(
                title,
                domain_id=domain_id,
                slug=target_slug,
                parent_id=parent_id,
                metadata=metadata,
            )
        except KBError as exc:
            # 并发创建：另一个请求已写入同一 id，回读确认后按幂等处理。
            if exc.code != "conflict" or not domain_id:
                raise
            existing = self._learning_find(store.get_domain, domain_id)
            if existing is None:
                raise
            self._learning_replay(existing, "学习领域", fields)
            data = dict(existing)
            data["idempotent"] = True
            return data
        data["idempotent"] = False
        return data

    # Concept / ConceptDomain

    def list_learning_concepts(self, store_selector=None, domain_id=None):
        store = self.learning_store(store_selector)
        return {"concepts": store.list_concepts(domain_id=domain_id)}

    def get_learning_concept(self, concept_id, store_selector=None):
        return self.learning_store(store_selector).get_concept(concept_id)

    def _learning_assign_all(self, store, concept_id, domain_ids):
        return [
            store.assign_domain(concept_id, domain_id) for domain_id in domain_ids
        ]

    def upsert_learning_concept(
        self,
        title,
        store_selector=None,
        concept_id=None,
        slug=None,
        kind=None,
        domain_ids=None,
        metadata=None,
    ):
        if not isinstance(title, str) or not title.strip():
            raise bad_request("title 不能为空")
        domain_ids = list(domain_ids or [])
        if any(not isinstance(item, str) or not item.strip() for item in domain_ids):
            raise bad_request("domain_ids 必须是非空字符串数组")
        store = self.learning_store(store_selector)
        # 先校验所有领域，避免部分写入
        for domain_id in domain_ids:
            store.get_domain(domain_id)
        effective_kind = kind or "concept"
        target_slug = slug or util.slugify(title)
        fields = {
            "title": title,
            "slug": target_slug,
            "kind": kind,
            "metadata": metadata,
        }
        existing = None
        if concept_id:
            existing = self._learning_find(store.get_concept, concept_id)
        else:
            for item in store.list_concepts():
                if item["slug"] == target_slug:
                    existing = item
                    break
        if existing is not None:
            self._learning_replay(existing, "学习知识点", fields)
            concept_id = existing["concept_id"]
            assignments = self._learning_assign_all(store, concept_id, domain_ids)
            data = store.get_concept(concept_id)
            data["assignments"] = assignments
            data["idempotent"] = True
            return data
        try:
            data = store.create_concept(
                title,
                concept_id=concept_id,
                slug=target_slug,
                kind=effective_kind,
                domain_ids=domain_ids,
                metadata=metadata,
            )
        except KBError as exc:
            if exc.code != "conflict" or not concept_id:
                raise
            existing = self._learning_find(store.get_concept, concept_id)
            if existing is None:
                raise
            self._learning_replay(existing, "学习知识点", fields)
            assignments = self._learning_assign_all(store, concept_id, domain_ids)
            data = store.get_concept(concept_id)
            data["assignments"] = assignments
            data["idempotent"] = True
            return data
        data["idempotent"] = False
        return data

    def assign_learning_concept_domain(
        self, concept_id, domain_id, store_selector=None, role="member"
    ):
        store = self.learning_store(store_selector)
        result = store.assign_domain(concept_id, domain_id, role=role)
        result["concept"] = store.get_concept(concept_id)
        return result

    # Edge

    def link_learning_concepts(
        self,
        source_concept_id,
        target_concept_id,
        relation,
        store_selector=None,
        edge_id=None,
        metadata=None,
    ):
        store = self.learning_store(store_selector)
        return store.link_concepts(
            source_concept_id,
            target_concept_id,
            relation,
            metadata=metadata,
            edge_id=edge_id,
        )

    # Sync policy

    def create_learning_policy(
        self,
        name,
        target_scope_type,
        store_selector=None,
        policy_id=None,
        relation=None,
        source_domain_id=None,
        target_domain_id=None,
        target_line_id=None,
        weight=1.0,
        enabled=True,
        metadata=None,
    ):
        store = self.learning_store(store_selector)
        fields = {
            "name": name,
            "relation": relation,
            "source_domain_id": source_domain_id,
            "target_scope_type": target_scope_type,
            "target_domain_id": target_domain_id,
            "target_line_id": target_line_id,
            "weight": weight,
            "enabled": enabled,
            "metadata": metadata,
        }
        existing = None
        if policy_id:
            existing = self._learning_find(store.get_sync_policy, policy_id)
        if existing is not None:
            self._learning_replay(existing, "同步策略", fields)
            data = dict(existing)
            data["idempotent"] = True
            return data
        try:
            data = store.create_sync_policy(
                name,
                target_scope_type,
                policy_id=policy_id,
                relation=relation,
                source_domain_id=source_domain_id,
                target_domain_id=target_domain_id,
                target_line_id=target_line_id,
                weight=weight,
                enabled=enabled,
                metadata=metadata,
            )
        except KBError as exc:
            if exc.code != "conflict" or not policy_id:
                raise
            existing = self._learning_find(store.get_sync_policy, policy_id)
            if existing is None:
                raise
            self._learning_replay(existing, "同步策略", fields)
            data = dict(existing)
            data["idempotent"] = True
            return data
        data["idempotent"] = False
        return data

    def get_learning_policy(self, policy_id, store_selector=None):
        return self.learning_store(store_selector).get_sync_policy(policy_id)

    # Progress / graph / resume

    def get_learning_progress(
        self,
        store_selector=None,
        concept_id=None,
        scope_type=None,
        domain_id=None,
        line_id=None,
    ):
        store = self.learning_store(store_selector)
        if not concept_id:
            return {
                "progress": store.list_progress(
                    concept_id=None, domain_id=domain_id, line_id=line_id
                )
            }
        scope = scope_type or (
            "line" if line_id else "domain" if domain_id else "shared"
        )
        return store.get_progress(
            concept_id, scope_type=scope, domain_id=domain_id, line_id=line_id
        )

    def get_learning_domain_progress(self, domain_id, store_selector=None):
        return self.learning_store(store_selector).get_domain_progress(domain_id)

    def learning_graph(
        self,
        store_selector=None,
        root_concept_id=None,
        domain_id=None,
        depth=1,
        relation_types=None,
        direction="both",
        max_nodes=200,
    ):
        return self.learning_store(store_selector).graph(
            root_concept_id=root_concept_id,
            domain_id=domain_id,
            depth=depth,
            relation_types=relation_types,
            direction=direction,
            max_nodes=max_nodes,
        )

    def learning_resume(
        self,
        store_selector=None,
        line_id=None,
        session_id=None,
        workspace_id=None,
    ):
        return self.learning_store(store_selector).resume_summary(
            line_id=line_id, session_id=session_id, workspace_id=workspace_id
        )

    # Training events

    def record_learning_training(
        self,
        concept_id,
        delta,
        store_selector=None,
        event_id=None,
        scope_type="shared",
        domain_id=None,
        line_id=None,
        kind="practice",
        session_id=None,
        workspace_id=None,
        evidence=None,
        metadata=None,
        policy_ids=None,
        occurred_at=None,
    ):
        store = self.learning_store(store_selector)
        return store.record_training(
            event_id or util.new_id("evt"),
            concept_id,
            delta,
            scope_type=scope_type,
            domain_id=domain_id,
            line_id=line_id,
            kind=kind,
            session_id=session_id,
            workspace_id=workspace_id,
            evidence=evidence,
            metadata=metadata,
            policy_ids=policy_ids,
            occurred_at=occurred_at,
        )

    def revert_learning_training(
        self, event_id, revert_event_id=None, store_selector=None, reason=""
    ):
        store = self.learning_store(store_selector)
        return store.revert_training(
            event_id,
            revert_event_id or util.new_id("evt"),
            reason=reason or "撤销训练事件",
        )

    def list_learning_events(
        self, store_selector=None, line_id=None, concept_id=None, limit=20
    ):
        store = self.learning_store(store_selector)
        return {
            "events": store.list_events(
                line_id=line_id, concept_id=concept_id, limit=limit
            )
        }

    def get_learning_event(self, event_id, store_selector=None):
        return self.learning_store(store_selector).get_event(event_id)

    # LineState

    def get_learning_line_state(self, line_id, store_selector=None):
        return self.learning_store(store_selector).get_line_state(line_id)

    def upsert_learning_line_state(
        self,
        line_id,
        store_selector=None,
        current_concept_id=None,
        current_domain_id=None,
        current_position=None,
        status=None,
        last_active_at=None,
        expected_rev=None,
        session_id=None,
        workspace_id=None,
    ):
        store = self.learning_store(store_selector)
        return store.upsert_line_state(
            line_id,
            current_concept_id=current_concept_id,
            current_domain_id=current_domain_id,
            current_position=current_position,
            status=status,
            last_active_at=last_active_at,
            expected_rev=expected_rev,
            session_id=session_id,
            workspace_id=workspace_id,
        )

    def bind_learning_session(
        self, session_id, line_id, store_selector=None, workspace_id=None
    ):
        store = self.learning_store(store_selector)
        return store.bind_session(session_id, line_id, workspace_id=workspace_id)

    # 旧学习线映射

    def import_learning_legacy(
        self,
        domain_id,
        store_selector=None,
        line=None,
        items=None,
        field="topic",
        collection_selector=None,
        line_id="",
        mastered=False,
    ):
        store = self.learning_store(store_selector)
        collection_id = ""
        if collection_selector not in (None, ""):
            collection_id = self.resolve_collection(
                self.resolve_store(store_selector), collection_selector
            ).collection_id
        if line is not None:
            if not isinstance(line, dict):
                raise bad_request("line 必须是学习线详情对象")
            if items is not None:
                raise bad_request("line 与 items 不能同时提供")
            return store.migrate_legacy_line(
                line, domain_id, collection_id=collection_id
            )
        if items is None:
            raise bad_request("必须提供 line（学习线详情）或 items（旧条目数组）")
        if not isinstance(items, list):
            raise bad_request("items 必须是数组")
        return store.migrate_legacy_items(
            items,
            domain_id,
            field=field,
            collection_id=collection_id,
            line_id=line_id,
            mastered=mastered,
        )

    # ---- search / outline / chunks ---------------------------------

    def search(
        self,
        store_selector,
        collection_selector,
        query,
        k=6,
        mode="hybrid",
        target="all",
        line=None,
        debug=False,
        include_inactive=False,
        status=None,
        expand_links=False,
    ):
        target = (target or "all").strip().lower()
        if target == "notes":
            # 笔记跨所有 store，不解析 store/collection。
            return self.global_notes.search(
                query,
                k=k,
                mode=mode,
                debug=bool(debug),
                include_inactive=include_inactive,
                status=status,
                expand_links=expand_links,
            )
        if target not in ("all", "sources"):
            raise bad_request(
                "不支持的 target",
                {"target": target, "allowed": ["all", "sources", "notes"]},
            )
        store = self.resolve_store(store_selector)
        col = self.resolve_collection(store, collection_selector)
        try:
            data = search_mod.search(
                col,
                query,
                k=k,
                mode=mode,
                target="sources" if target == "all" else target,
                line=line,
                provider=self.provider,
                debug=bool(debug),
            )
        except KBError as exc:
            if target != "all" or getattr(exc, "code", "") != "no_match":
                raise
            data = {"results": [], "degraded": ["no_match"]}
        # 只补 pdf_page / anchor，不改命中已有字段；补字段失败也不能让检索挂掉。
        try:
            self._enrich_search_pdf(col, data.get("results") if isinstance(data, dict) else None)
        except Exception:  # noqa: BLE001 - 检索结果优先于跳转信息
            pass
        if target == "all":
            try:
                notes = self.global_notes.search(
                    query,
                    k=k,
                    mode=mode,
                    debug=bool(debug),
                    include_inactive=include_inactive,
                    status=status,
                    expand_links=expand_links,
                )
            except Exception:
                notes = {"results": [], "degraded": ["notes_index_missing"]}
            data = self._merge_search_results(data, notes, k)
        return data

    def _merge_search_results(self, sources, notes, k):
        """all：source lane 为主，笔记按 25% 配额插入，不足不补。"""
        k = max(1, min(int(k or 6), 50))
        source_hits = list(sources.get("results") or [])
        note_hits = list(notes.get("results") or [])
        note_available = len(note_hits)
        q_note = int(k * 0.25) if k >= 4 else 0
        note_hits = note_hits[:q_note]
        # 笔记不足时用资料补齐，保证结果数尽量到 k。
        q_source = max(1, k - len(note_hits)) if source_hits else 0
        source_hits = source_hits[:q_source]
        for hit in source_hits:
            if isinstance(hit, dict):
                hit.setdefault("index", "sources")
        merged = []
        # 每 3 条资料插 1 条笔记；source 不足时笔记顺延。
        si = ni = 0
        while len(merged) < k and (si < len(source_hits) or ni < len(note_hits)):
            if si < len(source_hits):
                merged.append(source_hits[si])
                si += 1
            if (
                ni < len(note_hits)
                and (si % 3 == 0 or si >= len(source_hits))
            ):
                merged.append(note_hits[ni])
                ni += 1
            if si >= len(source_hits) and ni >= len(note_hits):
                break
        data = dict(sources)
        data["results"] = merged[:k]
        data["target"] = "all"
        data["sections"] = {
            "sources": source_hits,
            "notes": note_hits,
        }
        # 空 lane 的 no_match 只写进对应 section 状态，不能污染另一 lane
        # 已经成功的结果；真正的降级（no-embedding / notes_index_missing /
        # rerank 等）才进全局 degraded。
        source_flags = [
            str(item)
            for item in (sources.get("degraded") or [])
            if str(item) != "no_match"
        ]
        note_flags = [
            str(item)
            for item in (notes.get("degraded") or [])
            if str(item) != "no_match"
        ]
        degraded = list(source_flags)
        for item in note_flags:
            if item not in degraded:
                degraded.append(item)
        # 整次没有任何结果时，「no_match」是结论而不是污染；
        # 与真实降级（no-embedding 等）并列保留，调用方两者都需要。
        if not data["results"]:
            degraded.append("no_match")
        data["degraded"] = degraded
        data["section_status"] = {
            "sources": {
                "state": "ok" if source_hits else "no_match",
                "count": len(source_hits),
                "degraded": source_flags,
            },
            "notes": {
                "state": (
                    "error"
                    if any(
                        flag in ("notes_index_missing", "notes_error")
                        for flag in note_flags
                    )
                    else "ok"
                    if note_available
                    else "no_match"
                ),
                "count": note_available,
                "used": len(note_hits),
                "degraded": note_flags,
            },
        }
        return data

    def _enrich_search_pdf(self, col, hits):
        """给检索命中补 ``pdf_page`` 与谱例锚点 ``anchor``。

        一份资料只算一次 PDF 映射；同一 collection 的 anchors 也只读一次，
        按 ``(doc_id, book_page)`` 建索引。任何一步失败都静默跳过。
        """
        if not isinstance(hits, list) or not hits:
            return
        targets = [
            hit
            for hit in hits
            if isinstance(hit, dict) and hit.get("doc_id") and hit.get("page")
        ]
        if not targets:
            return
        pdflink = self._pdflink()
        info_by_doc = {}
        anchor_index = None
        for hit in targets:
            doc_id = str(hit.get("doc_id"))
            if doc_id not in info_by_doc:
                try:
                    doc_row = col.db.doc(doc_id)
                except Exception:  # noqa: BLE001 - 单条资料查不到就跳过
                    doc_row = None
                if doc_row is None:
                    info_by_doc[doc_id] = None
                else:
                    try:
                        info_by_doc[doc_id] = pdflink.doc_pdf_info(col, doc_row) or {}
                    except Exception:  # noqa: BLE001 - 没有 PDF 的资料静默跳过
                        info_by_doc[doc_id] = None
            info = info_by_doc.get(doc_id)
            if not info:
                continue
            try:
                book_page = int(hit.get("page"))
            except (TypeError, ValueError):
                continue
            hit["pdf_page"] = pdflink.book_page_to_pdf(info, book_page)
            if anchor_index is None:
                anchor_index = {}
                try:
                    anchors = self._catalogue().anchors(col) or []
                except Exception:  # noqa: BLE001 - 锚点缺失不影响检索
                    anchors = []
                for anchor in anchors:
                    if not isinstance(anchor, dict):
                        continue
                    raw_page = anchor.get("book_page")
                    try:
                        anchor_page = int(raw_page)
                    except (TypeError, ValueError):
                        continue
                    label = anchor.get("label")
                    if not label:
                        continue
                    key = (str(anchor.get("doc_id")), anchor_page)
                    anchor_index.setdefault(key, label)
            label = anchor_index.get((doc_id, book_page))
            if label:
                hit["anchor"] = label

    def outline(self, store_selector, collection_selector, doc):
        store = self.resolve_store(store_selector)
        col = self.resolve_collection(store, collection_selector)
        return search_mod.outline(col, doc)

    def get_chunk(self, chunk_id, store_selector=None, collection_selector=None):
        if isinstance(chunk_id, str) and chunk_id.startswith("ck_"):
            return self.global_notes.get_chunk(chunk_id)
        store = self.resolve_store(store_selector)
        if collection_selector not in (None, ""):
            col = self.resolve_collection(store, collection_selector)
            try:
                return search_mod.get_chunk(col, chunk_id)
            except Exception as exc:
                if getattr(exc, "code", "") != "not_found":
                    raise
            return self.global_notes.get_chunk(chunk_id)
        for col in self.all_collections(store):
            try:
                return search_mod.get_chunk(col, chunk_id)
            except Exception as exc:
                if getattr(exc, "code", "") == "not_found":
                    continue
                raise
        try:
            return self.global_notes.get_chunk(chunk_id)
        except Exception as exc:
            if getattr(exc, "code", "") == "not_found":
                pass
            else:
                raise
        raise not_found("chunk 不存在", {"chunk_id": chunk_id})

    # ---- jobs / admin ----------------------------------------------

    def get_job(self, job_id):
        job = self.jobs.get(job_id)
        if job is None:
            raise not_found("任务不存在", {"job_id": job_id})
        return job

    def list_jobs(self, state=None, kind=None, resumable=None):
        """列出任务（`state=running,queued` 只看在跑的）。

        面板切走/关掉再打开时靠它把还在跑的任务捡回来——任务线程在 daemon 里，
        页面只是个订阅者，所以进度不会因为换页面而消失。
        """
        return {"jobs": self.jobs.list(state=state, kind=kind, resumable=resumable)}

    def reindex(
        self,
        store_selector=None,
        collection_selector=None,
        mode="full",
        docs=None,
    ):
        """重建索引。

        mode="full"    —— 重新切块 + 重算向量（换 embedding 模型后用）。
        mode="vectors" —— 只给缺向量的文档补算，不动 chunk，快得多；
                          典型场景是「先用关键词模式建的库，现在配了密钥」。

        docs 可选，给定时只重建列出的资料（doc_id 或 slug）；配合 full 模式
        用于修补个别页标/切块有问题的书，不必整库重扫。
        """
        mode = (mode or "full").strip().lower()
        if mode not in ("full", "vectors"):
            raise bad_request("mode 只能是 full 或 vectors", {"mode": mode})
        doc_keys = None
        if docs is not None:
            if not isinstance(docs, list) or not docs:
                raise bad_request("docs 必须是非空的 id/slug 数组", {"docs": docs})
            cleaned = []
            for item in docs:
                if not isinstance(item, str) or not item.strip():
                    raise bad_request("docs 里只能放资料 id 或 slug", {"docs": docs})
                key = item.strip()
                if key not in cleaned:
                    cleaned.append(key)
            if mode != "full":
                raise bad_request("docs 过滤只支持 mode=full", {"mode": mode})
            doc_keys = cleaned
        store = self.resolve_store(store_selector)
        if collection_selector not in (None, ""):
            cols = [self.resolve_collection(store, collection_selector)]
        else:
            cols = self.all_collections(store)
        if not cols:
            raise invalid_collection("该仓库还没有合集", {"store_id": store.store_id})
        if doc_keys is not None:
            if len(cols) != 1:
                raise bad_request(
                    "docs 过滤只能配合单个 collection 使用",
                    {"docs": doc_keys, "collections": [c.collection_id for c in cols]},
                )
            known = set()
            for doc in cols[0].db.list_docs():
                if doc.get("doc_id"):
                    known.add(doc["doc_id"])
                if doc.get("slug"):
                    known.add(doc["slug"])
            missing = [key for key in doc_keys if key not in known]
            if missing:
                raise not_found("资料不存在", {"docs": missing})
        provider = self.provider

        def run(handle):
            results = []
            total = len(cols)
            for index, col in enumerate(cols, start=1):
                handle.update(
                    progress=index - 1,
                    total=total,
                    message="重建 %s" % col.name,
                )
                with col.lock:
                    if mode == "vectors":
                        result = ingest.backfill_vectors(
                            col, provider=provider, handle=handle
                        )
                    else:
                        result = ingest.reindex_collection(
                            col,
                            provider=provider,
                            handle=handle,
                            doc_keys=doc_keys,
                        )
                result["collection_id"] = col.collection_id
                results.append(result)
            return {"collections": results}

        job_id = self.jobs.submit(
            "reindex",
            run,
            total=len(cols),
            message="补算向量" if mode == "vectors" else "重建索引",
            meta={
                "mode": mode,
                "store": store.store_id,
                "store_name": store.name,
                "collection": cols[0].collection_id if len(cols) == 1 else None,
                "collections": [col.collection_id for col in cols],
                "docs": doc_keys,
            },
        )
        return {"job_id": job_id, "mode": mode}

    # ---- PDF / 页图 / catalogue / 存储 / OCR ---------------------------

    @staticmethod
    def _pdflink():
        from . import pdflink

        return pdflink

    @staticmethod
    def _catalogue():
        from . import catalogue

        return catalogue

    def _doc_pdf_path(self, store, col, doc):
        pdflink = self._pdflink()
        info = pdflink.doc_pdf_info(col, doc)
        if not info or not info.get("rel_path"):
            raise not_found(
                "这份资料还没有关联 PDF",
                {"doc_id": doc.get("doc_id"), "slug": doc.get("slug")},
            )
        # external=True 时 abspath 指向仓库外的原件（老语料补关联），不复制。
        path = info.get("abspath") or util.safe_join(col.path, info["rel_path"])
        if not os.path.isfile(path):
            raise not_found(
                "PDF 文件找不到了（可能被移动或删除），重新关联一次即可",
                {"rel_path": info["rel_path"], "external": bool(info.get("external"))},
            )
        return pdflink, info, path

    def doc_pdf(self, doc_id, store_selector, collection_selector=None):
        """整本 PDF：交给浏览器内置阅读器，支持 Range 才能随机跳页。"""
        from .httpd import RawResponse

        store = self.resolve_store(store_selector)
        col, doc = self._find_doc(store, doc_id, collection_selector)
        _pdflink, info, path = self._doc_pdf_path(store, col, doc)
        name = os.path.basename(path)
        return RawResponse(
            file_path=path,
            content_type="application/pdf",
            headers={
                "Content-Disposition": _content_disposition(name),
            },
        )

    def doc_page_png(self, doc_id, store_selector, collection_selector=None, number=1, dpi=150):
        """单页渲染成 PNG：iframe 被 CSP 拦掉时的兜底。"""
        from .httpd import RawResponse

        store = self.resolve_store(store_selector)
        col, doc = self._find_doc(store, doc_id, collection_selector)
        _pdflink, info, path = self._doc_pdf_path(store, col, doc)
        page = int(number or 1)
        if page < 1:
            raise bad_request("页码从 1 开始", {"page": page})
        dpi = max(60, min(300, int(dpi or 150)))
        try:
            import fitz  # PyMuPDF
        except ImportError:
            raise KBError("unsupported_type", "缺少 PyMuPDF，无法把 PDF 渲染成图片", {"hint": "pip install pymupdf"})
        try:
            doc_handle = fitz.open(path)
        except Exception as exc:  # noqa: BLE001
            raise KBError("internal", "PDF 打不开：%s" % str(exc)[:200], {"rel_path": info["rel_path"]})
        try:
            pages = doc_handle.page_count
            pdf_page = _pdflink.book_page_to_pdf(info, page)
            if pdf_page is None:
                raise not_found(
                    "这一页的 PDF 位置不确定（这本书是分段偏移）",
                    {"page": page, "hint": "重建一次 catalogue，或按页脚核对后用 book_to_pdf 指定"},
                )
            if pdf_page > pages:
                raise not_found("页码超出范围", {"page": page, "pdf_page": pdf_page, "pages": pages})
            pix = doc_handle.load_page(pdf_page - 1).get_pixmap(dpi=dpi)
            png = pix.tobytes("png")
        finally:
            doc_handle.close()
        return RawResponse(
            body=png,
            content_type="image/png",
            headers={"X-KB-Page": str(page), "X-KB-Pdf-Page": str(pdf_page)},
        )

    def doc_pdf_info(
        self,
        doc_id,
        store_selector,
        collection_selector=None,
        page=None,
        pdf_page=None,
    ):
        store = self.resolve_store(store_selector)
        col, doc = self._find_doc(store, doc_id, collection_selector)
        pdflink = self._pdflink()
        info = pdflink.doc_pdf_info(col, doc) or {}
        mapping = info.get("book_to_pdf")
        payload = {
            "doc_id": doc.get("doc_id"),
            "slug": doc.get("slug"),
            "title": doc.get("title"),
            "rel_path": info.get("rel_path"),
            "pages": info.get("pages") or doc.get("pages"),
            "spread": bool(info.get("spread")),
            "page_offset": info.get("page_offset"),
            "book_pages": info.get("book_pages"),
            "numbering": info.get("numbering"),
            "external": bool(info.get("external")),
            # 逐页映射（书页 → PDF 页）：客户端据此把 #page 换成真正的 PDF 页；
            # 分段偏移的书没这张表根本跳不过去。
            "book_to_pdf": mapping if isinstance(mapping, dict) else None,
        }
        if page not in (None, ""):
            payload["page"] = int(page)
            payload["pdf_page"] = pdflink.book_page_to_pdf(info, page)
        elif pdf_page not in (None, ""):
            # 只有 PDF 页时反查书页；查不到就给 None，调用方不要猜书页。
            try:
                number = int(pdf_page)
            except (TypeError, ValueError):
                raise bad_request("pdf_page 必须是整数")
            payload["pdf_page"] = number
            payload["book_page"] = pdflink.pdf_page_to_book(info, number)
        anchors = []
        try:
            anchors = self._catalogue().anchors(col, doc_id=doc.get("doc_id"))
        except Exception:  # noqa: BLE001 - 锚点缺失不影响阅读
            anchors = []
        payload["anchors"] = anchors[:2000]
        payload["anchor_count"] = len(anchors)
        return payload

    def doc_annotations(self, doc_id, store_selector=None,
                        collection_selector=None, pdf_page=None,
                        book_page=None):
        """已归档资料的页级标注（P2-2）。只读 meta，不读运行目录。"""
        store = self.resolve_store(store_selector)
        _col, doc = self._find_doc(store, doc_id, collection_selector)
        try:
            meta = json.loads(doc.get("meta_json") or "{}")
        except (TypeError, ValueError):
            meta = {}
        rows = ((meta.get("ocr") or {}).get("page_annotations")) or []
        if not isinstance(rows, list):
            rows = []
        if pdf_page not in (None, ""):
            try:
                number = int(pdf_page)
            except (TypeError, ValueError):
                raise bad_request("pdf_page 必须是整数")
            rows = [row for row in rows if int(row.get("pdf_page") or 0) == number]
        if book_page not in (None, ""):
            try:
                number = int(book_page)
            except (TypeError, ValueError):
                raise bad_request("book_page 必须是整数")
            rows = [row for row in rows if int(row.get("book_page") or 0) == number]
        return {"doc_id": doc.get("doc_id"), "annotations": rows[:500]}

    def aux_audit(self, store_selector=None, collection_selector=None):
        """P2-4：检查资料库里有没有不该存在的辅助 PDF/旁路文件。

        允许的 PDF 只有 ``originals/`` 下的原件；``sources/`` 与 ``extracted/``
        只应有 Markdown。运行目录里的页图/缓存允许存在，但其中的 PDF 视为临时
        产物，报告出来供清理，不自动删。
        """
        store = self.resolve_store(store_selector)
        col = self.resolve_collection(store, collection_selector)
        allowed_pdf = []
        suspicious = []
        for name in ("sources", "extracted", "originals"):
            base = os.path.join(col.path, name)
            if not os.path.isdir(base):
                continue
            for root, _dirs, files in os.walk(base):
                for fname in files:
                    path = os.path.join(root, fname)
                    rel = os.path.relpath(path, col.path).replace("\\", "/")
                    if fname.lower().endswith(".pdf"):
                        if name == "originals":
                            allowed_pdf.append(rel)
                        else:
                            suspicious.append({"path": rel, "reason": "pdf_outside_originals"})
                    elif fname.lower().endswith((".pdf.tmp", ".pdf.bak", ".optimized.pdf",
                                                 ".annotated.pdf", ".sidecar")):
                        suspicious.append({"path": rel, "reason": "auxiliary_file"})
        run_root = os.path.join(col.path, ".kb-butler", "ocr", "runs")
        if os.path.isdir(run_root):
            for root, _dirs, files in os.walk(run_root):
                for fname in files:
                    if fname.lower().endswith(".pdf"):
                        rel = os.path.relpath(os.path.join(root, fname), col.path)
                        suspicious.append({
                            "path": rel.replace("\\", "/"),
                            "reason": "temporary_pdf_in_run",
                        })
        return {
            "ok": not suspicious,
            "allowed_pdfs": len(allowed_pdf),
            "suspicious": suspicious[:500],
            "suspicious_count": len(suspicious),
        }

    def aux_cleanup(self, store_selector=None, collection_selector=None):
        """只清理运行目录里的临时 PDF；原件、正文、索引都不碰。"""
        audit = self.aux_audit(store_selector, collection_selector)
        store = self.resolve_store(store_selector)
        col = self.resolve_collection(store, collection_selector)
        removed = []
        for item in audit.get("suspicious") or []:
            if item.get("reason") != "temporary_pdf_in_run":
                continue
            path = os.path.join(col.path, item["path"])
            root = os.path.realpath(os.path.join(col.path, ".kb-butler", "ocr", "runs"))
            real = os.path.realpath(path)
            if not (real == root or real.startswith(root + os.sep)):
                continue
            try:
                os.unlink(real)
                removed.append(item["path"])
            except OSError:
                continue
        return {"removed": removed, "removed_count": len(removed)}

    def open_external(self, doc_id, store_selector=None, collection_selector=None,
                      page=None, app="skim"):
        """在系统 App 里打开这份 PDF 并跳到第 N 页（Skim 支持精确定位）。"""
        store = self.resolve_store(store_selector)
        col, doc = self._find_doc(store, doc_id, collection_selector)
        _pdflink, info, path = self._doc_pdf_path(store, col, doc)
        target = int(page) if page not in (None, "") else None
        chosen = (app or "skim").strip().lower()
        opened = _open_in_app(path, target, chosen)
        store.audit(
            {
                "tool": "docs.open-external",
                "collection": col.collection_id,
                "target": info.get("rel_path"),
                "page": target,
                "result": opened.get("app"),
            }
        )
        return opened

    def storage_usage(self, store_selector=None):
        from . import quota

        store = self.resolve_store(store_selector)
        usage = quota.usage(store)
        # 笔记库在 runtime 目录，不属于任何 store；但用户看到的「占用」
        # 应把 notes.sqlite 与 notes/*.md 算进去。
        try:
            notes_bytes = quota._tree_size(self.global_notes.notes_dir)
            index_bytes = 0
            for suffix in ("", "-wal", "-shm"):
                path = self.global_notes.db_path + suffix
                if os.path.isfile(path):
                    index_bytes += os.path.getsize(path)
            usage["notes"] = int(usage.get("notes") or 0) + notes_bytes
            usage["index"] = int(usage.get("index") or 0) + index_bytes
            usage["total"] = int(usage.get("total") or 0) + notes_bytes + index_bytes
        except OSError:
            pass
        return usage

    def attach_pdf(self, doc_id=None, store_selector=None, collection_selector=None,
                   path=None, copy=False, page_offset=None, book_pages=None,
                   slug=None, book_to_pdf=None):
        """把一份已有 PDF 关联到已有资料（老语料补关联：不复制默认）。"""
        store = self.resolve_store(store_selector)
        if not doc_id and slug:
            # 迁移脚本按 slug 走：先在指定/第一个资料库里找这份资料。
            col = self.resolve_collection(store, collection_selector)
            row = col.db.doc_by_slug(slug)
            if row is None:
                raise not_found("找不到 slug 对应的资料", {"slug": slug})
            doc_id = row.get("doc_id")
        if not doc_id:
            raise bad_request("需要 doc_id 或 slug")
        col, doc = self._find_doc(store, doc_id, collection_selector)
        pdflink = self._pdflink()
        block = pdflink.attach_pdf(
            col,
            doc,
            path,
            copy=bool(copy),
            page_offset=page_offset,
            book_pages=book_pages,
            book_to_pdf=book_to_pdf,
        )
        store.audit(
            {
                "tool": "docs.attach-pdf",
                "collection": col.collection_id,
                "target": doc.get("slug") or doc.get("doc_id"),
                "result": "linked",
            }
        )
        fresh = col.db.doc(doc.get("doc_id")) or doc
        info = pdflink.doc_pdf_info(col, fresh)
        return {
            "doc_id": doc.get("doc_id"),
            "slug": doc.get("slug"),
            "title": doc.get("title"),
            "pdf": block,
            "pages": info.get("pages"),
            "spread": info.get("spread"),
            "page_offset": info.get("page_offset"),
            "external": info.get("external"),
            "exists": info.get("exists"),
            "book_to_pdf_pages": len(block.get("book_to_pdf") or {}),
        }

    def storage_prune(self, store_selector=None, keep_ocr=False, max_bytes=None,
                      dry_run=False, empty_trash=False):
        """清缓存与旧回收站：删除资料本身已经是就地永久删除，这里只收尾。"""
        from . import quota

        store = self.resolve_store(store_selector)
        result = quota.prune(
            store,
            keep_ocr=bool(keep_ocr),
            max_bytes=max_bytes,
            dry_run=bool(dry_run),
            empty_trash=bool(empty_trash),
        )
        store.audit(
            {
                "tool": "storage.prune",
                "target": store.store_id,
                "result": "ok",
                "dry_run": bool(dry_run),
                "empty_trash": bool(empty_trash),
                "freed_bytes": result.get("freed_bytes"),
            }
        )
        return result

    def catalogue_read(self, store_selector, collection_selector, name=None):
        from .httpd import RawResponse

        store = self.resolve_store(store_selector)
        col = self.resolve_collection(store, collection_selector)
        payload, content_type = self._catalogue().read(col, name or "00_INDEX.md")
        return RawResponse(body=payload, content_type=content_type)

    def catalogue_rebuild(self, store_selector, collection_selector):
        store = self.resolve_store(store_selector)
        col = self.resolve_collection(store, collection_selector)
        with col.lock:
            result = self._catalogue().rebuild(col)
            # 总索引本身也进检索：用户问「哪本讲七音」时，索引就是最好的入口
            try:
                result["indexed"] = ingest.index_catalogue(col, provider=self.provider)
            except KBError as exc:
                result["indexed"] = {"error": exc.code, "message": exc.message}
            except Exception as exc:  # noqa: BLE001 - 索引失败不该让重建整个失败
                result["indexed"] = {"error": "internal", "message": str(exc)[:200]}
        store.audit(
            {
                "tool": "catalogue.rebuild",
                "collection": col.collection_id,
                "result": "ok",
            }
        )
        return result

    def anchors(self, store_selector=None, collection_selector=None, doc_id=None, q=None):
        store = self.resolve_store(store_selector)
        col = self.resolve_collection(store, collection_selector)
        return {"anchors": self._catalogue().anchors(col, doc_id=doc_id, q=q)}

    def apply_ocr_output(self, col, doc_id, doc, run_dir, assembled, qa,
                         *, reviewed=False, quality="verified"):
        """把一次 OCR 组稿写回资料库。

        start_ocr 的同步路径和批次管理器的归档路径共用这一段：建 book_to_pdf、
        合并 pdf_block、修 frontmatter，然后在 collection 锁内 apply_extracted。
        """
        book_to_pdf = {}
        book_pages = []
        for row in assembled.get("page_map") or []:
            bp = row.get("book_page")
            pp = row.get("pdf_page")
            if not bp or not pp:
                continue
            book_pages.append(int(bp))
            key = str(int(bp))
            if key not in book_to_pdf:
                book_to_pdf[key] = int(pp)
        current = {}
        try:
            current = json.loads(doc.get("meta_json") or "{}").get("pdf") or {}
        except (TypeError, ValueError):
            current = {}
        pdf_block = dict(current)
        frontmatter = assembled.get("frontmatter") or {}
        if not pdf_block.get("rel_path") and not pdf_block.get("source_path"):
            # 老版本上传的 PDF 只记了页数没记原件路径；这次写回是从
            # doc.rel_path（originals/*.pdf）改成 extracted/*.md 的最后机会，
            # 不补上这份书就永久丢掉 PDF 关联（原件留在磁盘上没人认领）。
            doc_rel = str(doc.get("rel_path") or "").replace("\\", "/")
            if doc_rel.lower().endswith(".pdf"):
                pdf_block["rel_path"] = doc_rel
                pdf_block["exists"] = True
        if frontmatter.get("page_offset"):
            pdf_block["page_offset"] = frontmatter["page_offset"]
        if frontmatter.get("numbering"):
            pdf_block["numbering"] = frontmatter["numbering"]
        if pdf_block.get("spread") is None:
            segs = (assembled.get("meta") or {}).get("segments") or []
            if any(int(seg.get("step") or 1) == 2 for seg in segs) or \
                    "跨页" in str(frontmatter.get("page_offset") or ""):
                pdf_block["spread"] = True
        if book_to_pdf:
            pdf_block["book_to_pdf"] = dict(sorted(book_to_pdf.items(), key=lambda kv: int(kv[0])))
            pdf_block["book_pages"] = [min(book_pages), max(book_pages)]
        # 原件已经在仓库里（originals/）就记相对路径，这样它和另外 41 本书的
        # 结构完全一致：正文是 extracted/*.md，原件在 originals/*.pdf 供核对。
        source_path = pdf_block.get("source_path")
        if source_path:
            try:
                rel = os.path.relpath(source_path, col.path)
            except ValueError:
                rel = None
            if rel and not rel.startswith(".."):
                pdf_block["rel_path"] = rel
                pdf_block.pop("source_path", None)
                pdf_block["exists"] = True
        md_text = _fix_ocr_markdown(assembled.get("md") or "", doc, pdf_block)
        page_annotations = assembled.get("page_annotations")
        if not isinstance(page_annotations, list):
            page_annotations = []
        # OCR 的产物要挂回资料本身：否则「跑完了但仍然搜不到」
        # 只锁 DB 写回这一段：OCR 识别本身很慢，整段持锁会把 upload /
        # reindex / patch_note 全堵死；写回与它们共用同一把 RLock（P1-D2）。
        with col.lock:
            applied = ingest.apply_extracted(
                col,
                doc_id,
                md_text,
                provider=self.provider,
                extra_meta={
                    "ocr": {
                        "run_dir": run_dir,
                        "pages": (assembled.get("stats") or {}).get("pages"),
                        "passed": bool((qa or {}).get("passed")),
                        "score": (qa or {}).get("score"),
                        "qa": qa,
                        "reviewed": bool(reviewed),
                        "quality": str(quality or "verified"),
                        "page_annotations": page_annotations,
                    },
                    "frontmatter": assembled.get("frontmatter") or {},
                    "anchors": assembled.get("anchors") or [],
                    "pdf": pdf_block,
                },
            )
            self._catalogue().invalidate_anchors(col)
        return {
            "assembled": {k: v for k, v in assembled.items() if k != "md"},
            "qa": qa,
            "applied": applied,
        }

    def start_ocr(self, doc_id, store_selector=None, collection_selector=None, force=False):
        """给一份 PDF 起 OCR 任务；真正的循环在 jobs 线程里跑，页面切走也不会停。"""
        store = self.resolve_store(store_selector)
        col, doc = self._find_doc(store, doc_id, collection_selector)
        _pdflink, info, path = self._doc_pdf_path(store, col, doc)
        if (doc.get("status") == "done") and not force:
            return {"job_id": None, "skipped": "already_indexed", "doc_id": doc_id}
        # 已经有任务在跑这份资料时，直接把那个任务还回去：
        # 否则「点了两次」或「面板重开后点了重试」会让两个线程同时写 extracted/<slug>.md。
        existing = self.jobs.list(state="running,queued", kind="ocr")
        for job in existing:
            meta = (job or {}).get("meta") or {}
            if meta.get("doc_id") == doc_id:
                return {
                    "job_id": job.get("job_id") or job.get("id"),
                    "doc_id": doc_id,
                    "deduped": True,
                    "state": job.get("state"),
                    "progress": job.get("progress"),
                    "total": job.get("total"),
                }
        ocr = _load_ocr_module()

        def run(handle):
            try:
                # 注意别用 handle 这个名字：它是 jobs 传进来的任务句柄
                with open(path, "rb") as pdf_file:
                    pdf_sha = hashlib.sha256(pdf_file.read()).hexdigest()
            except OSError:
                pdf_sha = None
            run_dir = _ocr_run_dir(col, doc_id, pdf_sha)
            run_obj = ocr.Run(col, path, run_dir=run_dir)
            prepared = run_obj.prepare()
            # prepare() 返回的是「清单 + plan」的包装；后续三步要的是 plan 本体
            plan = prepared.get("plan") if isinstance(prepared, dict) else prepared
            if not isinstance(plan, dict):
                raise KBError("internal", "OCR prepare() 没有返回 plan")
            total_pages = int(plan.get("pdf_pages") or prepared.get("pdf_pages") or 0)
            handle.update(progress=0, total=max(total_pages, 1), message="抽页试跑")
            run_obj.sample(plan)

            def on_page(ev):
                # ocr.Run.batch 回调的是「一页的统计 dict」，不是 (done, total)
                if not isinstance(ev, dict):
                    return
                done = int(ev.get("done") or 0) + int(ev.get("skipped") or 0) + int(ev.get("failed") or 0)
                total_now = int(ev.get("loop_total") or total_pages or 0) or None
                handle.update(
                    progress=done,
                    total=total_now,
                    message="OCR 第 %d/%s 页 · %s" % (
                        int(ev.get("page") or done),
                        total_now if total_now else "?",
                        ev.get("error") or "已识别",
                    ),
                )

            run_obj.batch(plan, on_progress=on_page)
            assembled = run_obj.assemble(plan)
            qa = run_obj.qa()
            if not bool((qa or {}).get("passed")) and not force:
                # QA 不通过时默认不写回：先把 OCR 产物留在 run_dir 里供人工
                # 复核，避免把引用解析失败/噪声严重的正文覆盖进资料库。
                return {
                    "needs_review": True,
                    "doc_id": doc_id,
                    "qa": qa,
                    "applied": None,
                    "run_dir": run_dir,
                }
            handle.update(message="写入资料并重建索引")
            return self.apply_ocr_output(
                col, doc_id, doc, run_dir, assembled, qa
            )

        job_id = self.jobs.submit(
            "ocr",
            run,
            total=0,
            message="OCR 识别",
            meta={
                "store": store.store_id,
                "collection": col.collection_id,
                "doc_id": doc_id,
                "slug": doc.get("slug"),
                "resumable": True,
            },
        )
        return {"job_id": job_id, "doc_id": doc_id}

    def shutdown(self):
        with self._lock:
            self._shutting_down = True
        try:
            _load_ocr_module().cancel_active()
        except Exception:
            pass
        self.jobs.cancel_all()
        try:
            self.batches.cancel_all()
        except Exception:
            pass
        return {"stopping": True}

    def close(self):
        self._stop_event.set()
        try:
            _load_ocr_module().cancel_active()
        except Exception:
            pass
        self.jobs.cancel_all()
        try:
            self.batches.cancel_all()
        except Exception:
            pass
        with self._lock:
            collections = list(self._collections.values())
            self._collections.clear()
            self._stores.clear()
            self._learning_stores.clear()
        for col in collections:
            try:
                col.db.close()
            except Exception:
                pass
        try:
            self.global_notes.close()
        except Exception:
            pass
