"""跨 store 的全局笔记库。

笔记不归属于任何 store / collection：所有 store 共用 ``<runtime>/notes.sqlite``
与 ``<runtime>/notes/*.md``。资料库的 ``index.sqlite`` 只装 source；旧版留在
各 collection 里的笔记行会在服务启动时被清掉（用户已确认这些只是测试数据）。

文件仍是唯一真相：md 在前，SQLite 只是可重建投影。检索层只读这个库，
不会触碰任何资料库向量。
"""

import glob
import hashlib
import json
import math
import os
import shutil
import sqlite3
import threading
import time

from . import chunking, frontmatter, util
from .db import CollectionDB
from .errors import bad_request, conflict, not_found

NOTE_TYPES = ("concept", "session", "plan", "speculation", "answer")
NOTE_STATUSES = (
    "active",
    "open",
    "conjecture",
    "proposed",
    "refuted",
    "superseded",
    "archived",
)
INACTIVE_STATUSES = ("refuted", "superseded", "archived")
DEFAULT_TYPE = "concept"
DEFAULT_STATUS = "active"
MAX_TITLE = 200
MAX_DEDUPE_KEY = 128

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


def _like(value):
    escaped = (
        value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    )
    return "%" + escaped + "%"


def _validate_type(note_type):
    if note_type in (None, ""):
        return DEFAULT_TYPE
    if note_type not in NOTE_TYPES:
        raise bad_request(
            "笔记类型不支持",
            {"type": note_type, "allowed": list(NOTE_TYPES)},
        )
    return note_type


def _validate_title(title):
    title = (title or "").strip() if isinstance(title, str) else ""
    if not title:
        raise bad_request("笔记标题不能为空")
    if len(title) > MAX_TITLE:
        raise bad_request("笔记标题过长", {"max": MAX_TITLE})
    return title


def _validate_status(status):
    if status in (None, ""):
        return DEFAULT_STATUS
    if status not in NOTE_STATUSES:
        raise bad_request(
            "笔记状态不支持",
            {"status": status, "allowed": list(NOTE_STATUSES)},
        )
    return status


def _canonical_sources(values):
    """来源统一成 `slug` / `slug#p12` / `slug#heading`，去重保序。"""
    out = []
    seen = set()
    for item in values or []:
        if isinstance(item, dict):
            slug = str(item.get("slug") or "").strip()
            if not slug:
                continue
            page = item.get("page")
            heading = item.get("heading")
            if page is not None:
                ref = "%s#p%s" % (slug, int(page))
            elif heading:
                ref = "%s#%s" % (slug, str(heading).strip())
            else:
                ref = slug
        else:
            ref = str(item or "").strip()
            if ref.startswith("[[") and ref.endswith("]]"):
                ref = ref[2:-2]
            ref = ref.split("|", 1)[0].strip()
            if "#" in ref:
                slug, anchor = ref.split("#", 1)
                slug, anchor = slug.strip(), anchor.strip()
                if not slug or not anchor:
                    continue
                ref = "%s#%s" % (slug, anchor)
            elif not ref:
                continue
        if ref not in seen:
            seen.add(ref)
            out.append(ref)
    return out


def _source_rows(values):
    rows = []
    for ref in _canonical_sources(values):
        slug, _, anchor = ref.partition("#")
        page = None
        heading = None
        if anchor.startswith("p") and anchor[1:].isdigit():
            page = int(anchor[1:])
        elif anchor:
            heading = anchor
        rows.append((slug, page, heading, ref))
    return rows


def _body_citations(body):
    try:
        from . import note_text

        return note_text.citations(body or "")
    except Exception:
        return []


def _stored_sources(note_row):
    raw = (note_row or {}).get("sources_json")
    if isinstance(raw, list):
        return _canonical_sources(raw)
    try:
        data = json.loads(raw or "[]")
    except Exception:
        data = []
    return _canonical_sources(data if isinstance(data, list) else [])


def _doc_tags(doc):
    raw = (doc or {}).get("tags_json")
    try:
        data = json.loads(raw or "[]")
    except Exception:
        data = []
    return data if isinstance(data, list) else []


def _validate_dedupe_key(dedupe_key):
    if dedupe_key in (None, ""):
        return None
    if not isinstance(dedupe_key, str):
        raise bad_request(
            "dedupe_key 必须是字符串", {"type": type(dedupe_key).__name__}
        )
    key = dedupe_key.strip()
    if not key:
        return None
    if len(key) > MAX_DEDUPE_KEY:
        raise bad_request(
            "dedupe_key 过长", {"max": MAX_DEDUPE_KEY, "length": len(key)}
        )
    return key


def _file_text(meta, body):
    text = frontmatter.render(meta) + (body or "")
    if not text.endswith("\n"):
        text += "\n"
    return text


def _read_file(path):
    raw = util.read_text(path)
    try:
        meta, body, _ = frontmatter.parse(raw)
        return meta, body, raw, None
    except ValueError as exc:
        return {}, raw, raw, str(exc)


class _EmbedTarget:
    """ingest.embed_chunks 需要的最小 collection 形状。"""

    def __init__(self, owner):
        self.db = owner.db
        self.embedding = owner.embedding
        self.index_path = owner.db_path


class GlobalNotes:
    """一个 daemon 运行目录下唯一的全局笔记库。"""

    def __init__(self, runtime_dir, provider=None):
        self.runtime_dir = os.path.abspath(runtime_dir)
        self.notes_dir = os.path.join(self.runtime_dir, "notes")
        self.db_path = os.path.join(self.runtime_dir, "notes.sqlite")
        self.trash_dir = os.path.join(self.runtime_dir, ".kb-butler", "trash")
        self.provider = provider
        self._lock = threading.RLock()
        self.db = CollectionDB(self.db_path, "__global__", "__notes__")
        self.embedding = self._load_embedding()
        self.rerank = self._load_rerank()

    # ---- 配置 / 生命周期 -------------------------------------------

    def _load_embedding(self):
        cfg = dict(DEFAULT_EMBEDDING)
        try:
            data = util.read_json(os.path.join(self.runtime_dir, "notes.json")) or {}
        except Exception:
            data = {}
        if isinstance(data.get("embedding"), dict):
            cfg.update(data["embedding"])
        try:
            cfg["dim"] = int(cfg.get("dim") or DEFAULT_EMBEDDING["dim"])
        except (TypeError, ValueError):
            cfg["dim"] = DEFAULT_EMBEDDING["dim"]
        return cfg

    def _load_rerank(self):
        cfg = dict(DEFAULT_RERANK)
        try:
            data = util.read_json(os.path.join(self.runtime_dir, "notes.json")) or {}
        except Exception:
            data = {}
        if isinstance(data.get("rerank"), dict):
            cfg.update(data["rerank"])
        # 与 store.Collection.rerank 同一口径：字符串 "false" 必须解析成 False。
        cfg["enabled"] = util.coerce_bool(cfg.get("enabled"), True)
        return cfg

    def ensure(self):
        util.ensure_dir(self.runtime_dir, 0o700)
        util.ensure_dir(self.notes_dir, 0o700)
        # 触发建库/建 schema；空库也要有 meta，前端才能区分 missing/ok。
        meta = self.db.meta()
        if not meta.get("role"):
            self.db.set_meta(role="global-notes", layout="global", created_at=util.now_iso())
        if not meta.get("built_at"):
            self.db.set_meta(built_at=util.now_iso(), stale="0")
        with self.db.connection() as conn:
            conn.execute(
                "CREATE TABLE IF NOT EXISTS note_source ("
                " note_id TEXT NOT NULL REFERENCES doc(doc_id) ON DELETE CASCADE,"
                " slug TEXT NOT NULL, page INTEGER, heading TEXT, ref TEXT NOT NULL,"
                " PRIMARY KEY(note_id, slug, page, heading))"
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS note_source_slug ON note_source(slug, page)"
            )
            self._ensure_projection_schema(conn)
        return self

    def _ensure_projection_schema(self, conn):
        """link/claim 表；模块尚未存在时也不影响基础笔记。"""
        try:
            from . import note_links

            note_links.ensure_schema(conn)
        except Exception:
            pass
        try:
            from . import note_claims

            note_claims.ensure_schema(conn)
        except Exception:
            pass

    def close(self):
        self.db.close()

    def reset(self, move_files=True):
        """清空全局笔记库；move_files=True 时把 md 移进 trash。"""
        with self._lock:
            self.db.close()
            if move_files and os.path.isdir(self.notes_dir):
                dest = os.path.join(
                    self.trash_dir, "notes-reset-%d" % int(time.time())
                )
                util.ensure_dir(os.path.dirname(dest), 0o700)
                shutil.move(self.notes_dir, dest)
            elif os.path.isdir(self.notes_dir):
                shutil.rmtree(self.notes_dir)
            for suffix in ("", "-wal", "-shm"):
                try:
                    os.unlink(self.db_path + suffix)
                except FileNotFoundError:
                    pass
            self.db = CollectionDB(self.db_path, "__global__", "__notes__")
            self.ensure()
        return {"ok": True}

    # ---- 状态 -------------------------------------------------------

    def status(self):
        if not os.path.exists(self.db_path):
            return "missing"
        try:
            meta = self.db.meta()
        except Exception:
            return "stale"
        return "stale" if str(meta.get("stale") or "0") == "1" else "ok"

    def summary(self):
        status = self.status()
        if status == "missing":
            return {
                "index": "notes",
                "index_status": "missing",
                "notes": 0,
                "chunks": 0,
                "vectors": {"count": 0, "dim": None, "status": "missing"},
                "needs_embedding": False,
            }
        try:
            _docs, notes, chunks = self.db.counts()
            stats = self.db.vector_stats(
                current_model=self.embedding.get("model"),
                expected_dim=self.embedding.get("dim"),
            )
            meta = self.db.meta()
        except Exception:
            return {
                "index": "notes",
                "index_status": "stale",
                "notes": 0,
                "chunks": 0,
                "vectors": {"count": 0, "dim": None, "status": "stale"},
                "needs_embedding": True,
            }
        needs = bool(chunks) and int(stats.get("count") or 0) < int(chunks)
        return {
            "index": "notes",
            "index_status": status,
            "notes": int(notes),
            "chunks": int(chunks),
            "vectors": stats,
            "needs_embedding": needs,
            "built_at": meta.get("built_at"),
            "last_indexed_at": meta.get("last_indexed_at"),
        }

    # ---- 路径 / 文件 ------------------------------------------------

    def _dir(self):
        util.ensure_dir(self.notes_dir, 0o700)
        return self.notes_dir

    def _slug_exists(self, slug):
        if os.path.exists(os.path.join(self.notes_dir, slug + ".md")):
            return True
        try:
            return self.db.doc_by_slug(slug) is not None
        except Exception:
            return False

    def _path_of(self, doc):
        rel = doc.get("rel_path") or ("notes/%s.md" % doc.get("slug"))
        return util.safe_join(self.runtime_dir, rel)

    # ---- 索引 -------------------------------------------------------

    def _index_note(
        self,
        doc_id,
        slug,
        title,
        body,
        rel_path,
        note_type,
        tags,
        rev,
        created_at,
        updated_at,
        status="ok",
        sources=None,
        note_status=DEFAULT_STATUS,
        read_error=None,
        provider=None,
        handle=None,
        dedupe_key=None,
    ):
        parsed = chunking.build_note_chunks(body)
        sha = util.sha256_text(body)
        meta_json = {"read_error": read_error} if read_error else {}
        chunks = list(parsed["chunks"])
        head_text = title
        if tags:
            head_text += "\n" + " ".join(tags)
        chunks.insert(
            0,
            {
                "page": None,
                "heading": "标题",
                "char_start": 0,
                "char_end": 0,
                "text": head_text,
            },
        )
        source_refs = _canonical_sources(
            list(sources or []) + _body_citations(body)
        )
        with self.db.tx() as conn:
            row = self.db.doc(doc_id, conn)
            if row is None:
                conn.execute(
                    "INSERT INTO doc(doc_id, kind, slug, title, rel_path, source_path,"
                    " format, sha256, chars, pages, status, line_id, note_type,"
                    " tags_json, meta_json, created_at, updated_at)"
                    " VALUES(?, 'note', ?, ?, ?, NULL, 'md', ?, ?, 0, ?, NULL, ?, ?, ?, ?, ?)",
                    (
                        doc_id,
                        slug,
                        title,
                        rel_path,
                        sha,
                        parsed["chars"],
                        status,
                        note_type,
                        util.json_dumps(tags),
                        util.json_dumps(meta_json),
                        created_at,
                        updated_at,
                    ),
                )
            else:
                conn.execute(
                    "UPDATE doc SET slug=?, title=?, rel_path=?, sha256=?, chars=?,"
                    " status=?, note_type=?, tags_json=?, meta_json=?, updated_at=?"
                    " WHERE doc_id=?",
                    (
                        slug,
                        title,
                        rel_path,
                        sha,
                        parsed["chars"],
                        status,
                        note_type,
                        util.json_dumps(tags),
                        util.json_dumps(meta_json),
                        updated_at,
                        doc_id,
                    ),
                )
            conn.execute("DELETE FROM chunk WHERE doc_id=?", (doc_id,))
            self.db.insert_chunks(doc_id, chunks, conn)
            conn.execute(
                "INSERT INTO note(note_id, rev, created_at, updated_at,"
                " sources_json, status)"
                " VALUES(?, ?, ?, ?, ?, ?)"
                " ON CONFLICT(note_id) DO UPDATE SET rev=excluded.rev,"
                " updated_at=excluded.updated_at,"
                " sources_json=excluded.sources_json, status=excluded.status",
                (
                    doc_id,
                    int(rev),
                    created_at,
                    updated_at,
                    util.json_dumps(source_refs),
                    _validate_status(note_status),
                ),
            )
            conn.execute("DELETE FROM note_source WHERE note_id=?", (doc_id,))
            for src_slug, page, heading, ref in _source_rows(source_refs):
                conn.execute(
                    "INSERT OR IGNORE INTO note_source"
                    "(note_id, slug, page, heading, ref) VALUES(?,?,?,?,?)",
                    (doc_id, src_slug, page, heading, ref),
                )
            if dedupe_key:
                self.db.set_note_dedupe_key(doc_id, dedupe_key, conn)
            self._replace_projections(conn, doc_id, body, updated_at)
        self.db.set_meta(built_at=util.now_iso(), stale="0")
        if provider is not None and getattr(provider, "has_key", False):
            from . import ingest as ingest_mod

            ok = ingest_mod.embed_chunks(
                _EmbedTarget(self), doc_id, provider, handle
            )
            if not ok:
                self.db.set_meta(stale="1")
        return parsed["chars"]

    def _replace_projections(self, conn, doc_id, body, now):
        try:
            from . import note_links

            note_links.replace_links(conn, doc_id, body, now)
        except Exception:
            pass
        try:
            from . import note_claims

            note_claims.replace_claims(conn, doc_id, body, now)
        except Exception:
            pass

    # ---- 重建 -------------------------------------------------------

    def rebuild(self, provider=None, handle=None, vectors=True):
        """从 md 重建 SQLite 投影；md 是唯一真相，索引可随时丢弃。"""
        self._dir()
        seen = set()
        had_error = False
        for path in sorted(glob.glob(os.path.join(self.notes_dir, "*.md"))):
            raw = util.read_text(path)
            read_error = None
            try:
                meta, body, _raw = frontmatter.parse(raw)
                read_error = None
            except ValueError as exc:
                meta, body, read_error = {}, raw, str(exc)
                had_error = True
            slug = os.path.splitext(os.path.basename(path))[0]
            doc_id = meta.get("id") if isinstance(meta.get("id"), str) else None
            if not doc_id:
                # 外部编辑器新建的 md 可能没有 id；用 slug 派生一个稳定 id，
                # 避免每次 rebuild 都生成新 note_id 让引用断链。
                doc_id = "n" + hashlib.sha256(slug.encode("utf-8")).hexdigest()[:10]
            note_type = meta.get("type") if meta.get("type") in NOTE_TYPES else DEFAULT_TYPE
            rev = util.int_or(meta.get("rev"), 1)
            created = meta.get("created") or util.now_iso()
            updated = meta.get("updated") or created
            tags = util.coerce_str_list(meta.get("tags"))
            note_status = _validate_status(meta.get("status"))
            sources = _canonical_sources(
                util.coerce_str_list(meta.get("sources")) + _body_citations(body)
            )
            self._index_note(
                doc_id,
                slug,
                meta.get("title") or slug,
                body,
                "notes/%s.md" % slug,
                note_type,
                tags,
                rev,
                created,
                updated,
                status="error" if read_error else "ok",
                note_status=note_status,
                sources=sources,
                read_error=read_error,
                provider=provider if vectors else None,
                handle=handle,
            )
            seen.add(doc_id)
        with self.db.connection() as conn:
            old = [
                row["doc_id"]
                for row in conn.execute(
                    "SELECT doc_id FROM doc WHERE kind='note'"
                ).fetchall()
            ]
        for doc_id in old:
            if doc_id not in seen:
                self.db.delete_doc(doc_id)
        self.db.set_meta(
            built_at=util.now_iso(),
            # 投影重建成功就是 fresh；未请求向量只是 needs_embedding，
            # 不能把整个索引标成 stale，否则每次快重建都会诱导全量重嵌。
            stale="1" if had_error else "0",
        )
        return {"notes": len(seen), "vectors": bool(vectors)}

    # ---- CRUD -------------------------------------------------------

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
        sql = (
            "SELECT d.doc_id, d.slug, d.title, d.note_type, d.tags_json,"
            " d.created_at, d.updated_at, n.rev, n.dedupe_key, n.status"
            " FROM doc d JOIN note n ON n.note_id = d.doc_id WHERE d.kind='note'"
        )
        params = []
        if note_type:
            sql += " AND d.note_type=?"
            params.append(note_type)
        if status:
            sql += " AND n.status=?"
            params.append(_validate_status(status))
        elif not include_inactive:
            sql += " AND n.status NOT IN ('refuted','superseded','archived')"
        if q:
            sql += " AND (d.title LIKE ? ESCAPE '\\' OR d.doc_id IN"
            sql += " (SELECT doc_id FROM chunk WHERE text LIKE ? ESCAPE '\\'))"
            pattern = _like(q)
            params.extend([pattern, pattern])
        sql += " ORDER BY d.updated_at DESC, d.slug"
        with self._lock:
            with self.db.connection() as conn:
                rows = conn.execute(sql, params).fetchall()
        out = []
        for row in rows:
            try:
                tags = json.loads(row["tags_json"] or "[]")
            except Exception:
                tags = []
            if not isinstance(tags, list):
                tags = []
            if tag and tag not in tags:
                continue
            out.append(
                {
                    "note_id": row["doc_id"],
                    "slug": row["slug"],
                    "title": row["title"],
                    "type": row["note_type"],
                    "tags": tags,
                    "rev": util.int_or(row["rev"], 1),
                    "created_at": row["created_at"],
                    "updated_at": row["updated_at"],
                    "dedupe_key": row["dedupe_key"],
                    "status": row["status"] or DEFAULT_STATUS,
                }
            )
        total = len(out)
        return out[offset : offset + limit], total

    def _doc_row(self, note_id):
        row = self.db.doc(note_id)
        if row is None or row.get("kind") != "note":
            raise not_found("笔记不存在", {"note_id": note_id})
        return row

    def get_note_by_slug(self, slug):
        with self.db.connection() as conn:
            row = conn.execute(
                "SELECT doc_id FROM doc WHERE kind='note' AND slug=?",
                (slug,),
            ).fetchone()
        if row is None:
            raise not_found("笔记不存在", {"slug": slug})
        return self.get_note(row["doc_id"])

    def get_note(self, note_id):
        with self._lock:
            return self._get_note(note_id)

    def _get_note(self, note_id):
        doc = self._doc_row(note_id)
        path = self._path_of(doc)
        if not os.path.isfile(path):
            raise not_found(
                "笔记文件不存在", {"note_id": note_id, "path": doc.get("rel_path")}
            )
        meta, body, _raw, error = _read_file(path)
        note_row = self.db.note_row(note_id) or {}
        rev = meta.get("rev")
        if not isinstance(rev, int):
            rev = util.int_or(note_row.get("rev"), 1)
        payload = {
            "note_id": note_id,
            "slug": doc.get("slug"),
            "title": meta.get("title") or doc.get("title"),
            "type": doc.get("note_type"),
            "tags": util.coerce_str_list(meta.get("tags") or _doc_tags(doc)),
            "body": body,
            "frontmatter": meta,
            "rev": rev,
            "created_at": meta.get("created") or doc.get("created_at"),
            "updated_at": meta.get("updated") or doc.get("updated_at"),
            "path": path,
            "status": note_row.get("status") or meta.get("status") or DEFAULT_STATUS,
            "doc_status": doc.get("status") or "ok",
            "sources": _stored_sources(note_row)
            or _canonical_sources(
                util.coerce_str_list(meta.get("sources")) + _body_citations(body)
            ),
        }
        if error:
            payload["read_error"] = error
        try:
            payload["links"] = self.outgoing(note_id)
            payload["backlinks"] = self.backlinks(doc.get("slug"))
        except Exception:
            payload["links"] = []
            payload["backlinks"] = []
        try:
            payload["claims"] = self.claims_for_note(note_id)
        except Exception:
            payload["claims"] = []
        return payload

    def create_note(
        self,
        title,
        body="",
        note_type=None,
        tags=None,
        sources=None,
        status=None,
        provider=None,
        handle=None,
        dedupe_key=None,
    ):
        title = _validate_title(title)
        note_type = _validate_type(note_type)
        status = _validate_status(status)
        if body is None:
            body = ""
        if not isinstance(body, str):
            raise bad_request("笔记正文必须是字符串")
        tag_list = util.coerce_str_list(tags)
        source_refs = _canonical_sources(
            list(sources or []) + _body_citations(body)
        )
        dedupe_key = _validate_dedupe_key(dedupe_key)

        with self._lock:
            if dedupe_key:
                existing = self.db.note_by_dedupe_key(dedupe_key)
                if existing is not None:
                    return {
                        "note_id": existing["note_id"],
                        "duplicate_of": True,
                        "rev": util.int_or(existing.get("rev"), 1),
                    }
            self._dir()
            slug = util.unique_name(
                util.slugify(title, fallback="note", max_len=60),
                lambda key: self._slug_exists(key),
            )
            note_id = util.new_id("n", 10)
            now = util.now_iso()
            meta = {
                "id": note_id,
                "title": title,
                "type": note_type,
                "tags": tag_list,
                "sources": source_refs,
                "status": status,
                "created": now,
                "updated": now,
                "rev": 1,
            }
            rel_path = "notes/%s.md" % slug
            path = util.safe_join(self.runtime_dir, rel_path)
            util.atomic_write_text(path, _file_text(meta, body), mode=0o600, backup=True)
            try:
                self._index_note(
                    note_id,
                    slug,
                    title,
                    body,
                    rel_path,
                    note_type,
                    tag_list,
                    1,
                    now,
                    now,
                    note_status=status,
                    sources=source_refs,
                    provider=provider,
                    handle=handle,
                    dedupe_key=dedupe_key,
                )
            except sqlite3.IntegrityError as exc:
                if not dedupe_key or "note.dedupe_key" not in str(exc):
                    raise
                existing = self.db.note_by_dedupe_key(dedupe_key)
                if existing is None:
                    raise
                try:
                    os.unlink(path)
                except OSError:
                    pass
                return {
                    "note_id": existing["note_id"],
                    "duplicate_of": True,
                    "rev": util.int_or(existing.get("rev"), 1),
                }
            return {
                "note_id": note_id,
                "slug": slug,
                "title": title,
                "rev": 1,
                "status": status,
                "sources": source_refs,
                "path": path,
                "duplicate_of": False,
            }

    def update_note(
        self,
        note_id,
        body=None,
        base_rev=None,
        title=None,
        tags=None,
        note_type=None,
        sources=None,
        status=None,
        provider=None,
        handle=None,
    ):
        if not isinstance(base_rev, int) or isinstance(base_rev, bool):
            raise bad_request("缺少或非法的 base_rev")
        if body is not None and not isinstance(body, str):
            raise bad_request("笔记正文必须是字符串")
        if title is None and body is None and tags is None and note_type is None and sources is None and status is None:
            raise bad_request("没有要修改的字段")
        with self._lock:
            doc = self._doc_row(note_id)
            path = self._path_of(doc)
            if not os.path.isfile(path):
                raise not_found(
                    "笔记文件不存在", {"note_id": note_id, "path": doc.get("rel_path")}
                )
            meta, old_body, _raw, error = _read_file(path)
            if error:
                raise conflict(
                    "笔记 frontmatter 已损坏，拒绝自动改写，请先人工修复",
                    {"note_id": note_id, "reason": error},
                )
            current = meta.get("rev")
            if not isinstance(current, int):
                current = util.int_or((self.db.note_row(note_id) or {}).get("rev"), 1)
            if current != base_rev:
                raise conflict(
                    "笔记已被修改，请基于最新版本重试",
                    {"note_id": note_id, "current_rev": current, "base_rev": base_rev},
                )
            now = util.now_iso()
            new_meta = dict(meta)
            new_meta["id"] = note_id
            new_meta["updated"] = now
            new_meta["rev"] = current + 1
            new_meta.setdefault("created", doc.get("created_at") or now)
            new_body = old_body if body is None else body
            if title is not None:
                new_meta["title"] = _validate_title(title)
            if tags is not None:
                new_meta["tags"] = util.coerce_str_list(tags)
            if note_type is not None:
                new_meta["type"] = _validate_type(note_type)
            if status is not None:
                new_meta["status"] = _validate_status(status)
            new_meta.setdefault("status", DEFAULT_STATUS)
            if sources is not None:
                source_refs = _canonical_sources(
                    list(sources) + _body_citations(new_body)
                )
            else:
                source_refs = _canonical_sources(
                    util.coerce_str_list(new_meta.get("sources"))
                    + _body_citations(new_body)
                )
            new_meta["sources"] = source_refs
            # 全局笔记不再保留资料库归属；旧文件里遗留的键顺手清掉。
            new_meta.pop("collection", None)
            new_meta.pop("line", None)
            content_changed = body is not None or title is not None or tags is not None
            util.atomic_write_text(
                path, _file_text(new_meta, new_body), mode=0o600, backup=True
            )
            tags = util.coerce_str_list(new_meta.get("tags"))
            note_type = new_meta.get("type") or doc.get("note_type") or DEFAULT_TYPE
            note_status = _validate_status(new_meta.get("status"))
            self._index_note(
                note_id,
                doc["slug"],
                new_meta.get("title") or doc["title"],
                new_body,
                doc.get("rel_path") or ("notes/%s.md" % doc["slug"]),
                note_type,
                tags,
                current + 1,
                new_meta.get("created") or doc.get("created_at") or now,
                now,
                sources=source_refs,
                note_status=note_status,
                provider=provider if content_changed else None,
                handle=handle,
            )
            return {
                "note_id": note_id,
                "rev": current + 1,
                "title": new_meta.get("title"),
                "status": note_status,
            }

    def delete_note(self, note_id, base_rev=None):
        with self._lock:
            doc = self._doc_row(note_id)
            if base_rev is not None:
                row = self.db.note_row(note_id) or {}
                current = util.int_or(row.get("rev"), 1)
                if current != base_rev:
                    raise conflict(
                        "笔记已被修改，请基于最新版本重试",
                        {
                            "note_id": note_id,
                            "current_rev": current,
                            "base_rev": base_rev,
                        },
                    )
            path = self._path_of(doc)
            moved_from = None
            moved_to = None
            if os.path.isfile(path):
                dest_dir = os.path.join(self.trash_dir, "notes")
                util.ensure_dir(dest_dir, 0o700)
                dest = os.path.join(
                    dest_dir,
                    "%s-%s.md" % (doc.get("slug") or note_id, int(time.time())),
                )
                shutil.move(path, dest)
                moved_from, moved_to = path, dest
            try:
                with self.db.tx() as conn:
                    # dst_note_id 没有外键；删除目标后保留正文里的 [[slug]]，
                    # 但清掉指向已删笔记的旧 id，避免留下悬空的行内 id。
                    conn.execute(
                        "UPDATE note_link SET dst_note_id=NULL WHERE dst_note_id=?",
                        (note_id,),
                    )
                    self.db.delete_doc(note_id, conn)
            except Exception:
                # 文件已先移走；数据库删除失败时把文件放回，避免“文件在回收站、
                # 索引里还留着”的半删状态。放回失败只能让异常继续冒泡。
                if moved_from and moved_to and os.path.isfile(moved_to):
                    shutil.move(moved_to, moved_from)
                raise
            self.db.set_meta(built_at=util.now_iso(), stale="0")
            return {"deleted": True, "note_id": note_id}

    def list_trash(self, limit=100):
        out = []
        base = os.path.join(self.trash_dir, "notes")
        if os.path.isdir(base):
            for name in sorted(os.listdir(base), reverse=True):
                if not name.endswith(".md"):
                    continue
                path = os.path.join(base, name)
                try:
                    st = os.stat(path)
                except OSError:
                    continue
                meta, body, _raw, error = _read_file(path)
                out.append(
                    {
                        "name": name,
                        "title": meta.get("title") or name[:-3],
                        "size": st.st_size,
                        "deleted_at": time.strftime(
                            "%Y-%m-%dT%H:%M:%S", time.localtime(st.st_mtime)
                        ),
                        "read_error": error,
                        "body_chars": len(body),
                    }
                )
                if len(out) >= limit:
                    break
        return out

    def restore_note(self, trash_name, provider=None, handle=None):
        name = os.path.basename(str(trash_name or ""))
        if (
            not isinstance(name, str)
            or not name
            or name != trash_name
            or not name.endswith(".md")
        ):
            raise bad_request("非法的回收站文件名", {"name": trash_name})
        path = util.safe_join(os.path.join(self.trash_dir, "notes"), name)
        if not os.path.isfile(path):
            raise not_found("回收站里没有这个笔记", {"name": name})
        raw = util.read_text(path)
        try:
            meta, body, _raw = frontmatter.parse(raw)
        except ValueError as exc:
            raise bad_request("回收站笔记 frontmatter 已损坏", {"reason": str(exc)})
        title = _validate_title(meta.get("title") or name[:-3])
        base_slug = util.slugify(title, fallback="note", max_len=60)
        with self._lock:
            self._dir()
            slug = util.unique_name(base_slug, self._slug_exists)
            note_id = meta.get("id") if isinstance(meta.get("id"), str) else None
            if not note_id or self.db.doc(note_id) is not None:
                note_id = util.new_id("n", 10)
            now = util.now_iso()
            note_meta = dict(meta)
            note_meta["id"] = note_id
            note_meta["title"] = title
            note_meta.setdefault("type", DEFAULT_TYPE)
            note_meta.setdefault("created", now)
            note_meta["updated"] = now
            note_meta["rev"] = util.int_or(meta.get("rev"), 1) + 1
            note_meta.setdefault("status", DEFAULT_STATUS)
            note_meta.pop("collection", None)
            note_meta.pop("line", None)
            note_meta["sources"] = _canonical_sources(
                util.coerce_str_list(note_meta.get("sources"))
                + _body_citations(body)
            )
            rel_path = "notes/%s.md" % slug
            dest = util.safe_join(self.runtime_dir, rel_path)
            util.atomic_write_text(
                dest, _file_text(note_meta, body), mode=0o600, backup=False
            )
            self._index_note(
                note_id,
                slug,
                title,
                body,
                rel_path,
                _validate_type(note_meta.get("type")),
                util.coerce_str_list(note_meta.get("tags")),
                note_meta["rev"],
                note_meta.get("created"),
                now,
                note_status=_validate_status(note_meta.get("status")),
                sources=note_meta["sources"],
                provider=provider,
                handle=handle,
            )
            os.unlink(path)
            return {
                "restored": True,
                "note_id": note_id,
                "slug": slug,
                "rev": note_meta["rev"],
            }

    def import_notes(self, path, dry_run=True, provider=None, handle=None):
        """从本地 md 文件/目录导入；dry_run 只报告，不写。"""
        if not isinstance(path, str) or not path.strip():
            raise bad_request("缺少导入路径")
        root = os.path.abspath(os.path.expanduser(path.strip()))
        if os.path.isdir(root):
            files = sorted(glob.glob(os.path.join(root, "**", "*.md"), recursive=True))
        elif os.path.isfile(root):
            files = [root]
        else:
            raise bad_request("导入路径不存在", {"path": root})
        report = {
            "path": root,
            "dry_run": bool(dry_run),
            "seen": len(files),
            "imported": [],
            "conflicts": [],
            "invalid": [],
            "dedupe_conflicts": [],
        }
        for file_path in files:
            try:
                raw = util.read_text(file_path)
                meta, body, _raw = frontmatter.parse(raw)
            except Exception as exc:
                report["invalid"].append(
                    {"path": file_path, "reason": str(exc)}
                )
                continue
            title = (meta.get("title") or os.path.splitext(os.path.basename(file_path))[0]).strip()
            if not title:
                report["invalid"].append(
                    {"path": file_path, "reason": "title 为空"}
                )
                continue
            note_type = meta.get("type")
            if note_type not in (None, "") and note_type not in NOTE_TYPES:
                report["invalid"].append(
                    {"path": file_path, "reason": "未知 type: %s" % note_type}
                )
                continue
            note_status = meta.get("status")
            if note_status not in (None, "") and note_status not in NOTE_STATUSES:
                report["invalid"].append(
                    {"path": file_path, "reason": "未知 status: %s" % note_status}
                )
                continue
            requested_slug = os.path.splitext(os.path.basename(file_path))[0]
            requested_id = meta.get("id") if isinstance(meta.get("id"), str) else None
            dedupe_key = _validate_dedupe_key(meta.get("dedupe_key"))
            if dedupe_key and self.db.note_by_dedupe_key(dedupe_key) is not None:
                report["dedupe_conflicts"].append(
                    {"path": file_path, "dedupe_key": dedupe_key}
                )
                continue
            if requested_id and self.db.doc(requested_id) is not None:
                report["conflicts"].append(
                    {"path": file_path, "reason": "id 已存在", "id": requested_id}
                )
                continue
            if requested_slug and self._slug_exists(requested_slug):
                # 同名文件不覆盖；导入时生成唯一 slug。
                requested_slug = None
            if dry_run:
                report["imported"].append(
                    {
                        "path": file_path,
                        "title": title,
                        "slug": requested_slug,
                        "id": requested_id,
                    }
                )
                continue
            with self._lock:
                self._dir()
                slug = util.unique_name(
                    util.slugify(requested_slug or title, fallback="note", max_len=60),
                    self._slug_exists,
                )
                note_id = requested_id or util.new_id("n", 10)
                now = util.now_iso()
                imp_meta = dict(meta)
                imp_meta["id"] = note_id
                imp_meta["title"] = _validate_title(title)
                imp_meta.setdefault("type", DEFAULT_TYPE)
                imp_meta.setdefault("status", DEFAULT_STATUS)
                imp_meta.setdefault("created", now)
                imp_meta["updated"] = now
                imp_meta.setdefault("rev", 1)
                imp_meta.pop("collection", None)
                imp_meta.pop("line", None)
                imp_meta["sources"] = _canonical_sources(
                    util.coerce_str_list(imp_meta.get("sources"))
                    + _body_citations(body)
                )
                rel_path = "notes/%s.md" % slug
                dest = util.safe_join(self.runtime_dir, rel_path)
                util.atomic_write_text(
                    dest, _file_text(imp_meta, body), mode=0o600, backup=False
                )
                try:
                    self._index_note(
                        note_id,
                        slug,
                        imp_meta["title"],
                        body,
                        rel_path,
                        _validate_type(imp_meta.get("type")),
                        util.coerce_str_list(imp_meta.get("tags")),
                        util.int_or(imp_meta.get("rev"), 1),
                        imp_meta["created"],
                        now,
                        note_status=_validate_status(imp_meta.get("status")),
                        sources=imp_meta["sources"],
                        provider=provider,
                        handle=handle,
                        dedupe_key=dedupe_key,
                    )
                except Exception:
                    try:
                        os.unlink(dest)
                    except OSError:
                        pass
                    raise
                report["imported"].append(
                    {
                        "path": file_path,
                        "note_id": note_id,
                        "slug": slug,
                        "title": imp_meta["title"],
                    }
                )
        return report

    def resolve_ref(self, ref):
        raw = str(ref or "").strip()
        if raw.startswith("[[") and raw.endswith("]]"):
            raw = raw[2:-2]
        raw = raw.split("|", 1)[0].strip()
        slug = raw.split("#", 1)[0].strip()
        if not slug:
            raise bad_request("缺少引用 slug")
        note = self.get_note_by_slug(slug)
        return {
            "kind": "note",
            "note_id": note["note_id"],
            "slug": note["slug"],
            "title": note["title"],
            "citation": "[[%s]]" % note["slug"],
        }

    # ---- 单块读取 ---------------------------------------------------

    def get_chunk(self, chunk_id):
        with self.db.connection() as conn:
            if isinstance(chunk_id, str) and chunk_id.startswith("ck_"):
                row = conn.execute(
                    "SELECT c.id AS chunk_id, c.uid AS chunk_uid, c.doc_id,"
                    " c.page, c.heading, c.text, c.char_start, c.char_end,"
                    " d.slug, d.title, d.kind"
                    " FROM chunk c JOIN doc d ON d.doc_id=c.doc_id"
                    " WHERE c.uid=? AND d.kind='note'",
                    (chunk_id,),
                ).fetchone()
            else:
                try:
                    cid = int(chunk_id)
                except (TypeError, ValueError):
                    raise bad_request("非法的 chunk 句柄", {"chunk_uid": chunk_id})
                row = conn.execute(
                    "SELECT c.id AS chunk_id, c.uid AS chunk_uid, c.doc_id,"
                    " c.page, c.heading, c.text, c.char_start, c.char_end,"
                    " d.slug, d.title, d.kind"
                    " FROM chunk c JOIN doc d ON d.doc_id=c.doc_id"
                    " WHERE c.id=? AND d.kind='note'",
                    (cid,),
                ).fetchone()
        if row is None:
            raise not_found("笔记片段不存在", {"chunk_id": chunk_id})
        return {
            "chunk_id": row["chunk_id"],
            "chunk_uid": row["chunk_uid"],
            "doc_id": row["doc_id"],
            "slug": row["slug"],
            "title": row["title"],
            "page": None,
            "heading": row["heading"],
            "text": row["text"],
            "char_start": row["char_start"],
            "char_end": row["char_end"],
            "citation": "[[%s]]" % row["slug"],
            "index": "notes",
        }

    # ---- 检索 -------------------------------------------------------

    def search(
        self,
        query,
        k=6,
        mode="hybrid",
        debug=False,
        include_inactive=False,
        status=None,
        expand_links=False,
    ):
        # 读快照、向量打分与 rerank 必须对 reset/rebuild 原子，否则会读到
        # 「一半旧一半新」的索引。RLock 允许内部再取同一把锁。
        with self._lock:
            return self._search_impl(
                query,
                k=k,
                mode=mode,
                debug=debug,
                include_inactive=include_inactive,
                status=status,
                expand_links=expand_links,
            )

    def _search_impl(
        self,
        query,
        k=6,
        mode="hybrid",
        debug=False,
        include_inactive=False,
        status=None,
        expand_links=False,
    ):
        query = (query or "").strip()
        if not query:
            raise bad_request("缺少查询词 q")
        if mode not in ("hybrid", "keyword", "vector"):
            raise bad_request(
                "不支持的检索模式",
                {"mode": mode, "allowed": ["hybrid", "keyword", "vector"]},
            )
        k = max(1, min(int(k or 6), 50))
        started = time.time()
        degraded = []
        if self.status() == "missing":
            return {
                "query": query,
                "index": "notes",
                "degraded": ["notes_index_missing"],
                "elapsed_ms": 0,
                "results": [],
            }
        if self.status() == "stale":
            degraded.append("stale_index")
        terms = _query_terms(query)
        if not terms and mode == "keyword":
            return {
                "query": query,
                "index": "notes",
                "degraded": ["no_match"],
                "elapsed_ms": int((time.time() - started) * 1000),
                "results": [],
            }
        note_status = _validate_status(status) if status else None
        scores = {}
        rows = {}
        with self._lock:
            with self.db.connection() as conn:
                clauses = []
                params = []
                for term in terms:
                    pattern = _like(term)
                    clauses.append(
                        "(d.title LIKE ? ESCAPE '\\' OR c.text LIKE ? ESCAPE '\\')"
                    )
                    params.extend([pattern, pattern])
                where_sql = " WHERE d.kind='note'"
                if clauses:
                    where_sql += " AND (" + " OR ".join(clauses) + ")"
                sql = (
                    "SELECT c.id AS chunk_id, c.uid AS chunk_uid, c.doc_id,"
                    " c.page, c.heading, c.text, c.char_start, c.char_end,"
                    " d.slug, d.title, n.status AS note_status"
                    " FROM chunk c JOIN doc d ON d.doc_id=c.doc_id"
                    " JOIN note n ON n.note_id=d.doc_id"
                    + where_sql
                )
                if note_status:
                    sql += " AND n.status=?"
                    params.append(note_status)
                elif not include_inactive:
                    sql += " AND n.status NOT IN ('refuted','superseded','archived')"
                found = (
                    []
                    if mode == "vector" or not terms
                    else conn.execute(sql, params).fetchall()
                )
                q_lower = query.lower()
                for row in found:
                    text = (row["text"] or "").lower()
                    title = (row["title"] or "").lower()
                    score = 0.0
                    if q_lower and q_lower in title:
                        score += 8.0
                    if q_lower and q_lower in text:
                        score += 6.0
                    matched = 0
                    for term in terms:
                        needle = term.lower()
                        if needle in title:
                            score += 2.0
                            matched += 1
                        elif needle in text:
                            score += 1.0
                            matched += 1
                    if matched:
                        score += matched * 0.5
                    if score <= 0:
                        continue
                    cid = row["chunk_id"]
                    scores[cid] = score
                    rows[cid] = dict(row)
        vector_debug = None
        if mode in ("hybrid", "vector"):
            if self.provider is None or not getattr(self.provider, "has_key", False):
                degraded.append("no-embedding")
            else:
                try:
                    vector_debug = self._vector_scores(
                        query,
                        scores,
                        rows,
                        include_inactive=include_inactive,
                        status=note_status,
                    )
                    if not vector_debug["eligible"]:
                        degraded.append(
                            "vector_below_threshold"
                            if vector_debug["candidates"]
                            else "vector_no_match"
                        )
                except Exception:
                    degraded.append("no-embedding")
        # 一个笔记只留最高分 chunk
        per_doc = {}
        for cid, score in scores.items():
            row = rows.get(cid)
            if row is None:
                continue
            doc_id = row["doc_id"]
            if doc_id not in per_doc or score > per_doc[doc_id][0]:
                per_doc[doc_id] = (score, row)
        if expand_links and per_doc:
            seed = sorted(per_doc.values(), key=lambda item: item[0], reverse=True)[:8]
            for base_score, base_row in seed:
                try:
                    related = self.related(base_row["doc_id"], limit=8)
                except Exception:
                    related = []
                for item in related:
                    doc_id = item.get("note_id")
                    if not doc_id or doc_id in per_doc:
                        continue
                    try:
                        one = self._first_chunk(
                            doc_id, include_inactive=include_inactive, status=note_status
                        )
                    except Exception:
                        one = None
                    if one:
                        per_doc[doc_id] = (base_score * 0.4, one)
        ranked = sorted(per_doc.values(), key=lambda item: item[0], reverse=True)
        ranked = ranked[: min(24, max(k, 8))]
        if not ranked:
            degraded.append("no_match")
            return {
                "query": query,
                "index": "notes",
                "degraded": _uniq(degraded),
                "elapsed_ms": int((time.time() - started) * 1000),
                "results": [],
            }
        top = None
        if (
            mode != "keyword"
            and self.rerank.get("enabled", True)
            and self.provider is not None
            and getattr(self.provider, "has_key", False)
        ):
            try:
                documents = [
                    ((row.get("title") or "") + "\n" + (row.get("text") or ""))[:4000]
                    for _score, row in ranked
                ]
                reranked = self.provider.rerank(
                    query,
                    documents,
                    top_n=min(k, len(documents)),
                    model=self.rerank.get("model") or DEFAULT_RERANK["model"],
                    base_url=self.rerank.get("base_url"),
                )
                if reranked:
                    top = [(ranked[i][1], score) for i, score in reranked]
            except Exception:
                degraded.append("rerank")
        if top is None:
            top = [(row, score) for score, row in ranked[:k]]
        results = []
        for row, score in top[:k]:
            snippet, truncated = util.truncate(row.get("text") or "", 1200)
            results.append(
                {
                    "kind": "note",
                    "index": "notes",
                    "doc_id": row.get("doc_id"),
                    "slug": row.get("slug"),
                    "title": row.get("title"),
                    "page": None,
                    "heading": row.get("heading"),
                    "score": round(float(score), 6),
                    "snippet": snippet,
                    "citation": "[[%s]]" % (row.get("slug") or row.get("doc_id")),
                    "truncated": bool(truncated),
                    "chunk_id": row.get("chunk_id"),
                    "chunk_uid": row.get("chunk_uid"),
                    "status": row.get("note_status") or DEFAULT_STATUS,
                }
            )
        return {
            "query": query,
            "index": "notes",
            "degraded": _uniq(degraded),
            "elapsed_ms": int((time.time() - started) * 1000),
            "results": results,
            **(
                {"debug": {"terms": terms, "vector": vector_debug}}
                if debug
                else {}
            ),
        }

    def _first_chunk(self, doc_id, include_inactive=True, status=None):
        sql = (
            "SELECT c.id AS chunk_id, c.uid AS chunk_uid, c.doc_id,"
            " c.page, c.heading, c.text, c.char_start, c.char_end,"
            " d.slug, d.title, n.status AS note_status"
            " FROM chunk c JOIN doc d ON d.doc_id=c.doc_id"
            " JOIN note n ON n.note_id=d.doc_id WHERE c.doc_id=?"
        )
        params = [doc_id]
        if status:
            sql += " AND n.status=?"
            params.append(status)
        elif not include_inactive:
            sql += " AND n.status NOT IN ('refuted','superseded','archived')"
        sql += " ORDER BY c.id LIMIT 1"
        with self.db.connection() as conn:
            row = conn.execute(sql, params).fetchone()
        return dict(row) if row is not None else None

    def notes_for_source(self, slug, page=None, limit=50):
        sql = (
            "SELECT d.doc_id, d.slug, d.title, d.updated_at, n.status"
            " FROM note_source s JOIN doc d ON d.doc_id=s.note_id"
            " JOIN note n ON n.note_id=d.doc_id WHERE s.slug=?"
        )
        params = [slug]
        if page is not None:
            # 只写 [[slug]] 的引用对整本书有效；按页查时也要带出来。
            sql += " AND (s.page=? OR s.page IS NULL)"
            params.append(int(page))
        sql += " ORDER BY d.updated_at DESC LIMIT ?"
        params.append(int(limit))
        with self.db.connection() as conn:
            rows = conn.execute(sql, params).fetchall()
        return [
            {
                "note_id": row["doc_id"],
                "slug": row["slug"],
                "title": row["title"],
                "updated_at": row["updated_at"],
                "status": row["status"] or DEFAULT_STATUS,
            }
            for row in rows
        ]

    def outgoing(self, note_id):
        try:
            from . import note_links

            with self.db.connection() as conn:
                return note_links.outgoing(conn, note_id)
        except Exception:
            return []

    def backlinks(self, slug):
        try:
            from . import note_links

            with self.db.connection() as conn:
                return note_links.backlinks(conn, slug)
        except Exception:
            return []

    def related(self, note_id, limit=10):
        try:
            from . import note_links

            with self.db.connection() as conn:
                return note_links.related(conn, note_id, limit=limit)
        except Exception:
            return []

    def claims_for_note(self, note_id):
        try:
            from . import note_claims

            with self.db.connection() as conn:
                return note_claims.list_claims(conn, note_id=note_id, limit=200)
        except Exception:
            return []

    def list_claims(
        self,
        domain=None,
        slot=None,
        status=None,
        q=None,
        note_id=None,
        limit=50,
    ):
        from . import note_claims

        with self.db.connection() as conn:
            return note_claims.list_claims(
                conn,
                domain=domain,
                slot=slot,
                status=status,
                q=q,
                note_id=note_id,
                limit=limit,
            )

    def get_claim(self, claim_id):
        from . import note_claims

        with self.db.connection() as conn:
            claim = note_claims.get_claim(conn, claim_id)
        if claim is None:
            raise not_found("claim 不存在", {"claim_id": claim_id})
        return claim

    def contradictions(self, domain=None, limit=50):
        from . import note_claims

        with self.db.connection() as conn:
            return note_claims.contradictions(conn, domain=domain, limit=limit)

    def claim_coverage(self, domain=None):
        from . import note_claims

        with self.db.connection() as conn:
            return note_claims.coverage(conn, domain=domain)

    def _vector_scores(
        self, query, scores, rows, include_inactive=False, status=None
    ):
        emb = self.embedding or {}
        model = emb.get("model") or DEFAULT_EMBEDDING["model"]
        dim = int(emb.get("dim") or DEFAULT_EMBEDDING["dim"])
        qvec = self.provider.embed_query(query, model=model, base_url=emb.get("base_url"))
        from . import embed as embed_mod
        from .search import VECTOR_MIN_SIMILARITY

        scope_sql = ""
        scope_params = []
        if status:
            scope_sql = " AND n.status=?"
            scope_params.append(status)
        elif not include_inactive:
            scope_sql = " AND n.status NOT IN ('refuted','superseded','archived')"
        with self.db.connection() as conn:
            allowed = {
                int(row["chunk_id"])
                for row in conn.execute(
                    "SELECT c.id AS chunk_id FROM chunk c"
                    " JOIN doc d ON d.doc_id=c.doc_id"
                    " JOIN note n ON n.note_id=d.doc_id"
                    " WHERE d.kind='note'" + scope_sql,
                    scope_params,
                ).fetchall()
            }
        # 生命周期/状态过滤必须发生在 Top-40 之前。
        raw = [row for row in self.db.vec_rows(dim=dim) if int(row[0]) in allowed]
        scored = []
        try:
            import numpy as np

            ids, blobs = [], []
            for chunk_id, blob in raw:
                try:
                    blobs.append(embed_mod.unpack_vector(blob, dim))
                    ids.append(chunk_id)
                except Exception:
                    continue
            if ids:
                matrix = np.asarray(blobs, dtype=np.float32)
                query_vec = np.asarray(qvec, dtype=np.float32)
                # 点积即余弦：embedding 已在写入时做 L2 归一化。
                dots = matrix @ query_vec
                order = np.argsort(-dots)[:40]
                scored = [
                    (float(dots[i]), ids[int(i)])
                    for i in order
                    if math.isfinite(float(dots[i]))
                ]
        except Exception:
            scored = []
        if not scored:
            for chunk_id, blob in raw:
                try:
                    vec = embed_mod.unpack_vector(blob, dim)
                except Exception:
                    continue
                if len(vec) != len(qvec):
                    continue
                dot = sum(a * b for a, b in zip(qvec, vec))
                if math.isfinite(dot):
                    scored.append((dot, chunk_id))
            scored.sort(reverse=True)
            scored = scored[:40]
        candidates = len(scored)
        max_similarity = max((score for score, _cid in scored), default=None)
        scored = [item for item in scored if item[0] >= VECTOR_MIN_SIMILARITY]
        with self.db.connection() as conn:
            for rank, (_similarity, chunk_id) in enumerate(scored[:40], start=1):
                scores[chunk_id] = scores.get(chunk_id, 0.0) + 1.0 / (60 + rank)
                if chunk_id not in rows:
                    row = conn.execute(
                        "SELECT c.id AS chunk_id, c.uid AS chunk_uid, c.doc_id,"
                        " c.page, c.heading, c.text, c.char_start, c.char_end,"
                        " d.slug, d.title, n.status AS note_status"
                        " FROM chunk c JOIN doc d ON d.doc_id=c.doc_id"
                        " JOIN note n ON n.note_id=d.doc_id"
                        " WHERE c.id=? AND d.kind='note'" + scope_sql,
                        [chunk_id] + scope_params,
                    ).fetchone()
                    if row is not None:
                        rows[chunk_id] = dict(row)
        return {
            "candidates": candidates,
            "eligible": len(scored),
            "min_similarity": VECTOR_MIN_SIMILARITY,
            "max_similarity": max_similarity,
        }


def _uniq(items):
    out = []
    seen = set()
    for item in items:
        if item not in seen:
            seen.add(item)
            out.append(item)
    return out


def _query_terms(query):
    try:
        from . import note_text

        terms = note_text.query_terms(query)
        if terms:
            return terms
    except Exception:
        pass
    # 兜底：旧行为，至少 ASCII/空格分隔可用。
    return [
        term
        for term in query.replace("，", " ").replace("。", " ").split()
        if term
    ][:8]


def drop_legacy_notes(stores, log=None):
    """默认 drop：清掉各 collection 里旧版留下的笔记行与 notes 目录。

    只处理 kind='note'，不碰任何 source。已有 drop 标记的 collection 跳过。
    返回 {collection: {"rows": n, "dir": bool}}。
    """
    import shutil

    report = {}
    for store in stores or []:
        try:
            cols = store.collections()
        except Exception:
            continue
        for col in cols:
            if not col.index_exists and not os.path.isdir(getattr(col, "notes_dir", "") or ""):
                continue
            try:
                meta = col.db.meta()
            except Exception:
                continue
            if str(meta.get("notes_dropped") or "") == "1":
                continue
            removed = 0
            try:
                with col.db.tx() as conn:
                    cur = conn.execute("DELETE FROM doc WHERE kind='note'")
                    removed = int(cur.rowcount or 0)
            except Exception:
                removed = 0
            moved = False
            notes_dir = getattr(col, "notes_dir", None)
            if notes_dir and os.path.isdir(notes_dir):
                dest = os.path.join(
                    store.butler_dir,
                    "trash",
                    "legacy-notes",
                    col.collection_id,
                    str(int(time.time())),
                )
                try:
                    util.ensure_dir(os.path.dirname(dest), 0o700)
                    shutil.move(notes_dir, dest)
                    moved = True
                except Exception:
                    moved = False
            try:
                col.db.set_meta(notes_dropped="1")
            except Exception:
                pass
            report[col.collection_id] = {"rows": removed, "dir": moved}
            if log and (removed or moved):
                log("drop legacy notes: %s rows=%d dir=%s" % (col.collection_id, removed, moved))
    return report
