"""仓库（store）与 collection 的磁盘格式。

plan §3.2/§3.3/§3.4：
KnowledgeButler/.kb-butler.json + .kb-butler/{audit.log,trash,locks}
  <collection>/{collection.json,sources,extracted,notes,progress,index.sqlite}
读取先看 format/format_version；版本更高或格式不符 → 拒绝（invalid_store），不静默改写。
"""

import os
import threading

from . import util
from .db import CollectionDB
from .errors import (
    invalid_collection,
    invalid_store,
    not_found,
    path_escape,
)

STORE_FORMAT = "knowledge-butler/store"
COLLECTION_FORMAT = "knowledge-butler/collection"
FORMAT_VERSION = 1

DEFAULT_EMBEDDING = {
    "provider": "siliconflow",
    "base_url": "https://api.siliconflow.cn/v1",
    "model": "BAAI/bge-m3",
    "dim": 1024,
}

DEFAULT_RERANK = {
    "provider": "siliconflow",
    "base_url": "https://api.siliconflow.cn/v1",
    "model": "BAAI/bge-reranker-v2-m3",
    "enabled": True,
}

DEFAULT_LINE_CHUNKS = 0


def _deep_merge(base, override):
    out = dict(base or {})
    for key, value in (override or {}).items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _deep_merge(out[key], value)
        else:
            out[key] = value
    return out


class Collection:
    """一个 collection 目录。对象由 Service 缓存，承载写锁与 SQLite 连接池。"""

    def __init__(self, store, path, meta):
        self.store = store
        self.path = path
        self.meta = meta
        self._lock = threading.RLock()
        self._db = None

    # ---- 基础属性 ---------------------------------------------------

    @property
    def collection_id(self):
        return self.meta.get("collection_id") or os.path.basename(self.path)

    @property
    def name(self):
        return self.meta.get("name") or self.collection_id

    @property
    def description(self):
        return self.meta.get("description") or ""

    @property
    def sources_dir(self):
        return os.path.join(self.path, "sources")

    @property
    def extracted_dir(self):
        return os.path.join(self.path, "extracted")

    @property
    def notes_dir(self):
        return os.path.join(self.path, "notes")

    @property
    def progress_dir(self):
        return os.path.join(self.path, "progress")

    @property
    def collection_json(self):
        return os.path.join(self.path, "collection.json")

    @property
    def index_path(self):
        return os.path.join(self.path, "index.sqlite")

    @property
    def lock(self):
        return self._lock

    # ---- 配置 -------------------------------------------------------

    @property
    def embedding(self):
        effective = _deep_merge(
            self.store.defaults.get("embedding") or DEFAULT_EMBEDDING,
            self.meta.get("embedding") or {},
        )
        if not effective.get("model"):
            effective["model"] = DEFAULT_EMBEDDING["model"]
        if not effective.get("base_url"):
            effective["base_url"] = DEFAULT_EMBEDDING["base_url"]
        try:
            effective["dim"] = int(effective.get("dim") or DEFAULT_EMBEDDING["dim"])
        except (TypeError, ValueError):
            effective["dim"] = DEFAULT_EMBEDDING["dim"]
        return effective

    @property
    def rerank(self):
        effective = _deep_merge(
            self.store.defaults.get("rerank") or DEFAULT_RERANK,
            self.meta.get("rerank") or {},
        )
        if not effective.get("model"):
            effective["model"] = DEFAULT_RERANK["model"]
        if not effective.get("base_url"):
            effective["base_url"] = DEFAULT_RERANK["base_url"]
        # "false" 字符串在 bool() 下是真值，会让关掉的 rerank 复活。
        effective["enabled"] = util.coerce_bool(effective.get("enabled"), True)
        return effective

    def write_meta(self):
        util.atomic_write_json(
            self.collection_json, self.meta, mode=0o600, backup=True
        )

    def reload(self):
        raw = util.read_json(self.collection_json, default=None)
        if isinstance(raw, dict):
            self.meta = raw

    # ---- SQLite -----------------------------------------------------

    @property
    def db(self):
        if self._db is None:
            with self._lock:
                if self._db is None:
                    self._db = CollectionDB(
                        self.index_path,
                        self.store.store_id,
                        self.collection_id,
                    )
        return self._db

    def index_exists(self):
        return os.path.exists(self.index_path)

    def index_status(self):
        """ok / stale / missing，规则见 plan §3.4。"""
        if not self.index_exists():
            return "missing"
        try:
            meta = self.db.meta()
        except Exception:
            return "missing"
        if not meta or not meta.get("built_at"):
            return "missing"
        if meta.get("stale") == "1":
            return "stale"
        model = meta.get("embed_model") or ""
        dim = meta.get("dim") or ""
        emb = self.embedding
        if model and model != emb.get("model"):
            return "stale"
        if dim and str(dim) != str(emb.get("dim")):
            return "stale"
        return "ok"

    def last_indexed_at(self):
        if not self.index_exists():
            return None
        try:
            meta = self.db.meta()
        except Exception:
            return None
        return meta.get("last_indexed_at") or meta.get("built_at")

    def mark_stale(self, reason=None):
        if not self.index_exists():
            return
        try:
            with self.db.tx() as conn:
                self.db._meta_set(conn, "stale", "1")
                if reason:
                    self.db._meta_set(conn, "stale_reason", reason)
        except Exception:
            pass

    def mark_fresh(self):
        if not self.index_exists():
            return
        try:
            with self.db.tx() as conn:
                self.db._meta_set(conn, "stale", "0")
                self.db._meta_set(conn, "last_indexed_at", util.now_iso())
        except Exception:
            pass

    # ---- 计数与摘要 -------------------------------------------------

    def line_files(self):
        out = []
        if not os.path.isdir(self.progress_dir):
            return out
        try:
            names = sorted(os.listdir(self.progress_dir))
        except OSError:
            return out
        for name in names:
            if name.endswith(".json") and not name.startswith("."):
                out.append(os.path.join(self.progress_dir, name))
        return out

    def summary(self):
        status = self.index_status()
        docs = notes = 0
        if status != "missing":
            try:
                docs, notes, _ = self.db.counts()
            except Exception:
                docs = notes = 0
        emb = self.embedding
        rer = self.rerank
        vectors = self.vector_summary(status)
        return {
            "collection_id": self.collection_id,
            "name": self.name,
            "description": self.description,
            "docs": docs,
            "notes": notes,
            "lines": len(self.line_files()),
            "index_status": status,
            "last_indexed_at": self.last_indexed_at(),
            "embedding": {"model": emb.get("model"), "dim": emb.get("dim")},
            "rerank": {
                "model": rer.get("model"),
                "enabled": rer.get("enabled") is not False,
            },
            "chunks": vectors["chunks"],
            "vectors": {
                "count": vectors["count"],
                "dim": vectors["dim"],
                "status": vectors["status"],
            },
            # 有 chunk 但没有（或只有一部分）向量：配好密钥后应该提示补算。
            # model_mismatch：向量数量和维度都对，但都是旧模型算的——换模型后必须重算。
            "needs_embedding": vectors["status"]
            in ("empty", "partial", "dim_mismatch", "model_mismatch"),
        }

    def vector_summary(self, index_status=None, current_model=None):
        """向量覆盖率：ok / empty / partial / dim_mismatch / model_mismatch / missing。"""
        status = index_status or self.index_status()
        embedding = self.embedding or {}
        if current_model is None:
            current_model = embedding.get("model")
        expected = embedding.get("dim")
        expected = int(expected) if str(expected or "").isdigit() else None
        if status == "missing":
            return {
                "count": 0,
                "chunks": 0,
                "dim": None,
                "models": {},
                "status": "missing",
            }
        try:
            stats = self.db.vector_stats(
                current_model=current_model, expected_dim=expected
            )
        except Exception:
            return {
                "count": 0,
                "chunks": 0,
                "dim": None,
                "models": {},
                "status": "missing",
            }
        count = int(stats.get("count") or 0)
        chunks = int(stats.get("chunk_total") or 0)
        dims = list(stats.get("dims") or [])
        models = dict(stats.get("models") or {})
        dim = dims[0] if len(dims) == 1 else (dims[0] if dims else None)
        result = stats.get("status") or "missing"
        if chunks <= 0:
            result = "ok" if count == 0 else "dim_mismatch"
        return {
            "count": count,
            "chunks": chunks,
            "dim": dim,
            "models": models,
            "status": result,
        }

    def __repr__(self):
        return "<Collection %s @ %s>" % (self.collection_id, self.path)


def _new_store_meta(store_id, name):
    return {
        "format": STORE_FORMAT,
        "format_version": FORMAT_VERSION,
        "store_id": store_id,
        "name": name,
        "created_at": util.now_iso(),
        "app": {
            "min_reader_version": util.APP_VERSION,
            "writer_version": util.APP_VERSION,
        },
        "defaults": {
            "embedding": dict(DEFAULT_EMBEDDING),
            "rerank": dict(DEFAULT_RERANK),
        },
        "collections": [],
    }


class Store:
    def __init__(self, path, meta):
        self.path = os.path.realpath(path)
        self.meta = meta
        self._meta_mtime = self._stat_mtime()
        self._lock = threading.RLock()

    def _stat_mtime(self):
        try:
            return os.stat(self.meta_path).st_mtime
        except OSError:
            return None

    @property
    def meta_path(self):
        return os.path.join(self.path, ".kb-butler.json")

    @property
    def butler_dir(self):
        return os.path.join(self.path, ".kb-butler")

    @property
    def store_id(self):
        return self.meta.get("store_id")

    @property
    def name(self):
        return self.meta.get("name") or self.store_id

    @property
    def defaults(self):
        return self.meta.get("defaults") or {}

    @property
    def lock(self):
        return self._lock

    def exists(self):
        return os.path.isdir(self.path)

    # ---- 打开与校验 -------------------------------------------------

    @classmethod
    def open(cls, path):
        path = os.path.realpath(os.path.expanduser(path))
        meta_path = os.path.join(path, ".kb-butler.json")
        if not os.path.isdir(path):
            raise invalid_store("仓库目录不存在", {"path": path})
        if not os.path.isfile(meta_path):
            raise invalid_store(
                "不是知识管家仓库（缺少 .kb-butler.json）", {"path": path}
            )
        meta = util.read_json(meta_path, default=None)
        if not isinstance(meta, dict):
            raise invalid_store("仓库描述文件损坏，无法解析", {"path": meta_path})
        if meta.get("format") != STORE_FORMAT:
            raise invalid_store(
                "仓库格式不匹配（不是 knowledge-butler/store）",
                {"path": path, "format": meta.get("format")},
            )
        try:
            version = int(meta.get("format_version") or 0)
        except (TypeError, ValueError):
            version = -1
        if version > FORMAT_VERSION:
            raise invalid_store(
                "仓库格式版本更高，需要升级知识管家后再打开",
                {"path": path, "format_version": meta.get("format_version")},
            )
        if version < 1 or not isinstance(meta.get("store_id"), str):
            raise invalid_store("仓库描述缺少必要字段", {"path": path})
        store = cls(path, meta)
        store._ensure_layout()
        return store

    def reload_meta(self):
        """外部改动 .kb-butler.json 后按 mtime 重载（不改写文件）。"""
        mtime = self._stat_mtime()
        if mtime is not None and mtime != self._meta_mtime:
            raw = util.read_json(self.meta_path, default=None)
            if isinstance(raw, dict):
                self.meta = raw
                self._meta_mtime = mtime

    def write_meta(self):
        util.atomic_write_json(self.meta_path, self.meta, mode=0o600, backup=True)
        self._meta_mtime = self._stat_mtime()

    def _ensure_layout(self):
        util.ensure_dir(self.butler_dir, 0o700)
        for sub in ("trash", "locks"):
            util.ensure_dir(os.path.join(self.butler_dir, sub), 0o700)
        audit = os.path.join(self.butler_dir, "audit.log")
        if not os.path.exists(audit):
            util.atomic_write_text(audit, "", mode=0o600)

    # ---- collection -------------------------------------------------

    def _collection_dirs(self):
        out = []
        try:
            names = sorted(os.listdir(self.path))
        except OSError:
            return out
        for name in names:
            if name.startswith("."):
                continue
            full = os.path.join(self.path, name)
            if not os.path.isdir(full):
                continue
            if os.path.isfile(os.path.join(full, "collection.json")):
                out.append(full)
            elif any(
                os.path.isdir(os.path.join(full, x))
                for x in ("sources", "notes", "progress")
            ):
                # 目录存在但没 collection.json：视为“未注册 collection”，只读展示
                out.append(full)
        return out

    def collections(self):
        self.reload_meta()
        cached = {}
        for path in self._collection_dirs():
            meta = util.read_json(
                os.path.join(path, "collection.json"), default=None
            )
            if not isinstance(meta, dict) or meta.get("format") != COLLECTION_FORMAT:
                meta = {
                    "format": COLLECTION_FORMAT,
                    "format_version": FORMAT_VERSION,
                    "collection_id": os.path.basename(path),
                    "name": os.path.basename(path),
                    "description": "",
                    "unregistered": True,
                    "created_at": util.iso_of(os.path.getmtime(path)),
                }
            cached[path] = Collection(self, path, meta)
        return [cached[p] for p in sorted(cached)]

    def get_collection(self, selector):
        """按 id / 目录名 / 名称找 collection（大小写不敏感兜底）。"""
        if selector is None or selector == "":
            return self.default_collection()
        if not isinstance(selector, str):
            raise invalid_collection("collection 参数必须是字符串")
        if ".." in selector or "/" in selector or "\\" in selector:
            raise path_escape("collection 参数不能包含路径分隔符", {"collection": selector})
        cols = self.collections()
        for col in cols:
            if selector in (col.collection_id, os.path.basename(col.path)):
                return col
        for col in cols:
            if selector == col.name:
                return col
        lowered = selector.lower()
        for col in cols:
            if lowered in (
                str(col.collection_id).lower(),
                str(col.name).lower(),
                os.path.basename(col.path).lower(),
            ):
                return col
        return None

    def default_collection(self):
        cols = self.collections()
        if not cols:
            return None
        listed = [
            c.get("id")
            for c in (self.meta.get("collections") or [])
            if isinstance(c, dict)
        ]
        for cid in listed:
            for col in cols:
                if col.collection_id == cid:
                    return col
        return cols[0]

    def create_collection(self, name, description=""):
        self.reload_meta()
        name = (name or "").strip()
        if not name:
            raise invalid_collection("collection 名称不能为空")
        for col in self.collections():
            if col.name == name:
                raise invalid_collection(
                    "同名 collection 已存在", {"name": name}
                )
        base_id = util.slugify(name, fallback="collection", max_len=48)
        existing = {os.path.basename(p) for p in self._collection_dirs()}
        coll_id = util.unique_name(base_id, lambda key: key in existing)
        path = os.path.join(self.path, coll_id)
        util.ensure_dir(path, 0o700)
        for sub in ("sources", "extracted", "progress"):
            util.ensure_dir(os.path.join(path, sub), 0o700)
        meta = {
            "format": COLLECTION_FORMAT,
            "format_version": FORMAT_VERSION,
            "collection_id": coll_id,
            "name": name,
            "description": description or "",
            "created_at": util.now_iso(),
            "embedding": dict(DEFAULT_EMBEDDING),
            "rerank": dict(DEFAULT_RERANK),
            "default_line": None,
        }
        col = Collection(self, path, meta)
        util.atomic_write_json(
            col.collection_json, meta, mode=0o600, backup=True
        )
        # 先建好空索引，保证 upload/search 立刻可用（建表由首次连接触发）
        with col.db.connection():
            pass
        col.db.set_meta(last_indexed_at=util.now_iso())
        # 登记到 .kb-butler.json（仅展示）
        entry = {
            "id": coll_id,
            "name": name,
            "description": description or "",
        }
        entries = [
            e
            for e in (self.meta.get("collections") or [])
            if isinstance(e, dict) and e.get("id") != coll_id
        ]
        entries.append(entry)
        self.meta["collections"] = entries
        self.write_meta()
        return col

    def remove_collection_meta_entry(self, collection_id):
        entries = [
            e
            for e in (self.meta.get("collections") or [])
            if isinstance(e, dict) and e.get("id") != collection_id
        ]
        self.meta["collections"] = entries
        self.write_meta()

    # ---- 审计 -------------------------------------------------------

    def audit(self, event):
        """一行一条 JSON；绝不写正文/key（plan §7.4）。"""
        payload = dict(event or {})
        payload.setdefault("time", util.now_iso())
        payload.setdefault("store", self.store_id)
        line = util.json_dumps(payload) + "\n"
        path = os.path.join(self.butler_dir, "audit.log")
        try:
            with open(path, "a", encoding="utf-8") as fh:
                fh.write(line)
                fh.flush()
                os.fsync(fh.fileno())
            util.chmod_file(path, 0o600)
        except OSError:
            pass

    def __repr__(self):
        return "<Store %s @ %s>" % (self.store_id, self.path)


# ---------------------------------------------------------------------
# 仓库创建 / 检查
# ---------------------------------------------------------------------


def _dir_entries(path):
    try:
        return [n for n in os.listdir(path) if n != ".DS_Store"]
    except FileNotFoundError:
        return []


def inspect_store_path(raw_path):
    """不注册地检查一个路径，返回 API /stores/inspect 的 data。"""
    result = {
        "path": None,
        "exists": False,
        "valid": False,
        "writable": False,
    }
    try:
        path = util.checked_absolute_path(raw_path, "仓库路径")
    except Exception as exc:  # path_escape 等 → 以 exists=false 返回，不注册
        result["path"] = str(raw_path)
        result["error"] = getattr(exc, "message", str(exc))
        return result
    path = os.path.realpath(path)
    result["path"] = path
    result["exists"] = os.path.isdir(path)
    result["writable"] = os.access(
        path if result["exists"] else (os.path.dirname(path) or path), os.W_OK
    )
    if not result["exists"]:
        return result
    meta_path = os.path.join(path, ".kb-butler.json")
    if not os.path.isfile(meta_path):
        result["empty"] = not _dir_entries(path)
        if not result["empty"]:
            result["error"] = "目录非空且缺少 .kb-butler.json"
        return result
    try:
        store = Store.open(path)
    except Exception as exc:
        result["error"] = getattr(exc, "message", str(exc))
        return result
    result.update(
        {
            "valid": True,
            "store_id": store.store_id,
            "name": store.name,
            "format_version": store.meta.get("format_version"),
            "collections": [
                {
                    "id": c.collection_id,
                    "name": c.name,
                    "description": c.description,
                }
                for c in store.collections()
            ],
        }
    )
    return result


def create_store(raw_path, name=None, collections=None):
    """新建仓库：目标目录必须为空或只有 .DS_Store。"""
    path = util.checked_absolute_path(raw_path, "仓库路径")
    path = os.path.realpath(path)
    if os.path.exists(path) and not os.path.isdir(path):
        raise invalid_store("目标路径已存在且不是目录", {"path": path})
    if os.path.isdir(path):
        entries = _dir_entries(path)
        if os.path.isfile(os.path.join(path, ".kb-butler.json")):
            raise invalid_store(
                "该目录已经是知识管家仓库，请使用“加入”", {"path": path}
            )
        if entries:
            raise invalid_store(
                "目标目录非空，请换一个空目录（或使用“加入”已有仓库）",
                {"path": path, "entries": entries[:8]},
            )
    util.ensure_dir(path, 0o700)
    store_id = util.new_id("st", 8)
    store_name = (name or "").strip() or os.path.basename(path.rstrip(os.sep)) or "知识库"
    meta = _new_store_meta(store_id, store_name)
    util.atomic_write_json(
        os.path.join(path, ".kb-butler.json"), meta, mode=0o600, backup=True
    )
    store = Store(path, meta)
    store._ensure_layout()

    names = []
    if isinstance(collections, list):
        for item in collections:
            if isinstance(item, str) and item.strip():
                names.append(item.strip())
            elif isinstance(item, dict) and item.get("name"):
                names.append(str(item["name"]).strip())
    # 去重保序
    seen = set()
    names = [n for n in names if not (n in seen or seen.add(n))]
    if not names:
        names = ["默认合集"]
    created = []
    for coll_name in names:
        created.append(store.create_collection(coll_name, ""))

    store.reload_meta()
    return store, created


def join_store(raw_path):
    """加入现有仓库：只校验并注册，不写仓库内容。"""
    path = util.checked_absolute_path(raw_path, "仓库路径")
    return Store.open(path)
