"""每个 collection 一个 SQLite（index.sqlite）的 schema 与访问层。

结构严格按 plan §4.1：doc / chunk / chunk_fts(unicode61) / chunk_trgm(trigram) /
vec / embed_cache / note / meta，配 INSERT/DELETE/UPDATE 三对触发器。
WAL、busy_timeout=5000、foreign_keys=ON。
"""

import json
import os
import sqlite3
import sys
import threading
import time

from . import util
from .errors import db_busy, internal

SCHEMA_VERSION = 1

# embed_cache 只增不减会吃满磁盘：按「每模型保留行数 + 最大年龄」清理。
# 清 cache 不会动 vec 表，正在用的向量不受影响，最多下次重算一次嵌入。
EMBED_CACHE_MAX_ROWS = 50000
EMBED_CACHE_MAX_AGE_S = 180 * 24 * 3600

# 连接池上限（每个 collection 最多缓存多少条连接）
_POOL_MAX = 6

# 已经「不算数」的笔记生命周期状态：检索默认只召回 active/open/conjecture，
# refuted/superseded/archived 必须显式 include_inactive 或 status 才能召回。
# 这里与 global_notes.py 的 _validate_status / 检索 SQL 保持同一口径。
INACTIVE_NOTE_STATUSES = ("refuted", "superseded", "archived")


def _note_active_sql(doc_alias, note_alias, params):
    """「不是笔记，或者是仍未失效的笔记」条件。

    资料（kind='source'）永远通过；笔记要看 note.status。note 表缺行
    （旧库/损坏）时按 active 处理，宁可召回也不静默漏掉整篇笔记。
    """
    placeholders = ",".join("?" for _ in INACTIVE_NOTE_STATUSES)
    params.extend(INACTIVE_NOTE_STATUSES)
    return (
        "(%s.kind!='note' OR COALESCE(%s.status,'active') NOT IN (%s))"
        % (doc_alias, note_alias, placeholders)
    )


def _chunk_uid(doc_id, page, heading, char_start, char_end, text):
    """内容指纹：同一 doc 的同一段文本，即使重插也得到同一个 uid。

    chunk.id 是 SQLite 自增行号，重建索引后会复用；uid 才是可长期引用的
    片段句柄（``get_chunk`` 接受 uid 或旧整数 id）。
    """
    payload = "\x1f".join(
        [
            str(doc_id or ""),
            "" if page is None else str(page),
            str(heading or ""),
            str(int(char_start or 0)),
            str(int(char_end or 0)),
            str(text or ""),
        ]
    )
    return "ck_" + util.sha256_text(payload)[:24]


class CollectionDB:
    """一个 collection 的索引库。连接按线程借用，写入用 BEGIN IMMEDIATE。"""

    def __init__(self, path, store_id, collection_id, app_version=None):
        self.path = path
        self.store_id = store_id
        self.collection_id = collection_id
        self.app_version = app_version or util.APP_VERSION
        self._lock = threading.RLock()
        self._schema_mutex = threading.Lock()
        self._pool = []
        self._inode = None
        self._schema_ready = False
        self._trigram_ok = None

    # ---- 连接管理 ---------------------------------------------------

    def _connect(self):
        conn = sqlite3.connect(
            self.path, timeout=5.0, isolation_level=None, check_same_thread=False
        )
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout=5000")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        return conn

    def _close_pool(self):
        with self._lock:
            while self._pool:
                try:
                    self._pool.pop().close()
                except sqlite3.Error:
                    pass

    def _ensure_current(self):
        """index.sqlite 被外部删除/重建时，丢弃旧连接并重跑 schema。"""
        try:
            st = os.stat(self.path)
        except FileNotFoundError:
            # 文件被删掉了：让下一次 connect 重新创建，并重建 schema
            with self._lock:
                self._schema_ready = False
                self._inode = None
            return
        with self._lock:
            if self._inode is not None and st.st_ino != self._inode:
                self._schema_ready = False
                pool, self._pool = self._pool, []
            else:
                pool = []
        for conn in pool:
            try:
                conn.close()
            except sqlite3.Error:
                pass
        with self._lock:
            self._inode = st.st_ino

    def connection(self):
        """借一条连接（自动提交模式）。用法：with db.connection() as conn。"""
        return _ConnLease(self)

    def _borrow(self):
        self._ensure_current()
        with self._lock:
            if self._pool:
                conn = self._pool.pop()
            else:
                conn = self._connect()
        if not self._schema_ready:
            self._ensure_schema(conn)
            try:
                self._inode = os.stat(self.path).st_ino
            except OSError:
                pass
        return conn

    def _give_back(self, conn):
        with self._lock:
            if not self._schema_ready:
                try:
                    conn.close()
                except sqlite3.Error:
                    pass
                return
            if len(self._pool) < _POOL_MAX:
                self._pool.append(conn)
                return
        try:
            conn.close()
        except sqlite3.Error:
            pass

    def reset(self):
        """索引重建/切换后调用：关闭池，下次访问重新初始化。"""
        with self._lock:
            self._pool, pool = [], self._pool
            self._schema_ready = False
            self._inode = None
        for conn in pool:
            try:
                conn.close()
            except sqlite3.Error:
                pass

    def close(self):
        self.reset()

    # ---- schema -----------------------------------------------------

    def _ensure_schema(self, conn):
        with self._schema_mutex:
            if self._schema_ready:
                return
            self._create_schema(conn)
            with self._lock:
                self._schema_ready = True

    def _create_schema(self, conn):
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS meta (
              k TEXT PRIMARY KEY,
              v TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS doc (
              doc_id       TEXT PRIMARY KEY,
              kind         TEXT NOT NULL,
              slug         TEXT NOT NULL,
              title        TEXT NOT NULL,
              rel_path     TEXT NOT NULL,
              source_path  TEXT,
              format       TEXT NOT NULL,
              sha256       TEXT NOT NULL,
              chars        INTEGER NOT NULL DEFAULT 0,
              pages        INTEGER NOT NULL DEFAULT 0,
              status       TEXT NOT NULL,
              line_id      TEXT,
              note_type    TEXT,
              tags_json    TEXT NOT NULL DEFAULT '[]',
              meta_json    TEXT NOT NULL DEFAULT '{}',
              created_at   TEXT NOT NULL,
              updated_at   TEXT NOT NULL
            );
            CREATE UNIQUE INDEX IF NOT EXISTS doc_kind_slug ON doc(kind, slug);
            CREATE UNIQUE INDEX IF NOT EXISTS doc_rel_path ON doc(rel_path);
            CREATE INDEX IF NOT EXISTS doc_line ON doc(line_id);
            CREATE INDEX IF NOT EXISTS doc_status ON doc(status);
            CREATE INDEX IF NOT EXISTS doc_sha ON doc(sha256);

            CREATE TABLE IF NOT EXISTS chunk (
              id          INTEGER PRIMARY KEY,
              doc_id      TEXT NOT NULL REFERENCES doc(doc_id) ON DELETE CASCADE,
              page        INTEGER,
              heading     TEXT,
              char_start  INTEGER NOT NULL,
              char_end    INTEGER NOT NULL,
              text        TEXT NOT NULL,
              hash        TEXT NOT NULL,
              uid         TEXT
            );
            CREATE INDEX IF NOT EXISTS chunk_doc ON chunk(doc_id);
            CREATE INDEX IF NOT EXISTS chunk_page ON chunk(doc_id, page);
            -- chunk_uid 在 _migrate_note_extensions 补完 uid 列后再建：
            -- 旧库的 chunk 表没有 uid，先建索引会让启动直接失败。

            CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(
              text,
              content='chunk',
              content_rowid='id',
              tokenize='unicode61 remove_diacritics 2'
            );

            CREATE TRIGGER IF NOT EXISTS chunk_ai AFTER INSERT ON chunk BEGIN
              INSERT INTO chunk_fts(rowid, text) VALUES (new.id, new.text);
            END;
            CREATE TRIGGER IF NOT EXISTS chunk_ad AFTER DELETE ON chunk BEGIN
              INSERT INTO chunk_fts(chunk_fts, rowid, text)
              VALUES ('delete', old.id, old.text);
            END;
            CREATE TRIGGER IF NOT EXISTS chunk_au AFTER UPDATE ON chunk BEGIN
              INSERT INTO chunk_fts(chunk_fts, rowid, text)
              VALUES ('delete', old.id, old.text);
              INSERT INTO chunk_fts(rowid, text) VALUES (new.id, new.text);
            END;

            CREATE TABLE IF NOT EXISTS vec (
              chunk_id INTEGER PRIMARY KEY REFERENCES chunk(id) ON DELETE CASCADE,
              dim      INTEGER NOT NULL,
              v        BLOB NOT NULL,
              model    TEXT
            );

            CREATE TABLE IF NOT EXISTS embed_cache (
              model TEXT NOT NULL,
              hash  TEXT NOT NULL,
              dim   INTEGER NOT NULL,
              v     BLOB NOT NULL,
              created_at REAL NOT NULL DEFAULT 0,
              PRIMARY KEY (model, hash)
            );

            CREATE TABLE IF NOT EXISTS note (
              note_id      TEXT PRIMARY KEY REFERENCES doc(doc_id) ON DELETE CASCADE,
              rev          INTEGER NOT NULL DEFAULT 1,
              created_at   TEXT NOT NULL,
              updated_at   TEXT NOT NULL,
              sources_json TEXT NOT NULL DEFAULT '[]',
              dedupe_key   TEXT,
              status       TEXT NOT NULL DEFAULT 'active'
            );
            """
        )

        trigram_ok = True
        try:
            conn.execute(
                "CREATE VIRTUAL TABLE IF NOT EXISTS chunk_trgm USING fts5("
                "text, content='chunk', content_rowid='id', tokenize='trigram')"
            )
            conn.executescript(
                """
                CREATE TRIGGER IF NOT EXISTS chunk_ai_trgm AFTER INSERT ON chunk BEGIN
                  INSERT INTO chunk_trgm(rowid, text) VALUES (new.id, new.text);
                END;
                CREATE TRIGGER IF NOT EXISTS chunk_ad_trgm AFTER DELETE ON chunk BEGIN
                  INSERT INTO chunk_trgm(chunk_trgm, rowid, text)
                  VALUES ('delete', old.id, old.text);
                END;
                CREATE TRIGGER IF NOT EXISTS chunk_au_trgm AFTER UPDATE ON chunk BEGIN
                  INSERT INTO chunk_trgm(chunk_trgm, rowid, text)
                  VALUES ('delete', old.id, old.text);
                  INSERT INTO chunk_trgm(rowid, text) VALUES (new.id, new.text);
                END;
                """
            )
        except sqlite3.OperationalError:
            # SQLite 未编译 trigram：退化 unicode61 + LIKE，并在 meta 标注
            trigram_ok = False

        with self._lock:
            self._trigram_ok = trigram_ok
        self._migrate_vec_model(conn)
        self._migrate_note_dedupe(conn)
        self._migrate_embed_cache_time(conn)
        self._migrate_note_extensions(conn)
        self._meta_set(conn, "trigram", "1" if trigram_ok else "0")
        self._meta_set(conn, "schema_version", str(SCHEMA_VERSION))
        self._meta_set(conn, "store_id", self.store_id)
        self._meta_set(conn, "collection_id", self.collection_id)
        self._meta_set(conn, "app_version", self.app_version)
        if self._meta_get(conn, "built_at") is None:
            self._meta_set(conn, "built_at", util.now_iso())

    def _migrate_note_extensions(self, conn):
        """v5.1：稳定的 chunk uid + note 生命周期状态。幂等，旧库直接补列。"""
        chunk_cols = {
            row["name"] for row in conn.execute("PRAGMA table_info(chunk)").fetchall()
        }
        if "uid" not in chunk_cols:
            conn.execute("ALTER TABLE chunk ADD COLUMN uid TEXT")
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS chunk_uid ON chunk(uid)"
            " WHERE uid IS NOT NULL"
        )
        note_cols = {
            row["name"] for row in conn.execute("PRAGMA table_info(note)").fetchall()
        }
        if "status" not in note_cols:
            conn.execute(
                "ALTER TABLE note ADD COLUMN status TEXT NOT NULL DEFAULT 'active'"
            )
        # 老库补 uid：用 doc_id + 位置 + 文本内容做内容指纹；一次迁移后不再变化。
        rows = conn.execute(
            "SELECT id, doc_id, page, heading, char_start, char_end, text"
            " FROM chunk WHERE uid IS NULL"
        ).fetchall()
        for row in rows:
            conn.execute(
                "UPDATE chunk SET uid=? WHERE id=?",
                (
                    _chunk_uid(
                        row["doc_id"],
                        row["page"],
                        row["heading"],
                        row["char_start"],
                        row["char_end"],
                        row["text"],
                    ),
                    row["id"],
                ),
            )

    def _migrate_vec_model(self, conn):
        """旧库补 vec.model 列（幂等）；刚补列时用 meta 里的 embed_model 回填。"""
        columns = {row[1] for row in conn.execute("PRAGMA table_info(vec)")}
        if "model" in columns:
            return
        conn.execute("ALTER TABLE vec ADD COLUMN model TEXT")
        model = self._meta_get(conn, "embed_model")
        if model:
            conn.execute(
                "UPDATE vec SET model=? WHERE model IS NULL", (model,)
            )

    def _migrate_note_dedupe(self, conn):
        """旧库补 note.dedupe_key 列与唯一索引（幂等；失败只打印不抛）。

        SQLite 的唯一索引把多个 NULL 视为互不冲突，正好满足「可选去重键」。
        已有笔记全是 NULL，因此给旧库补索引不会冲突。
        """
        try:
            columns = {row[1] for row in conn.execute("PRAGMA table_info(note)")}
            if "dedupe_key" not in columns:
                conn.execute("ALTER TABLE note ADD COLUMN dedupe_key TEXT")
            conn.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS note_dedupe_key"
                " ON note(dedupe_key)"
            )
        except sqlite3.Error as exc:
            # 迁移失败不能把整个库打成不可用：去重退化为「先查再写」。
            print(
                "[db] note.dedupe_key 迁移失败，去重降级为查后写：%s: %s"
                % (type(exc).__name__, exc),
                file=sys.stderr,
            )

    def _migrate_embed_cache_time(self, conn):
        """旧库补 embed_cache.created_at（幂等），用于按时间清理缓存。"""
        columns = {row[1] for row in conn.execute("PRAGMA table_info(embed_cache)")}
        if "created_at" not in columns:
            conn.execute(
                "ALTER TABLE embed_cache ADD COLUMN created_at REAL NOT NULL DEFAULT 0"
            )

    @property
    def trigram_ok(self):
        return bool(self._trigram_ok)

    # ---- 事务 -------------------------------------------------------

    def tx(self):
        """写事务：BEGIN IMMEDIATE …… COMMIT/ROLLBACK。"""
        return _Tx(self)

    # ---- meta -------------------------------------------------------

    def _meta_set(self, conn, key, value):
        conn.execute(
            "INSERT INTO meta(k, v) VALUES(?, ?) "
            "ON CONFLICT(k) DO UPDATE SET v=excluded.v",
            (key, str(value)),
        )

    def _meta_get(self, conn, key, default=None):
        row = conn.execute("SELECT v FROM meta WHERE k=?", (key,)).fetchone()
        return row["v"] if row is not None else default

    def meta(self):
        with self.connection() as conn:
            return {row["k"]: row["v"] for row in conn.execute("SELECT k, v FROM meta")}

    def set_meta(self, **kwargs):
        with self.tx() as conn:
            for key, value in kwargs.items():
                self._meta_set(conn, key, value)

    # ---- 便捷查询 ---------------------------------------------------

    def doc(self, doc_id, conn=None):
        if conn is None:
            with self.connection() as c:
                return self.doc(doc_id, c)
        row = conn.execute("SELECT * FROM doc WHERE doc_id=?", (doc_id,)).fetchone()
        return dict(row) if row is not None else None

    def doc_by_sha(self, sha256, kind="source", conn=None):
        if conn is None:
            with self.connection() as c:
                return self.doc_by_sha(sha256, kind, c)
        row = conn.execute(
            "SELECT * FROM doc WHERE sha256=? AND kind=? ORDER BY created_at LIMIT 1",
            (sha256, kind),
        ).fetchone()
        return dict(row) if row is not None else None

    def set_doc_meta(self, doc_id, meta, status=None):
        """整块替换某条 doc 的 meta_json（可选顺手改 status）。

        只用于「补记判定」这类幂等的小改动：调用方自己负责把 meta 写全。
        """
        payload = json.dumps(meta, ensure_ascii=False)
        now = util.now_iso()
        with self.tx() as conn:
            if status is None:
                conn.execute(
                    "UPDATE doc SET meta_json=?, updated_at=? WHERE doc_id=?",
                    (payload, now, doc_id),
                )
            else:
                conn.execute(
                    "UPDATE doc SET meta_json=?, status=?, updated_at=? WHERE doc_id=?",
                    (payload, status, now, doc_id),
                )

    def doc_by_rel_path(self, rel_path, conn=None):
        if conn is None:
            with self.connection() as c:
                return self.doc_by_rel_path(rel_path, c)
        row = conn.execute(
            "SELECT * FROM doc WHERE rel_path=?", (rel_path,)
        ).fetchone()
        return dict(row) if row is not None else None

    def doc_by_slug(self, slug, conn=None):
        if conn is None:
            with self.connection() as c:
                return self.doc_by_slug(slug, c)
        row = conn.execute(
            "SELECT * FROM doc WHERE slug=? ORDER BY kind LIMIT 1", (slug,)
        ).fetchone()
        return dict(row) if row is not None else None

    def list_docs(self, kind=None, line_id=None, note_type=None, conn=None):
        sql = "SELECT * FROM doc"
        where, params = [], []
        if kind:
            where.append("kind=?")
            params.append(kind)
        if line_id:
            where.append("line_id=?")
            params.append(line_id)
        if note_type:
            where.append("note_type=?")
            params.append(note_type)
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY updated_at DESC, doc_id"
        if conn is None:
            with self.connection() as c:
                return [dict(r) for r in c.execute(sql, params)]
        return [dict(r) for r in conn.execute(sql, params)]

    def note_row(self, note_id, conn=None):
        if conn is None:
            with self.connection() as c:
                return self.note_row(note_id, c)
        row = conn.execute("SELECT * FROM note WHERE note_id=?", (note_id,)).fetchone()
        return dict(row) if row is not None else None

    def note_by_dedupe_key(self, key, conn=None):
        """按去重键取已有笔记行；key 为空（None/空串）时返回 None。"""
        if not key:
            return None
        if conn is None:
            with self.connection() as c:
                return self.note_by_dedupe_key(key, c)
        row = conn.execute(
            "SELECT * FROM note WHERE dedupe_key=? LIMIT 1", (key,)
        ).fetchone()
        return dict(row) if row is not None else None

    def set_note_dedupe_key(self, note_id, key, conn=None):
        """写入笔记去重键（key=None 表示清除）；返回受影响行数。"""
        if conn is None:
            with self.tx() as c:
                return self.set_note_dedupe_key(note_id, key, c)
        cur = conn.execute(
            "UPDATE note SET dedupe_key=? WHERE note_id=?", (key, note_id)
        )
        return cur.rowcount

    def chunks_for_doc(self, doc_id, conn=None):
        if conn is None:
            with self.connection() as c:
                return self.chunks_for_doc(doc_id, c)
        rows = conn.execute(
            "SELECT * FROM chunk WHERE doc_id=? ORDER BY id", (doc_id,)
        ).fetchall()
        return [dict(r) for r in rows]

    def chunk(self, chunk_id, conn=None):
        if conn is None:
            with self.connection() as c:
                return self.chunk(chunk_id, c)
        row = conn.execute("SELECT * FROM chunk WHERE id=?", (chunk_id,)).fetchone()
        return dict(row) if row is not None else None

    def counts(self):
        """返回 (docs, notes, chunks) 计数；索引缺失/损坏时返回 0。"""
        try:
            with self.connection() as conn:
                docs = conn.execute(
                    "SELECT COUNT(*) AS n FROM doc WHERE kind='source'"
                ).fetchone()["n"]
                notes = conn.execute(
                    "SELECT COUNT(*) AS n FROM doc WHERE kind='note'"
                ).fetchone()["n"]
                chunks = conn.execute("SELECT COUNT(*) AS n FROM chunk").fetchone()["n"]
                return int(docs), int(notes), int(chunks)
        except sqlite3.Error:
            return 0, 0, 0

    def vector_stats(self, current_model=None, expected_dim=None):
        """向量指纹：{count, chunk_total, dims, models, status}。

        只用来判断「这个库的向量算完了没有」：关键词模式下 chunk 有、vec 是 0，
        配好密钥之后应当提示补算，而不是当成「索引正常」。
        状态优先级：empty > model_mismatch > partial > dim_mismatch > ok。
        """
        try:
            with self.connection() as conn:
                vecs = conn.execute("SELECT COUNT(*) AS n FROM vec").fetchone()["n"]
                chunks = conn.execute("SELECT COUNT(*) AS n FROM chunk").fetchone()["n"]
                dims = [
                    int(row["dim"])
                    for row in conn.execute(
                        "SELECT DISTINCT dim FROM vec ORDER BY dim LIMIT 8"
                    ).fetchall()
                ]
                models = {
                    str(row["model"] if row["model"] else "unknown"): int(row["n"])
                    for row in conn.execute(
                        "SELECT COALESCE(NULLIF(model, ''), 'unknown') AS model, "
                        "COUNT(*) AS n FROM vec GROUP BY model"
                    ).fetchall()
                }
        except sqlite3.Error:
            return {
                "count": 0,
                "chunk_total": 0,
                "dims": [],
                "models": {},
                "status": "empty",
            }
        vecs, chunks = int(vecs), int(chunks)
        known = {name for name in models if name != "unknown"}
        if vecs == 0:
            status = "empty"
        elif current_model and any(name != current_model for name in known):
            status = "model_mismatch"
        elif vecs < chunks:
            status = "partial"
        elif expected_dim is not None and dims and any(
            dim != int(expected_dim) for dim in dims
        ):
            status = "dim_mismatch"
        else:
            status = "ok"
        return {
            "count": vecs,
            "chunk_total": chunks,
            "dims": dims,
            "models": models,
            "status": status,
        }

    def doc_vector_stats(self, current_model=None, expected_dim=None):
        """按 doc 分组的向量指纹：{doc_id: {chunks, vectors, dims, models, status}}。

        状态口径与 ``vector_stats()`` 完全一致（empty > model_mismatch >
        partial > dim_mismatch > ok），只是粒度到每份资料：资料页每一行都要能
        自己说清楚「这本书算过向量没有」，不能只拿库级总数糊过去。
        ``chunks == 0``（比如没有文本层的 PDF）不参与判断，给 ``no_chunks``。
        """
        sql_chunks = "SELECT doc_id, COUNT(*) AS n FROM chunk GROUP BY doc_id"
        sql_vecs = (
            "SELECT c.doc_id AS doc_id, v.dim AS dim,"
            " COALESCE(NULLIF(v.model, ''), 'unknown') AS model, COUNT(*) AS n"
            " FROM chunk c JOIN vec v ON v.chunk_id = c.id"
            " GROUP BY c.doc_id, v.dim, model"
        )
        try:
            with self.connection() as conn:
                chunk_rows = conn.execute(sql_chunks).fetchall()
                vec_rows = conn.execute(sql_vecs).fetchall()
        except sqlite3.Error:
            return {}
        stats = {}
        for row in chunk_rows:
            stats[str(row["doc_id"])] = {
                "chunks": int(row["n"] or 0),
                "vectors": 0,
                "dims": set(),
                "models": {},
            }
        for row in vec_rows:
            doc_id = str(row["doc_id"])
            entry = stats.setdefault(
                doc_id, {"chunks": 0, "vectors": 0, "dims": set(), "models": {}}
            )
            n = int(row["n"] or 0)
            entry["vectors"] += n
            if row["dim"] is not None:
                entry["dims"].add(int(row["dim"]))
            model = str(row["model"] or "unknown")
            entry["models"][model] = entry["models"].get(model, 0) + n
        out = {}
        for doc_id, entry in stats.items():
            chunks = int(entry["chunks"])
            vectors = int(entry["vectors"])
            known = {name for name in entry["models"] if name != "unknown"}
            if chunks <= 0:
                status = "no_chunks"
            elif vectors == 0:
                status = "empty"
            elif current_model and any(name != current_model for name in known):
                status = "model_mismatch"
            elif vectors < chunks:
                status = "partial"
            elif expected_dim is not None and entry["dims"] and any(
                dim != int(expected_dim) for dim in entry["dims"]
            ):
                status = "dim_mismatch"
            else:
                status = "ok"
            out[doc_id] = {
                "chunks": chunks,
                "vectors": vectors,
                "dims": sorted(entry["dims"]),
                "models": dict(sorted(entry["models"].items())),
                "status": status,
            }
        return out

    def chunk_counts(self):
        """每个 doc 有几块（用于把重建进度按块显示，而不是按文件）。"""
        sql = "SELECT doc_id, COUNT(*) AS n FROM chunk GROUP BY doc_id"
        try:
            with self.connection() as conn:
                return {
                    row["doc_id"]: int(row["n"])
                    for row in conn.execute(sql).fetchall()
                }
        except sqlite3.Error:
            return {}

    def docs_missing_vec(self, expected_dim=None):
        """"有 chunk 但没有可用向量" 的 doc_id 列表（按 id 排序，便于增量补算）。

        给了 ``expected_dim`` 时，维度对不上的旧向量也算「缺」：换过维度或
        混进过别的维度的库，补算才能真正修好，而不是永远报 partial。
        """
        if expected_dim is None:
            where = "v.chunk_id IS NULL"
            params = []
        else:
            where = "(v.chunk_id IS NULL OR v.dim != ?)"
            params = [int(expected_dim)]
        sql = (
            "SELECT c.doc_id AS doc_id, COUNT(*) AS n FROM chunk c"
            " LEFT JOIN vec v ON v.chunk_id = c.id"
            " WHERE " + where + " GROUP BY c.doc_id ORDER BY c.doc_id"
        )
        try:
            with self.connection() as conn:
                return [
                    (row["doc_id"], int(row["n"]))
                    for row in conn.execute(sql, params).fetchall()
                ]
        except sqlite3.Error:
            return []

    def delete_doc(self, doc_id, conn=None):
        if conn is None:
            with self.tx() as c:
                return self.delete_doc(doc_id, c)
        conn.execute("DELETE FROM doc WHERE doc_id=?", (doc_id,))
        return True

    def delete_chunks(self, doc_id, conn=None):
        if conn is None:
            with self.tx() as c:
                return self.delete_chunks(doc_id, c)
        cur = conn.execute("DELETE FROM chunk WHERE doc_id=?", (doc_id,))
        return cur.rowcount

    def insert_chunks(self, doc_id, chunks, conn=None):
        """chunks: [{'page','heading','char_start','char_end','text'}]"""
        if conn is None:
            with self.tx() as c:
                return self.insert_chunks(doc_id, chunks, c)
        rows = []
        for item in chunks:
            text = item.get("text") or ""
            page = item.get("page")
            heading = item.get("heading")
            char_start = int(item.get("char_start") or 0)
            char_end = int(item.get("char_end") or 0)
            rows.append(
                (
                    doc_id,
                    page,
                    heading,
                    char_start,
                    char_end,
                    text,
                    util.sha256_text(text),
                    item.get("uid")
                    or _chunk_uid(
                        doc_id, page, heading, char_start, char_end, text
                    ),
                )
            )
        if not rows:
            return 0
        conn.executemany(
            "INSERT INTO chunk(doc_id, page, heading, char_start, char_end, "
            "text, hash, uid) VALUES (?,?,?,?,?,?,?,?)",
            rows,
        )
        return len(rows)

    def fts_orphans(self):
        """检查 FTS 与 chunk 是否一致（调试用）。"""
        with self.connection() as conn:
            total = conn.execute("SELECT COUNT(*) AS n FROM chunk").fetchone()["n"]
            fts = conn.execute("SELECT COUNT(*) AS n FROM chunk_fts").fetchone()["n"]
            trgm = None
            if self.trigram_ok:
                try:
                    trgm = conn.execute(
                        "SELECT COUNT(*) AS n FROM chunk_trgm"
                    ).fetchone()["n"]
                except sqlite3.Error:
                    trgm = None
            return {"chunk": total, "fts": fts, "trigram": trgm}

    # ---- 向量 -------------------------------------------------------

    def put_vec(self, chunk_id, dim, blob, conn=None, model=None):
        if conn is None:
            with self.tx() as c:
                return self.put_vec(chunk_id, dim, blob, c, model=model)
        if model is None:
            model = self._meta_get(conn, "embed_model")
        conn.execute(
            "INSERT INTO vec(chunk_id, dim, v, model) VALUES (?,?,?,?) "
            "ON CONFLICT(chunk_id) DO UPDATE SET dim=excluded.dim, "
            "v=excluded.v, model=COALESCE(excluded.model, vec.model)",
            (chunk_id, dim, blob, model),
        )

    def vec_rows(
        self,
        dim=None,
        chunk_ids=None,
        target="all",
        line=None,
        active_notes_only=False,
    ):
        """返回向量行；可选在打分前应用 chunk/doc 范围过滤。

        ``target``/``line`` 与检索关键词通道使用同一口径。过滤必须发生在
        Top-N 之前，否则不属于当前 scope 的高分向量会挤掉真正的候选。
        ``chunk_ids`` 用于取回少量已排序向量的原始相似度，不影响旧调用。
        ``active_notes_only`` 只对「可能返回笔记」的 scope 生效，用来排除
        refuted/superseded/archived；显式要读失效笔记的调用方不要开它。
        """
        if chunk_ids is not None and not chunk_ids:
            return []
        scoped = target in ("sources", "notes") or line is not None
        notes_scope = bool(active_notes_only) and target in ("all", "notes")
        sql = "SELECT vec.chunk_id AS chunk_id, vec.v AS v FROM vec"
        if scoped or notes_scope:
            sql += " JOIN chunk c ON c.id=vec.chunk_id JOIN doc d ON d.doc_id=c.doc_id"
        if notes_scope:
            sql += " LEFT JOIN note n ON n.note_id=d.doc_id"
        params = []
        where = []
        if dim is not None:
            where.append("vec.dim=?")
            params.append(dim)
        if chunk_ids is not None:
            ids = [int(chunk_id) for chunk_id in chunk_ids]
            where.append("vec.chunk_id IN (%s)" % ",".join("?" for _ in ids))
            params.extend(ids)
        if target == "sources":
            where.append("d.kind='source'")
        elif target == "notes":
            where.append("d.kind='note'")
        if line is not None:
            # 与 search._filter_sql 一致：学习线只约束 notes，不过滤资料。
            where.append("(d.kind='source' OR d.line_id=?)")
            params.append(line)
        if notes_scope:
            where.append(_note_active_sql("d", "n", params))
        if where:
            sql += " WHERE " + " AND ".join(where)
        with self.connection() as conn:
            return [
                (row["chunk_id"], row["v"])
                for row in conn.execute(sql, params).fetchall()
            ]

    def has_notes(self):
        """库里是否存在笔记（决定检索是否必须走生命周期过滤）。"""
        try:
            with self.connection() as conn:
                row = conn.execute(
                    "SELECT 1 FROM doc WHERE kind='note' LIMIT 1"
                ).fetchone()
                return row is not None
        except sqlite3.Error:
            return False

    def chunk_ids_for_scope(self, target="all", line=None):
        """当前 scope 允许参与向量打分的 chunk_id 集合。

        与 ``vec_rows(target=..., line=...)`` 同一口径，只是不取 BLOB；
        供 numpy 矩阵打分做掩码，避免把不属于 scope 的高分行算进 Top-N。
        """
        sql = (
            "SELECT c.id AS chunk_id FROM chunk c"
            " JOIN doc d ON d.doc_id=c.doc_id"
        )
        notes_scope = target in ("all", "notes") or line is not None
        if notes_scope:
            sql += " LEFT JOIN note n ON n.note_id=d.doc_id"
        params = []
        where = []
        if target == "sources":
            where.append("d.kind='source'")
        elif target == "notes":
            where.append("d.kind='note'")
        if line is not None:
            where.append("(d.kind='source' OR d.line_id=?)")
            params.append(line)
        if notes_scope:
            where.append(_note_active_sql("d", "n", params))
        if where:
            sql += " WHERE " + " AND ".join(where)
        with self.connection() as conn:
            return [int(row["chunk_id"]) for row in conn.execute(sql, params).fetchall()]

    def embed_cache_get(self, model, text_hash):
        with self.connection() as conn:
            row = conn.execute(
                "SELECT v FROM embed_cache WHERE model=? AND hash=?",
                (model, text_hash),
            ).fetchone()
            return bytes(row["v"]) if row is not None else None

    def embed_cache_prune(
        self, model=None, max_rows=None, max_age_s=None, dry_run=False, conn=None
    ):
        """清理换不回来的嵌入缓存：按年龄 + 每模型行数上限，返回将删/已删行数。

        只删 ``embed_cache``，不碰 ``vec``：缓存删了最坏是下次重新嵌入，不会
        让已有向量失效。``max_rows=None`` 用模块默认值；传 0 表示不限行数。
        """
        if max_rows is None:
            max_rows = EMBED_CACHE_MAX_ROWS
        if max_age_s is None:
            max_age_s = EMBED_CACHE_MAX_AGE_S
        if conn is None:
            with self.tx() as c:
                return self.embed_cache_prune(
                    model=model,
                    max_rows=max_rows,
                    max_age_s=max_age_s,
                    dry_run=dry_run,
                    conn=c,
                )
        removed = 0
        if max_age_s and max_age_s > 0:
            cutoff = time.time() - max_age_s
            sql = "DELETE FROM embed_cache WHERE created_at > 0 AND created_at < ?"
            params = [cutoff]
            if model is not None:
                sql += " AND model=?"
                params.append(model)
            if dry_run:
                count_sql = sql.replace("DELETE FROM", "SELECT COUNT(*) FROM", 1)
                removed += int(conn.execute(count_sql, params).fetchone()[0] or 0)
            else:
                cursor = conn.execute(sql, params)
                removed += max(0, int(cursor.rowcount or 0))
        if max_rows and max_rows > 0:
            models = [model] if model is not None else [
                row[0]
                for row in conn.execute(
                    "SELECT DISTINCT model FROM embed_cache"
                ).fetchall()
            ]
            for name in models:
                keep_sub = (
                    "SELECT rowid FROM embed_cache WHERE model=? "
                    "ORDER BY created_at DESC, rowid DESC LIMIT ?"
                )
                extra = (
                    "SELECT COUNT(*) FROM embed_cache WHERE model=? AND rowid NOT IN (%s)"
                    % keep_sub
                )
                if dry_run:
                    removed += int(
                        conn.execute(extra, (name, name, max_rows)).fetchone()[0] or 0
                    )
                else:
                    cursor = conn.execute(
                        "DELETE FROM embed_cache WHERE model=? AND rowid NOT IN (%s)"
                        % keep_sub,
                        (name, name, max_rows),
                    )
                    removed += max(0, int(cursor.rowcount or 0))
        return removed

    def embed_cache_put(self, model, text_hash, dim, blob, conn=None):
        if conn is None:
            with self.tx() as c:
                return self.embed_cache_put(model, text_hash, dim, blob, c)
        conn.execute(
            "INSERT INTO embed_cache(model, hash, dim, v, created_at) "
            "VALUES (?,?,?,?,?) "
            "ON CONFLICT(model, hash) DO UPDATE SET dim=excluded.dim, v=excluded.v",
            (model, text_hash, dim, blob, time.time()),
        )


class _ConnLease:
    def __init__(self, db):
        self.db = db
        self.conn = None

    def __enter__(self):
        self.conn = self.db._borrow()
        return self.conn

    def __exit__(self, exc_type, exc, tb):
        self.db._give_back(self.conn)
        return False


class _Tx:
    def __init__(self, db):
        self.db = db
        self.conn = None

    def __enter__(self):
        self.conn = self.db._borrow()
        try:
            self.conn.execute("BEGIN IMMEDIATE")
        except sqlite3.OperationalError as exc:
            self.db._give_back(self.conn)
            self.conn = None
            if "locked" in str(exc).lower() or "busy" in str(exc).lower():
                raise db_busy("索引库正被占用，请稍后重试", {"path": self.db.path})
            raise
        return self.conn

    def __exit__(self, exc_type, exc, tb):
        conn = self.conn
        if conn is None:
            return False
        try:
            if exc_type is None:
                try:
                    conn.execute("COMMIT")
                except sqlite3.Error:
                    # COMMIT 失败必须让调用方看到异常：静默 ROLLBACK 后返回会让
                    # API 误以为写入成功（P1-D3）。回滚本身失败也不再覆盖原因。
                    try:
                        conn.execute("ROLLBACK")
                    except sqlite3.Error:
                        pass
                    raise
            else:
                try:
                    conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
        finally:
            self.db._give_back(conn)
        return False
