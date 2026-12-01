"""Store 根级 ``learning.sqlite``：学习实体、关系、进度与原子训练事件。

本模块故意不依赖 Service、HTTP 或 MCP。未来集成层只需构造 LearningStore 并调用
公开方法；所有多目标写入都在同一个 BEGIN IMMEDIATE 事务中完成。
"""

import json
import os
import sqlite3
import threading
from contextlib import contextmanager

try:  # Windows 没有 fcntl；那边只能靠 SQLite 自身的锁
    import fcntl
except ImportError:  # pragma: no cover
    fcntl = None

from . import util
from .errors import KBError, bad_request, conflict, db_busy, invalid_store, not_found
from .learning import (
    FORMULA_VERSION,
    LINE_STATUSES,
    RELATION_TYPES,
    SCHEMA_VERSION,
    Scope,
    canonical_json,
    clamp_score,
    delta_value,
    effective_score,
    fingerprint,
    json_dict,
    json_value,
    legacy_concept_id,
    legacy_event_id,
    legacy_identity,
    legacy_text,
    mastery_level,
    relation_type,
    required_id,
    required_text,
    sync_relation_type,
    weight_value,
)

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS learning_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS learning_domain (
  domain_id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  parent_id TEXT REFERENCES learning_domain(domain_id),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS learning_concept (
  concept_id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'concept',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS learning_concept_domain (
  concept_id TEXT NOT NULL REFERENCES learning_concept(concept_id) ON DELETE CASCADE,
  domain_id TEXT NOT NULL REFERENCES learning_domain(domain_id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  created_at TEXT NOT NULL,
  PRIMARY KEY (concept_id, domain_id)
);
CREATE INDEX IF NOT EXISTS learning_cd_domain ON learning_concept_domain(domain_id);
CREATE TABLE IF NOT EXISTS learning_edge (
  edge_id TEXT PRIMARY KEY,
  src_concept_id TEXT NOT NULL REFERENCES learning_concept(concept_id) ON DELETE CASCADE,
  dst_concept_id TEXT NOT NULL REFERENCES learning_concept(concept_id) ON DELETE CASCADE,
  relation TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (src_concept_id, dst_concept_id, relation)
);
CREATE INDEX IF NOT EXISTS learning_edge_dst ON learning_edge(dst_concept_id, relation);
CREATE TABLE IF NOT EXISTS learning_sync_policy (
  policy_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  relation TEXT,
  source_domain_id TEXT REFERENCES learning_domain(domain_id),
  target_scope_type TEXT NOT NULL,
  target_domain_id TEXT REFERENCES learning_domain(domain_id),
  target_line_id TEXT,
  weight REAL NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS learning_concept_progress (
  concept_id TEXT NOT NULL REFERENCES learning_concept(concept_id) ON DELETE CASCADE,
  scope_type TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  domain_id TEXT REFERENCES learning_domain(domain_id),
  line_id TEXT,
  direct_score REAL,
  transfer_score REAL,
  direct_events INTEGER NOT NULL DEFAULT 0,
  transfer_events INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (concept_id, scope_key)
);
CREATE INDEX IF NOT EXISTS learning_progress_domain ON learning_concept_progress(domain_id);
CREATE INDEX IF NOT EXISTS learning_progress_line ON learning_concept_progress(line_id);
CREATE TABLE IF NOT EXISTS learning_domain_progress (
  domain_id TEXT PRIMARY KEY REFERENCES learning_domain(domain_id) ON DELETE CASCADE,
  derived_score REAL,
  sample_count INTEGER NOT NULL DEFAULT 0,
  formula_version TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0,
  last_event_id TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS learning_event (
  event_id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  kind TEXT NOT NULL,
  source_concept_id TEXT NOT NULL REFERENCES learning_concept(concept_id),
  source_scope_type TEXT NOT NULL,
  source_scope_key TEXT NOT NULL,
  source_domain_id TEXT REFERENCES learning_domain(domain_id),
  line_id TEXT,
  session_id TEXT,
  workspace_id TEXT,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  warnings_json TEXT NOT NULL DEFAULT '[]',
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reverses_event_id TEXT REFERENCES learning_event(event_id),
  reversed_by TEXT REFERENCES learning_event(event_id)
);
CREATE INDEX IF NOT EXISTS learning_event_line ON learning_event(line_id, occurred_at);
CREATE INDEX IF NOT EXISTS learning_event_concept ON learning_event(source_concept_id, occurred_at);
CREATE UNIQUE INDEX IF NOT EXISTS learning_event_reversal
  ON learning_event(reverses_event_id) WHERE reverses_event_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS learning_effect (
  effect_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES learning_event(event_id) ON DELETE CASCADE,
  policy_id TEXT,
  policy_ids_json TEXT NOT NULL DEFAULT '[]',
  target_concept_id TEXT REFERENCES learning_concept(concept_id),
  scope_type TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  domain_id TEXT REFERENCES learning_domain(domain_id),
  line_id TEXT,
  value_kind TEXT NOT NULL,
  before_score REAL,
  after_score REAL,
  delta REAL NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  reverses_effect_id TEXT REFERENCES learning_effect(effect_id),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS learning_effect_event ON learning_effect(event_id);
CREATE INDEX IF NOT EXISTS learning_effect_target ON learning_effect(target_concept_id, scope_key);
CREATE TABLE IF NOT EXISTS learning_line_state (
  line_id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'active',
  current_concept_id TEXT REFERENCES learning_concept(concept_id),
  current_domain_id TEXT REFERENCES learning_domain(domain_id),
  current_position_json TEXT NOT NULL DEFAULT '{}',
  last_event_id TEXT REFERENCES learning_event(event_id),
  last_session_id TEXT,
  last_workspace_id TEXT,
  last_active_at TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS learning_line_workspace
  ON learning_line_state(last_workspace_id, last_active_at);
CREATE TABLE IF NOT EXISTS learning_session_binding (
  session_id TEXT PRIMARY KEY,
  workspace_id TEXT,
  line_id TEXT NOT NULL REFERENCES learning_line_state(line_id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS learning_binding_workspace
  ON learning_session_binding(workspace_id, updated_at);
CREATE TABLE IF NOT EXISTS learning_legacy_concept_map (
  identity TEXT PRIMARY KEY,
  concept_id TEXT NOT NULL REFERENCES learning_concept(concept_id),
  normalized_text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS learning_legacy_item_map (
  collection_id TEXT NOT NULL DEFAULT '',
  line_id TEXT NOT NULL DEFAULT '',
  field TEXT NOT NULL,
  identity TEXT NOT NULL,
  concept_id TEXT NOT NULL REFERENCES learning_concept(concept_id),
  source_json TEXT NOT NULL,
  migrated_at TEXT NOT NULL,
  PRIMARY KEY (collection_id, line_id, field, identity)
);
"""

LOCK_NAME = "learning.sqlite.lock"
# 版本 1 是首个基线。以后改 schema 只能追加 2、3…… 的迁移脚本，
# 由 __init__ 按 user_version 逐级执行，不允许跳版或回退。
SCHEMA_MIGRATIONS = {1: SCHEMA_SQL}


@contextmanager
def _file_lock(path):
    """初始化/迁移的跨进程互斥；运行期写入仍由 SQLite BEGIN IMMEDIATE 保护。"""
    if fcntl is None:  # pragma: no cover - Windows
        yield
        return
    handle = open(path, "a+b")
    try:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        yield
    finally:
        try:
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        finally:
            handle.close()


def _json_load(text, default):
    try:
        return json.loads(text)
    except (TypeError, ValueError):
        return default


class LearningStore:
    """一个 store 的学习数据库；公开 DTO 均为可 JSON 序列化的 dict/list。"""

    def __init__(self, store_root):
        self.store_root = os.path.abspath(os.fspath(store_root))
        util.ensure_dir(self.store_root, 0o700)
        self.path = os.path.join(self.store_root, "learning.sqlite")
        self.lock_path = os.path.join(self.store_root, LOCK_NAME)
        self._lock = threading.RLock()
        with self._lock, _file_lock(self.lock_path):
            self._initialize()

    def _initialize(self):
        """建库 / 迁移 / 版本校验；所有错误都换成带路径的可读 KBError。"""
        try:
            conn = self._connect()
        except sqlite3.DatabaseError as exc:
            raise invalid_store(
                "学习数据库无法打开（文件可能损坏，或不是 SQLite 数据库）",
                {"path": self.path, "reason": str(exc)},
            ) from exc
        try:
            version = int(conn.execute("PRAGMA user_version").fetchone()[0])
            if version > SCHEMA_VERSION:
                raise invalid_store(
                    "学习数据库版本高于当前知识管家支持的版本，请升级知识管家",
                    {
                        "path": self.path,
                        "database_version": version,
                        "supported_version": SCHEMA_VERSION,
                    },
                )
            while version < SCHEMA_VERSION:
                target = version + 1
                script = SCHEMA_MIGRATIONS.get(target)
                if script is None:
                    raise invalid_store(
                        "缺少学习数据库迁移脚本",
                        {
                            "path": self.path,
                            "from_version": version,
                            "to_version": target,
                        },
                    )
                conn.executescript(script)
                conn.execute("PRAGMA user_version=%d" % target)
                version = target
            # 基线脚本全是 IF NOT EXISTS：重跑只补齐缺失的表/索引，不动已有数据。
            conn.executescript(SCHEMA_SQL)
            conn.execute(
                "INSERT OR REPLACE INTO learning_meta(key,value) VALUES('schema_version',?)",
                (str(SCHEMA_VERSION),),
            )
            util.chmod_file(self.path, 0o600)
        except sqlite3.OperationalError as exc:
            text = str(exc).lower()
            if "locked" in text or "busy" in text:
                raise db_busy(
                    "学习数据库初始化被占用，请稍后重试", {"path": self.path}
                ) from exc
            raise invalid_store(
                "学习数据库初始化失败", {"path": self.path, "reason": str(exc)}
            ) from exc
        except sqlite3.DatabaseError as exc:
            raise invalid_store(
                "学习数据库初始化失败（文件可能损坏）",
                {"path": self.path, "reason": str(exc)},
            ) from exc
        finally:
            conn.close()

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

    @contextmanager
    def _read(self):
        conn = self._connect()
        try:
            yield conn
        finally:
            conn.close()

    @contextmanager
    def _write(self):
        with self._lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                yield conn
                conn.commit()
            except KBError:
                conn.rollback()
                raise
            except sqlite3.IntegrityError as exc:
                conn.rollback()
                raise conflict("学习数据唯一性或引用冲突", {"reason": str(exc)}) from exc
            except sqlite3.OperationalError as exc:
                conn.rollback()
                if "locked" in str(exc).lower() or "busy" in str(exc).lower():
                    raise db_busy() from exc
                raise
            except BaseException:
                conn.rollback()
                raise
            finally:
                conn.close()

    # ---- 基础 DTO ---------------------------------------------------

    def _domain_dto(self, row):
        return {
            "domain_id": row["domain_id"],
            "slug": row["slug"],
            "title": row["title"],
            "parent_id": row["parent_id"],
            "metadata": _json_load(row["metadata_json"], {}),
            "created_at": row["created_at"],
        }

    def _concept_dto(self, conn, row):
        domains = conn.execute(
            "SELECT d.domain_id,d.slug,d.title,cd.role FROM learning_concept_domain cd"
            " JOIN learning_domain d ON d.domain_id=cd.domain_id"
            " WHERE cd.concept_id=? ORDER BY d.slug",
            (row["concept_id"],),
        ).fetchall()
        return {
            "concept_id": row["concept_id"],
            "slug": row["slug"],
            "title": row["title"],
            "kind": row["kind"],
            "metadata": _json_load(row["metadata_json"], {}),
            "domains": [
                {
                    "domain_id": d["domain_id"],
                    "slug": d["slug"],
                    "title": d["title"],
                    "role": d["role"],
                }
                for d in domains
            ],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def _line_dto(self, row):
        return {
            "line_id": row["line_id"],
            "status": row["status"],
            "current_concept_id": row["current_concept_id"],
            "current_domain_id": row["current_domain_id"],
            "current_position": _json_load(row["current_position_json"], {}),
            "last_event_id": row["last_event_id"],
            "last_session_id": row["last_session_id"],
            "last_workspace_id": row["last_workspace_id"],
            "last_active_at": row["last_active_at"],
            "rev": row["rev"],
            "updated_at": row["updated_at"],
        }

    def _effect_dto(self, row):
        return {
            "effect_id": row["effect_id"],
            "event_id": row["event_id"],
            "policy_id": row["policy_id"],
            "policy_ids": _json_load(row["policy_ids_json"], []),
            "target_concept_id": row["target_concept_id"],
            "scope_type": row["scope_type"],
            "scope_key": row["scope_key"],
            "domain_id": row["domain_id"],
            "line_id": row["line_id"],
            "value_kind": row["value_kind"],
            "before_score": row["before_score"],
            "after_score": row["after_score"],
            "delta": row["delta"],
            "metadata": _json_load(row["metadata_json"], {}),
            "reverses_effect_id": row["reverses_effect_id"],
            "created_at": row["created_at"],
        }

    def _event_dto(self, conn, event_id, idempotent=False):
        row = conn.execute(
            "SELECT * FROM learning_event WHERE event_id=?", (event_id,)
        ).fetchone()
        if row is None:
            raise not_found("训练事件不存在", {"event_id": event_id})
        effects = conn.execute(
            "SELECT * FROM learning_effect WHERE event_id=? ORDER BY rowid", (event_id,)
        ).fetchall()
        return {
            "event_id": row["event_id"],
            "kind": row["kind"],
            "source_concept_id": row["source_concept_id"],
            "source": {
                "scope_type": row["source_scope_type"],
                "scope_key": row["source_scope_key"],
                "domain_id": row["source_domain_id"],
                "line_id": row["line_id"],
            },
            "session_id": row["session_id"],
            "workspace_id": row["workspace_id"],
            "evidence": _json_load(row["evidence_json"], {}),
            "metadata": _json_load(row["metadata_json"], {}),
            "warnings": _json_load(row["warnings_json"], []),
            "occurred_at": row["occurred_at"],
            "created_at": row["created_at"],
            "reverses_event_id": row["reverses_event_id"],
            "reversed_by": row["reversed_by"],
            "effects": [self._effect_dto(effect) for effect in effects],
            "idempotent": bool(idempotent),
        }

    # ---- Domain / Concept / Edge -----------------------------------

    def _ensure_domain(self, conn, domain_id):
        row = conn.execute(
            "SELECT * FROM learning_domain WHERE domain_id=?", (domain_id,)
        ).fetchone()
        if row is None:
            raise not_found("学习领域不存在", {"domain_id": domain_id})
        return row

    def _ensure_concept(self, conn, concept_id):
        row = conn.execute(
            "SELECT * FROM learning_concept WHERE concept_id=?", (concept_id,)
        ).fetchone()
        if row is None:
            raise not_found("知识点不存在", {"concept_id": concept_id})
        return row

    def _create_domain(self, conn, title, domain_id, slug, parent_id, metadata):
        title = required_text(title, "title", 200)
        domain_id = required_id(domain_id or util.new_id("dom"), "domain_id")
        slug = required_text(slug or util.slugify(title), "slug", 200)
        metadata = json_dict(metadata)
        if parent_id is not None:
            parent_id = required_id(parent_id, "parent_id")
            self._ensure_domain(conn, parent_id)
        now = util.now_iso()
        conn.execute(
            "INSERT INTO learning_domain"
            "(domain_id,slug,title,parent_id,metadata_json,created_at) VALUES(?,?,?,?,?,?)",
            (domain_id, slug, title, parent_id, canonical_json(metadata), now),
        )
        return self._domain_dto(self._ensure_domain(conn, domain_id))

    def create_domain(self, title, domain_id=None, slug=None, parent_id=None, metadata=None):
        with self._write() as conn:
            return self._create_domain(conn, title, domain_id, slug, parent_id, metadata)

    def get_domain(self, domain_id):
        with self._read() as conn:
            return self._domain_dto(self._ensure_domain(conn, domain_id))

    def list_domains(self):
        with self._read() as conn:
            rows = conn.execute("SELECT * FROM learning_domain ORDER BY slug").fetchall()
            return [self._domain_dto(row) for row in rows]

    def _assign_domain(self, conn, concept_id, domain_id, role):
        self._ensure_concept(conn, concept_id)
        self._ensure_domain(conn, domain_id)
        role = required_text(role or "member", "role", 80)
        existing = conn.execute(
            "SELECT role FROM learning_concept_domain WHERE concept_id=? AND domain_id=?",
            (concept_id, domain_id),
        ).fetchone()
        now = util.now_iso()
        if existing is None:
            conn.execute(
                "INSERT INTO learning_concept_domain(concept_id,domain_id,role,created_at)"
                " VALUES(?,?,?,?)",
                (concept_id, domain_id, role, now),
            )
            created = True
        else:
            conn.execute(
                "UPDATE learning_concept_domain SET role=? WHERE concept_id=? AND domain_id=?",
                (role, concept_id, domain_id),
            )
            created = False
        return {
            "concept_id": concept_id,
            "domain_id": domain_id,
            "role": role,
            "created": created,
        }

    def assign_domain(self, concept_id, domain_id, role="member"):
        with self._write() as conn:
            return self._assign_domain(conn, concept_id, domain_id, role)

    def _create_concept(
        self, conn, title, concept_id, slug, kind, domain_ids, metadata
    ):
        title = required_text(title, "title", 300)
        concept_id = required_id(concept_id or util.new_id("con"), "concept_id")
        slug = required_text(slug or util.slugify(title), "slug", 200)
        kind = required_text(kind or "concept", "kind", 80)
        metadata = json_dict(metadata)
        now = util.now_iso()
        conn.execute(
            "INSERT INTO learning_concept"
            "(concept_id,slug,title,kind,metadata_json,created_at,updated_at)"
            " VALUES(?,?,?,?,?,?,?)",
            (concept_id, slug, title, kind, canonical_json(metadata), now, now),
        )
        seen = []
        for domain_id in domain_ids or []:
            domain_id = required_id(domain_id, "domain_id")
            if domain_id not in seen:
                seen.append(domain_id)
                self._assign_domain(conn, concept_id, domain_id, "member")
        return self._concept_dto(conn, self._ensure_concept(conn, concept_id))

    def create_concept(
        self,
        title,
        concept_id=None,
        slug=None,
        kind="concept",
        domain_ids=None,
        metadata=None,
    ):
        with self._write() as conn:
            return self._create_concept(
                conn, title, concept_id, slug, kind, domain_ids, metadata
            )

    def get_concept(self, concept_id):
        with self._read() as conn:
            return self._concept_dto(conn, self._ensure_concept(conn, concept_id))

    def list_concepts(self, domain_id=None):
        with self._read() as conn:
            if domain_id:
                self._ensure_domain(conn, domain_id)
                rows = conn.execute(
                    "SELECT c.* FROM learning_concept c JOIN learning_concept_domain cd"
                    " ON cd.concept_id=c.concept_id WHERE cd.domain_id=? ORDER BY c.slug",
                    (domain_id,),
                ).fetchall()
            else:
                rows = conn.execute("SELECT * FROM learning_concept ORDER BY slug").fetchall()
            return [self._concept_dto(conn, row) for row in rows]

    def _check_edge_cycle(self, conn, src, dst, relation):
        if relation not in ("part_of", "prerequisite"):
            return
        row = conn.execute(
            "WITH RECURSIVE reach(id) AS ("
            " SELECT dst_concept_id FROM learning_edge WHERE src_concept_id=? AND relation=?"
            " UNION SELECT e.dst_concept_id FROM learning_edge e JOIN reach r"
            " ON e.src_concept_id=r.id WHERE e.relation=?"
            ") SELECT 1 FROM reach WHERE id=? LIMIT 1",
            (dst, relation, relation, src),
        ).fetchone()
        if row is not None:
            raise bad_request(
                "%s 关系不能形成环" % relation,
                {"src_concept_id": src, "dst_concept_id": dst, "relation": relation},
            )

    def link_concepts(self, src_concept_id, dst_concept_id, relation, metadata=None, edge_id=None):
        src_concept_id = required_id(src_concept_id, "src_concept_id")
        dst_concept_id = required_id(dst_concept_id, "dst_concept_id")
        relation = relation_type(relation)
        if src_concept_id == dst_concept_id:
            raise bad_request("知识点关系不能指向自身")
        metadata = json_dict(metadata)
        with self._write() as conn:
            self._ensure_concept(conn, src_concept_id)
            self._ensure_concept(conn, dst_concept_id)
            self._check_edge_cycle(conn, src_concept_id, dst_concept_id, relation)
            existing = conn.execute(
                "SELECT * FROM learning_edge WHERE src_concept_id=? AND dst_concept_id=?"
                " AND relation=?",
                (src_concept_id, dst_concept_id, relation),
            ).fetchone()
            if existing is None:
                edge_id = required_id(edge_id or util.new_id("edge"), "edge_id")
                conn.execute(
                    "INSERT INTO learning_edge"
                    "(edge_id,src_concept_id,dst_concept_id,relation,metadata_json,created_at)"
                    " VALUES(?,?,?,?,?,?)",
                    (
                        edge_id,
                        src_concept_id,
                        dst_concept_id,
                        relation,
                        canonical_json(metadata),
                        util.now_iso(),
                    ),
                )
            else:
                edge_id = existing["edge_id"]
            row = conn.execute(
                "SELECT * FROM learning_edge WHERE edge_id=?", (edge_id,)
            ).fetchone()
            return {
                "edge_id": row["edge_id"],
                "src_concept_id": row["src_concept_id"],
                "dst_concept_id": row["dst_concept_id"],
                "relation": row["relation"],
                "metadata": _json_load(row["metadata_json"], {}),
                "created_at": row["created_at"],
                "idempotent": existing is not None,
            }

    # ---- 显式同步策略 -----------------------------------------------

    def create_sync_policy(
        self,
        name,
        target_scope_type,
        policy_id=None,
        relation=None,
        source_domain_id=None,
        target_domain_id=None,
        target_line_id=None,
        weight=1.0,
        enabled=True,
        metadata=None,
    ):
        name = required_text(name, "name", 200)
        relation = sync_relation_type(relation)
        weight = weight_value(weight)
        scope = Scope.of(target_scope_type, target_domain_id, target_line_id)
        metadata = json_dict(metadata)
        with self._write() as conn:
            if source_domain_id:
                self._ensure_domain(conn, source_domain_id)
            if target_domain_id:
                self._ensure_domain(conn, target_domain_id)
            policy_id = required_id(policy_id or util.new_id("pol"), "policy_id")
            now = util.now_iso()
            conn.execute(
                "INSERT INTO learning_sync_policy"
                "(policy_id,name,relation,source_domain_id,target_scope_type,target_domain_id,"
                "target_line_id,weight,enabled,metadata_json,created_at,updated_at)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    policy_id,
                    name,
                    relation,
                    source_domain_id,
                    scope.scope_type,
                    scope.domain_id,
                    scope.line_id,
                    weight,
                    1 if enabled else 0,
                    canonical_json(metadata),
                    now,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM learning_sync_policy WHERE policy_id=?", (policy_id,)
            ).fetchone()
            return self._policy_dto(row)

    def _policy_dto(self, row):
        return {
            "policy_id": row["policy_id"],
            "name": row["name"],
            "relation": row["relation"],
            "source_domain_id": row["source_domain_id"],
            "target_scope_type": row["target_scope_type"],
            "target_domain_id": row["target_domain_id"],
            "target_line_id": row["target_line_id"],
            "weight": row["weight"],
            "enabled": bool(row["enabled"]),
            "metadata": _json_load(row["metadata_json"], {}),
        }

    def get_sync_policy(self, policy_id):
        with self._read() as conn:
            row = conn.execute(
                "SELECT * FROM learning_sync_policy WHERE policy_id=?", (policy_id,)
            ).fetchone()
            if row is None:
                raise not_found("同步策略不存在", {"policy_id": policy_id})
            return self._policy_dto(row)

    # ---- 进度 -------------------------------------------------------

    def _progress_dto(self, concept_id, scope, row):
        direct = row["direct_score"] if row is not None else None
        transfer = row["transfer_score"] if row is not None else None
        effective = effective_score(direct, transfer)
        return {
            "concept_id": concept_id,
            **scope.as_dict(),
            "direct_score": direct,
            "transfer_score": transfer,
            "effective_score": effective,
            "level": mastery_level(effective),
            "direct_events": row["direct_events"] if row is not None else 0,
            "transfer_events": row["transfer_events"] if row is not None else 0,
            "rev": row["rev"] if row is not None else 0,
            "updated_at": row["updated_at"] if row is not None else None,
        }

    def _progress_row(self, conn, concept_id, scope):
        return conn.execute(
            "SELECT * FROM learning_concept_progress WHERE concept_id=? AND scope_key=?",
            (concept_id, scope.key),
        ).fetchone()

    def get_progress(self, concept_id, scope_type="shared", domain_id=None, line_id=None):
        scope = Scope.of(scope_type, domain_id, line_id)
        with self._read() as conn:
            self._ensure_concept(conn, concept_id)
            return self._progress_dto(
                concept_id, scope, self._progress_row(conn, concept_id, scope)
            )

    def list_progress(self, concept_id=None, domain_id=None, line_id=None):
        with self._read() as conn:
            clauses, params = [], []
            if concept_id:
                self._ensure_concept(conn, concept_id)
                clauses.append("concept_id=?")
                params.append(concept_id)
            if domain_id:
                clauses.append("domain_id=?")
                params.append(domain_id)
            if line_id:
                clauses.append("line_id=?")
                params.append(line_id)
            sql = "SELECT * FROM learning_concept_progress"
            if clauses:
                sql += " WHERE " + " AND ".join(clauses)
            sql += " ORDER BY concept_id,scope_key"
            out = []
            for row in conn.execute(sql, params).fetchall():
                scope = Scope.of(row["scope_type"], row["domain_id"], row["line_id"])
                out.append(self._progress_dto(row["concept_id"], scope, row))
            return out

    def get_domain_progress(self, domain_id):
        with self._read() as conn:
            self._ensure_domain(conn, domain_id)
            row = conn.execute(
                "SELECT * FROM learning_domain_progress WHERE domain_id=?", (domain_id,)
            ).fetchone()
            return {
                "domain_id": domain_id,
                "derived_score": row["derived_score"] if row else None,
                "sample_count": row["sample_count"] if row else 0,
                "formula_version": row["formula_version"] if row else FORMULA_VERSION,
                "rev": row["rev"] if row else 0,
                "last_event_id": row["last_event_id"] if row else None,
                "updated_at": row["updated_at"] if row else None,
                "is_derived": True,
            }

    # ---- 原子训练事件 -----------------------------------------------

    def _training_request(
        self,
        event_id,
        concept_id,
        delta,
        scope_type,
        domain_id,
        line_id,
        kind,
        session_id,
        workspace_id,
        evidence,
        metadata,
        policy_ids,
        occurred_at,
    ):
        event_id = required_id(event_id, "event_id")
        concept_id = required_id(concept_id, "concept_id")
        scope = Scope.of(scope_type, domain_id, line_id)
        delta = delta_value(delta)
        kind = required_id(kind or "practice", "kind")
        session_id = required_id(session_id, "session_id") if session_id else None
        workspace_id = required_id(workspace_id, "workspace_id") if workspace_id else None
        evidence = json_value(evidence)
        metadata = json_dict(metadata)
        policies = sorted({required_id(p, "policy_id") for p in (policy_ids or [])})
        if occurred_at is not None:
            occurred_at = required_text(occurred_at, "occurred_at", 100)
        payload = {
            "operation": "record",
            "event_id": event_id,
            "concept_id": concept_id,
            "delta": delta,
            "source": scope.as_dict(),
            "kind": kind,
            "session_id": session_id,
            "workspace_id": workspace_id,
            "evidence": evidence,
            "metadata": metadata,
            "policy_ids": policies,
            "occurred_at": occurred_at,
        }
        return {**payload, "request_hash": fingerprint(payload)}

    def record_training(
        self,
        event_id,
        concept_id,
        delta,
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
        request = self._training_request(
            event_id,
            concept_id,
            delta,
            scope_type,
            domain_id,
            line_id,
            kind,
            session_id,
            workspace_id,
            evidence,
            metadata,
            policy_ids,
            occurred_at,
        )
        with self._write() as conn:
            return self._record_training(conn, request)

    def _is_member(self, conn, concept_id, domain_id):
        if not domain_id:
            return True
        return conn.execute(
            "SELECT 1 FROM learning_concept_domain WHERE concept_id=? AND domain_id=?",
            (concept_id, domain_id),
        ).fetchone() is not None

    def _record_training(self, conn, request):
        existing = conn.execute(
            "SELECT request_hash FROM learning_event WHERE event_id=?",
            (request["event_id"],),
        ).fetchone()
        if existing is not None:
            if existing["request_hash"] != request["request_hash"]:
                raise conflict(
                    "event_id 已用于不同训练请求",
                    {"event_id": request["event_id"]},
                )
            return self._event_dto(conn, request["event_id"], idempotent=True)

        self._ensure_concept(conn, request["concept_id"])
        source = request["source"]
        source_scope = Scope.of(
            source["scope_type"], source["domain_id"], source["line_id"]
        )
        if source_scope.domain_id:
            self._ensure_domain(conn, source_scope.domain_id)
            if not self._is_member(conn, request["concept_id"], source_scope.domain_id):
                raise bad_request("训练知识点不属于 source domain")

        specs = [
            {
                "concept_id": request["concept_id"],
                "scope": source_scope,
                "delta": request["delta"],
                "value_kind": "direct",
                "policy_ids": [],
                "count_delta": 1,
                "reverses_effect_id": None,
            }
        ]
        warnings = []
        for policy_id in request["policy_ids"]:
            policy = conn.execute(
                "SELECT * FROM learning_sync_policy WHERE policy_id=?", (policy_id,)
            ).fetchone()
            if policy is None:
                raise not_found("同步策略不存在", {"policy_id": policy_id})
            if not policy["enabled"]:
                raise conflict("同步策略已停用", {"policy_id": policy_id})
            if (
                policy["source_domain_id"]
                and policy["source_domain_id"] != source_scope.domain_id
            ):
                raise bad_request(
                    "训练来源领域与同步策略不匹配",
                    {
                        "policy_id": policy_id,
                        "expected": policy["source_domain_id"],
                        "actual": source_scope.domain_id,
                    },
                )
            if policy["relation"] is None:
                targets = [request["concept_id"]]
            else:
                targets = [
                    row["dst_concept_id"]
                    for row in conn.execute(
                        "SELECT dst_concept_id FROM learning_edge"
                        " WHERE src_concept_id=? AND relation=? ORDER BY dst_concept_id",
                        (request["concept_id"], policy["relation"]),
                    ).fetchall()
                ]
            if not targets:
                warnings.append("policy %s 没有匹配的 %s 边" % (policy_id, policy["relation"]))
                continue
            target_scope = Scope.of(
                policy["target_scope_type"],
                policy["target_domain_id"],
                policy["target_line_id"],
            )
            target_domain_id = target_scope.domain_id
            if target_domain_id:
                self._ensure_domain(conn, target_domain_id)
            applied = 0
            skipped = 0
            for target in targets:
                self._ensure_concept(conn, target)
                # 共享 pattern 会同时连到多个领域的成员；一个 target-domain
                # policy 只作用于属于该领域的边目标，其余留给各自的 policy。
                if target_domain_id and not self._is_member(
                    conn, target, target_domain_id
                ):
                    skipped += 1
                    continue
                applied += 1
                specs.append(
                    {
                        "concept_id": target,
                        "scope": target_scope,
                        "delta": max(
                            -1.0, min(1.0, request["delta"] * policy["weight"])
                        ),
                        "value_kind": "transfer",
                        "policy_ids": [policy_id],
                        "count_delta": 1,
                        "reverses_effect_id": None,
                    }
                )
            if not applied:
                warnings.append(
                    "policy %s 在目标作用域 %s 没有匹配成员（跳过 %d 个边目标）"
                    % (policy_id, target_scope.key, skipped)
                )

        # 同事件、同值类型的重复目标先合并，避免重复计数。
        merged = {}
        for spec in specs:
            key = (
                spec["concept_id"],
                spec["scope"].key,
                spec["value_kind"],
                spec["reverses_effect_id"],
            )
            if key not in merged:
                merged[key] = dict(spec)
            else:
                merged[key]["delta"] += spec["delta"]
                merged[key]["policy_ids"] = sorted(
                    set(merged[key]["policy_ids"] + spec["policy_ids"])
                )
        specs = list(merged.values())
        now = util.now_iso()
        occurred_at = request["occurred_at"] or now
        conn.execute(
            "INSERT INTO learning_event"
            "(event_id,request_hash,kind,source_concept_id,source_scope_type,source_scope_key,"
            "source_domain_id,line_id,session_id,workspace_id,evidence_json,metadata_json,"
            "warnings_json,occurred_at,created_at,reverses_event_id)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                request["event_id"],
                request["request_hash"],
                request["kind"],
                request["concept_id"],
                source_scope.scope_type,
                source_scope.key,
                source_scope.domain_id,
                source_scope.line_id,
                request["session_id"],
                request["workspace_id"],
                canonical_json(request["evidence"]),
                canonical_json(request["metadata"]),
                canonical_json(warnings),
                occurred_at,
                now,
                None,
            ),
        )
        for spec in specs:
            self._apply_effect(conn, request["event_id"], spec, occurred_at)
        domains = {source_scope.domain_id} if source_scope.domain_id else set()
        domains.update(
            spec["scope"].domain_id for spec in specs if spec["scope"].domain_id
        )
        # 共享作用域的进度会作为成员领域无自有进度时的回退证据，
        # 因此即使训练不含 domain scope，也要重算这些领域的派生掌握度。
        domains.update(
            self._domains_for_concepts(
                conn, [spec["concept_id"] for spec in specs]
            )
        )
        self._apply_domain_rollups(conn, request["event_id"], domains, occurred_at)
        touched = set()
        for spec in specs:
            if spec["scope"].line_id:
                key = (
                    spec["scope"].line_id,
                    spec["concept_id"],
                    spec["scope"].domain_id,
                )
                if key not in touched:
                    touched.add(key)
                    self._touch_line(
                        conn,
                        key[0],
                        key[1],
                        key[2],
                        request["event_id"],
                        request["session_id"] if key[0] == source_scope.line_id else None,
                        request["workspace_id"] if key[0] == source_scope.line_id else None,
                        occurred_at,
                    )
        return self._event_dto(conn, request["event_id"])

    def _apply_effect(self, conn, event_id, spec, occurred_at):
        """写一个 ConceptProgress 与一条审计效果；单独方法便于故障测试。"""

        concept_id, scope = spec["concept_id"], spec["scope"]
        now = util.now_iso()
        conn.execute(
            "INSERT OR IGNORE INTO learning_concept_progress"
            "(concept_id,scope_type,scope_key,domain_id,line_id,created_at,updated_at)"
            " VALUES(?,?,?,?,?,?,?)",
            (
                concept_id,
                scope.scope_type,
                scope.key,
                scope.domain_id,
                scope.line_id,
                now,
                now,
            ),
        )
        row = self._progress_row(conn, concept_id, scope)
        kind = spec["value_kind"]
        if kind not in ("direct", "transfer"):
            raise bad_request("ConceptProgress 效果类型必须是 direct/transfer")
        value_field = "direct_score" if kind == "direct" else "transfer_score"
        count_field = "direct_events" if kind == "direct" else "transfer_events"
        before = row[value_field]
        after = clamp_score((before if before is not None else 0.0) + spec["delta"])
        count = max(0, row[count_field] + spec.get("count_delta", 1))
        conn.execute(
            "UPDATE learning_concept_progress SET %s=?,%s=?,rev=rev+1,updated_at=?"
            " WHERE concept_id=? AND scope_key=?" % (value_field, count_field),
            (after, count, now, concept_id, scope.key),
        )
        effect_id = util.new_id("eff")
        actual_delta = after - (before if before is not None else 0.0)
        policy_ids = spec.get("policy_ids") or []
        conn.execute(
            "INSERT INTO learning_effect"
            "(effect_id,event_id,policy_id,policy_ids_json,target_concept_id,scope_type,"
            "scope_key,domain_id,line_id,value_kind,before_score,after_score,delta,"
            "metadata_json,reverses_effect_id,created_at)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                effect_id,
                event_id,
                policy_ids[0] if len(policy_ids) == 1 else None,
                canonical_json(policy_ids),
                concept_id,
                scope.scope_type,
                scope.key,
                scope.domain_id,
                scope.line_id,
                kind,
                before,
                after,
                actual_delta,
                canonical_json(spec.get("metadata") or {}),
                spec.get("reverses_effect_id"),
                occurred_at,
            ),
        )

    def _domain_and_ancestors(self, conn, domain_ids):
        result = {d for d in domain_ids if d}
        queue = list(result)
        while queue:
            row = conn.execute(
                "SELECT parent_id FROM learning_domain WHERE domain_id=?", (queue.pop(),)
            ).fetchone()
            if row and row["parent_id"] and row["parent_id"] not in result:
                result.add(row["parent_id"])
                queue.append(row["parent_id"])
        return result

    def _domains_for_concepts(self, conn, concept_ids):
        """共享作用域训练也会改变成员所在领域的派生值，须一并重算。"""

        ids = sorted({concept_id for concept_id in concept_ids if concept_id})
        if not ids:
            return set()
        placeholders = ",".join("?" for _ in ids)
        return {
            row["domain_id"]
            for row in conn.execute(
                "SELECT domain_id FROM learning_concept_domain"
                " WHERE concept_id IN (%s)" % placeholders,
                ids,
            ).fetchall()
        }

    def _calculate_domain(self, conn, domain_id):
        memberships = conn.execute(
            "WITH RECURSIVE tree(id) AS ("
            " SELECT domain_id FROM learning_domain WHERE domain_id=?"
            " UNION ALL SELECT d.domain_id FROM learning_domain d JOIN tree t"
            " ON d.parent_id=t.id"
            ") SELECT cd.concept_id,cd.domain_id FROM learning_concept_domain cd"
            " JOIN tree t ON t.id=cd.domain_id ORDER BY cd.domain_id,cd.concept_id",
            (domain_id,),
        ).fetchall()
        scores = []
        for membership in memberships:
            scope = Scope.of("domain", membership["domain_id"])
            row = self._progress_row(conn, membership["concept_id"], scope)
            if row is None:
                row = self._progress_row(conn, membership["concept_id"], Scope.of("shared"))
            score = effective_score(
                row["direct_score"] if row else None,
                row["transfer_score"] if row else None,
            )
            if score is not None:
                scores.append(score)
        return (
            (sum(scores) / len(scores) if scores else None),
            len(scores),
        )

    def _apply_domain_rollups(self, conn, event_id, domain_ids, occurred_at):
        for domain_id in sorted(self._domain_and_ancestors(conn, domain_ids)):
            after, samples = self._calculate_domain(conn, domain_id)
            row = conn.execute(
                "SELECT * FROM learning_domain_progress WHERE domain_id=?", (domain_id,)
            ).fetchone()
            before = row["derived_score"] if row else None
            old_samples = row["sample_count"] if row else 0
            now = util.now_iso()
            conn.execute(
                "INSERT INTO learning_domain_progress"
                "(domain_id,derived_score,sample_count,formula_version,rev,last_event_id,updated_at)"
                " VALUES(?,?,?,?,1,?,?) ON CONFLICT(domain_id) DO UPDATE SET"
                " derived_score=excluded.derived_score,sample_count=excluded.sample_count,"
                " formula_version=excluded.formula_version,rev=learning_domain_progress.rev+1,"
                " last_event_id=excluded.last_event_id,updated_at=excluded.updated_at",
                (domain_id, after, samples, FORMULA_VERSION, event_id, now),
            )
            conn.execute(
                "INSERT INTO learning_effect"
                "(effect_id,event_id,policy_ids_json,target_concept_id,scope_type,scope_key,"
                "domain_id,value_kind,before_score,after_score,delta,metadata_json,created_at)"
                " VALUES(?,?, '[]',NULL,'domain',?,?, 'derived',?,?,?,?,?)",
                (
                    util.new_id("eff"),
                    event_id,
                    "domain:%s" % domain_id,
                    domain_id,
                    before,
                    after,
                    (after if after is not None else 0.0)
                    - (before if before is not None else 0.0),
                    canonical_json(
                        {
                            "formula_version": FORMULA_VERSION,
                            "before_sample_count": old_samples,
                            "after_sample_count": samples,
                        }
                    ),
                    occurred_at,
                ),
            )

    # ---- 撤销（追加补偿事件，不改写历史） ---------------------------

    def revert_training(self, event_id, revert_event_id, reason=""):
        event_id = required_id(event_id, "event_id")
        revert_event_id = required_id(revert_event_id, "revert_event_id")
        if event_id == revert_event_id:
            raise bad_request("revert_event_id 不能等于原 event_id")
        reason = required_text(reason or "撤销训练事件", "reason", 500)
        payload = {
            "operation": "revert",
            "event_id": event_id,
            "revert_event_id": revert_event_id,
            "reason": reason,
        }
        request_hash = fingerprint(payload)
        with self._write() as conn:
            original_row = conn.execute(
                "SELECT * FROM learning_event WHERE event_id=?", (event_id,)
            ).fetchone()
            if original_row is None:
                raise not_found("训练事件不存在", {"event_id": event_id})
            if original_row["reverses_event_id"]:
                raise bad_request("暂不支持撤销一个撤销事件")
            existing = conn.execute(
                "SELECT request_hash FROM learning_event WHERE event_id=?", (revert_event_id,)
            ).fetchone()
            if original_row["reversed_by"]:
                if (
                    original_row["reversed_by"] == revert_event_id
                    and existing is not None
                    and existing["request_hash"] == request_hash
                ):
                    return self._event_dto(conn, revert_event_id, idempotent=True)
                raise conflict("训练事件已撤销", {"event_id": event_id})
            if existing is not None:
                raise conflict("revert_event_id 已存在", {"event_id": revert_event_id})
            original = self._event_dto(conn, event_id)
            specs = []
            domains = {original["source"]["domain_id"]} if original["source"]["domain_id"] else set()
            for effect in original["effects"]:
                if effect["value_kind"] not in ("direct", "transfer"):
                    continue
                scope = Scope.of(
                    effect["scope_type"], effect["domain_id"], effect["line_id"]
                )
                specs.append(
                    {
                        "concept_id": effect["target_concept_id"],
                        "scope": scope,
                        "delta": -effect["delta"],
                        "value_kind": effect["value_kind"],
                        "policy_ids": effect["policy_ids"],
                        "count_delta": -1,
                        "reverses_effect_id": effect["effect_id"],
                    }
                )
                if scope.domain_id:
                    domains.add(scope.domain_id)
            now = util.now_iso()
            conn.execute(
                "INSERT INTO learning_event"
                "(event_id,request_hash,kind,source_concept_id,source_scope_type,source_scope_key,"
                "source_domain_id,line_id,session_id,workspace_id,evidence_json,metadata_json,"
                "warnings_json,occurred_at,created_at,reverses_event_id)"
                " VALUES(?,?,'revert',?,?,?,?,?,?,?,?,?,'[]',?,?,?)",
                (
                    revert_event_id,
                    request_hash,
                    original["source_concept_id"],
                    original["source"]["scope_type"],
                    original["source"]["scope_key"],
                    original["source"]["domain_id"],
                    original["source"]["line_id"],
                    original["session_id"],
                    original["workspace_id"],
                    canonical_json({"reason": reason}),
                    canonical_json({"reverses_event_id": event_id}),
                    now,
                    now,
                    event_id,
                ),
            )
            for spec in specs:
                self._apply_effect(conn, revert_event_id, spec, now)
            domains.update(
                self._domains_for_concepts(
                    conn,
                    [
                        effect["target_concept_id"]
                        for effect in original["effects"]
                        if effect["value_kind"] in ("direct", "transfer")
                    ],
                )
            )
            self._apply_domain_rollups(conn, revert_event_id, domains, now)
            if original["source"]["line_id"]:
                self._touch_line(
                    conn,
                    original["source"]["line_id"],
                    original["source_concept_id"],
                    original["source"]["domain_id"],
                    revert_event_id,
                    original["session_id"],
                    original["workspace_id"],
                    now,
                )
            conn.execute(
                "UPDATE learning_event SET reversed_by=? WHERE event_id=?",
                (revert_event_id, event_id),
            )
            return self._event_dto(conn, revert_event_id)

    def get_event(self, event_id):
        with self._read() as conn:
            return self._event_dto(conn, event_id)

    def list_events(self, line_id=None, concept_id=None, limit=20):
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
            raise bad_request("limit 必须是 1..100 的整数")
        clauses, params = [], []
        if line_id:
            clauses.append("line_id=?")
            params.append(line_id)
        if concept_id:
            clauses.append("source_concept_id=?")
            params.append(concept_id)
        sql = "SELECT event_id FROM learning_event"
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        sql += " ORDER BY occurred_at DESC,event_id DESC LIMIT ?"
        params.append(limit)
        with self._read() as conn:
            return [
                self._event_dto(conn, row["event_id"])
                for row in conn.execute(sql, params).fetchall()
            ]

    # ---- LineState / session resume --------------------------------

    def _bind_session(self, conn, session_id, workspace_id, line_id, now):
        if not session_id:
            return
        conn.execute(
            "INSERT INTO learning_session_binding(session_id,workspace_id,line_id,updated_at)"
            " VALUES(?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET"
            " workspace_id=excluded.workspace_id,line_id=excluded.line_id,updated_at=excluded.updated_at",
            (session_id, workspace_id, line_id, now),
        )

    def _touch_line(
        self,
        conn,
        line_id,
        concept_id,
        domain_id,
        event_id,
        session_id,
        workspace_id,
        occurred_at,
    ):
        now = util.now_iso()
        row = conn.execute(
            "SELECT * FROM learning_line_state WHERE line_id=?", (line_id,)
        ).fetchone()
        if row is None:
            conn.execute(
                "INSERT INTO learning_line_state"
                "(line_id,current_concept_id,current_domain_id,last_event_id,last_session_id,"
                "last_workspace_id,last_active_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
                (
                    line_id,
                    concept_id,
                    domain_id,
                    event_id,
                    session_id,
                    workspace_id,
                    occurred_at,
                    now,
                ),
            )
        else:
            conn.execute(
                "UPDATE learning_line_state SET current_concept_id=?,current_domain_id=?,"
                "last_event_id=?,last_session_id=COALESCE(?,last_session_id),"
                "last_workspace_id=COALESCE(?,last_workspace_id),last_active_at=?,"
                "rev=rev+1,updated_at=? WHERE line_id=?",
                (
                    concept_id,
                    domain_id,
                    event_id,
                    session_id,
                    workspace_id,
                    occurred_at,
                    now,
                    line_id,
                ),
            )
        self._bind_session(conn, session_id, workspace_id, line_id, now)

    def upsert_line_state(
        self,
        line_id,
        current_concept_id=None,
        current_domain_id=None,
        current_position=None,
        status=None,
        last_active_at=None,
        expected_rev=None,
        session_id=None,
        workspace_id=None,
    ):
        line_id = required_id(line_id, "line_id")
        if expected_rev is not None and (
            isinstance(expected_rev, bool)
            or not isinstance(expected_rev, int)
            or expected_rev < 0
        ):
            raise bad_request("expected_rev 必须是非负整数")
        if current_position is not None:
            current_position = json_dict(current_position, "current_position")
        with self._write() as conn:
            row = conn.execute(
                "SELECT * FROM learning_line_state WHERE line_id=?", (line_id,)
            ).fetchone()
            actual_rev = row["rev"] if row else 0
            if expected_rev is not None and expected_rev != actual_rev:
                raise conflict(
                    "LineState revision 冲突",
                    {"line_id": line_id, "expected": expected_rev, "actual": actual_rev},
                )
            concept_id = current_concept_id or (row["current_concept_id"] if row else None)
            domain_id = current_domain_id or (row["current_domain_id"] if row else None)
            if concept_id:
                self._ensure_concept(conn, concept_id)
            if domain_id:
                self._ensure_domain(conn, domain_id)
                if concept_id and not self._is_member(conn, concept_id, domain_id):
                    raise bad_request("current concept 不属于 current domain")
            position = (
                current_position
                if current_position is not None
                else (_json_load(row["current_position_json"], {}) if row else {})
            )
            status = status or (row["status"] if row else "active")
            if status not in LINE_STATUSES:
                raise bad_request("未知 LineState status", {"allowed": list(LINE_STATUSES)})
            active_at = last_active_at or util.now_iso()
            now = util.now_iso()
            session_id = session_id or (row["last_session_id"] if row else None)
            workspace_id = workspace_id or (row["last_workspace_id"] if row else None)
            if row is None:
                conn.execute(
                    "INSERT INTO learning_line_state"
                    "(line_id,status,current_concept_id,current_domain_id,current_position_json,"
                    "last_session_id,last_workspace_id,last_active_at,updated_at)"
                    " VALUES(?,?,?,?,?,?,?,?,?)",
                    (
                        line_id,
                        status,
                        concept_id,
                        domain_id,
                        canonical_json(position),
                        session_id,
                        workspace_id,
                        active_at,
                        now,
                    ),
                )
            else:
                conn.execute(
                    "UPDATE learning_line_state SET status=?,current_concept_id=?,"
                    "current_domain_id=?,current_position_json=?,last_session_id=?,"
                    "last_workspace_id=?,last_active_at=?,rev=rev+1,updated_at=? WHERE line_id=?",
                    (
                        status,
                        concept_id,
                        domain_id,
                        canonical_json(position),
                        session_id,
                        workspace_id,
                        active_at,
                        now,
                        line_id,
                    ),
                )
            self._bind_session(conn, session_id, workspace_id, line_id, now)
            return self._line_dto(
                conn.execute(
                    "SELECT * FROM learning_line_state WHERE line_id=?", (line_id,)
                ).fetchone()
            )

    def bind_session(self, session_id, line_id, workspace_id=None):
        session_id = required_id(session_id, "session_id")
        line_id = required_id(line_id, "line_id")
        with self._write() as conn:
            row = conn.execute(
                "SELECT * FROM learning_line_state WHERE line_id=?", (line_id,)
            ).fetchone()
            if row is None:
                raise not_found("LineState 不存在", {"line_id": line_id})
            now = util.now_iso()
            self._bind_session(conn, session_id, workspace_id, line_id, now)
            conn.execute(
                "UPDATE learning_line_state SET last_session_id=?,last_workspace_id=?,"
                "last_active_at=?,rev=rev+1,updated_at=? WHERE line_id=?",
                (session_id, workspace_id, now, now, line_id),
            )
            return {"session_id": session_id, "workspace_id": workspace_id, "line_id": line_id}

    def get_line_state(self, line_id):
        line_id = required_id(line_id, "line_id")
        with self._read() as conn:
            row = conn.execute(
                "SELECT * FROM learning_line_state WHERE line_id=?", (line_id,)
            ).fetchone()
            if row is None:
                raise not_found("LineState 不存在", {"line_id": line_id})
            return self._line_dto(row)

    def resume_summary(self, line_id=None, session_id=None, workspace_id=None):
        with self._read() as conn:
            row = None
            if line_id:
                row = conn.execute(
                    "SELECT * FROM learning_line_state WHERE line_id=?", (line_id,)
                ).fetchone()
                if row is None:
                    raise not_found("LineState 不存在", {"line_id": line_id})
            elif session_id:
                row = conn.execute(
                    "SELECT ls.* FROM learning_session_binding b JOIN learning_line_state ls"
                    " ON ls.line_id=b.line_id WHERE b.session_id=?", (session_id,)
                ).fetchone()
            elif workspace_id:
                row = conn.execute(
                    "SELECT ls.* FROM learning_session_binding b JOIN learning_line_state ls"
                    " ON ls.line_id=b.line_id WHERE b.workspace_id=?"
                    " ORDER BY b.updated_at DESC,b.line_id LIMIT 1",
                    (workspace_id,),
                ).fetchone()
                if row is None:
                    row = conn.execute(
                        "SELECT * FROM learning_line_state WHERE last_workspace_id=?"
                        " ORDER BY last_active_at DESC,line_id LIMIT 1",
                        (workspace_id,),
                    ).fetchone()
            else:
                rows = conn.execute(
                    "SELECT * FROM learning_line_state WHERE status='active'"
                    " ORDER BY last_active_at DESC,line_id"
                ).fetchall()
                if len(rows) > 1:
                    return {
                        "status": "ambiguous",
                        "line": None,
                        "candidates": [self._line_dto(item) for item in rows],
                    }
                row = rows[0] if rows else None
            if row is None:
                return {"status": "empty", "line": None, "candidates": []}
            line = self._line_dto(row)
            concept = None
            domain = None
            progress = []
            graph = None
            if line["current_concept_id"]:
                concept = self._concept_dto(
                    conn, self._ensure_concept(conn, line["current_concept_id"])
                )
                progress = [
                    self._progress_dto(
                        line["current_concept_id"],
                        Scope.of(p["scope_type"], p["domain_id"], p["line_id"]),
                        p,
                    )
                    for p in conn.execute(
                        "SELECT * FROM learning_concept_progress WHERE concept_id=?"
                        " ORDER BY scope_key",
                        (line["current_concept_id"],),
                    ).fetchall()
                ]
                graph = self._graph_conn(
                    conn, root_concept_id=line["current_concept_id"], depth=1
                )
            if line["current_domain_id"]:
                domain = self._domain_dto(
                    self._ensure_domain(conn, line["current_domain_id"])
                )
            recent = [
                self._event_dto(conn, item["event_id"])
                for item in conn.execute(
                    "SELECT event_id FROM learning_event WHERE line_id=?"
                    " ORDER BY occurred_at DESC,event_id DESC LIMIT 5",
                    (line["line_id"],),
                ).fetchall()
            ]
            return {
                "status": "ok",
                "line": line,
                "current_concept": concept,
                "current_domain": domain,
                "progress": progress,
                "recent_events": recent,
                "graph": graph,
                "candidates": [],
            }

    # ---- Graph DTO --------------------------------------------------

    def graph(
        self,
        root_concept_id=None,
        domain_id=None,
        depth=1,
        relation_types=None,
        direction="both",
        max_nodes=200,
    ):
        with self._read() as conn:
            return self._graph_conn(
                conn,
                root_concept_id,
                domain_id,
                depth,
                relation_types,
                direction,
                max_nodes,
            )

    def _graph_conn(
        self,
        conn,
        root_concept_id=None,
        domain_id=None,
        depth=1,
        relation_types=None,
        direction="both",
        max_nodes=200,
    ):
        if isinstance(depth, bool) or not isinstance(depth, int) or not 0 <= depth <= 8:
            raise bad_request("depth 必须是 0..8 的整数")
        if direction not in ("out", "in", "both"):
            raise bad_request("direction 必须是 out/in/both")
        if isinstance(max_nodes, bool) or not isinstance(max_nodes, int) or not 1 <= max_nodes <= 1000:
            raise bad_request("max_nodes 必须是 1..1000 的整数")
        if relation_types:
            relation_types = sorted({relation_type(r) for r in relation_types})
        else:
            relation_types = list(RELATION_TYPES)
        roots = []
        truncated = False
        if root_concept_id:
            self._ensure_concept(conn, root_concept_id)
            roots = [root_concept_id]
        elif domain_id:
            self._ensure_domain(conn, domain_id)
            rows = conn.execute(
                "SELECT concept_id FROM learning_concept_domain WHERE domain_id=?"
                " ORDER BY concept_id LIMIT ?",
                (domain_id, max_nodes + 1),
            ).fetchall()
            if len(rows) > max_nodes:
                truncated = True
                rows = rows[:max_nodes]
            roots = [
                row["concept_id"]
                for row in rows
            ]
        else:
            roots = [
                row["concept_id"]
                for row in conn.execute(
                    "SELECT concept_id FROM learning_concept ORDER BY concept_id LIMIT ?",
                    (max_nodes,),
                ).fetchall()
            ]
            depth = 0
        # BFS 每轮重新读取候选边，数据量在学习图谱的受控 depth/max_nodes 内有界。
        visited = set(roots)
        frontier = set(roots)
        for _ in range(depth):
            if not frontier or truncated:
                break
            placeholders = ",".join("?" for _ in frontier)
            rel_placeholders = ",".join("?" for _ in relation_types)
            if direction == "out":
                where = "relation IN (%s) AND src_concept_id IN (%s)" % (
                    rel_placeholders,
                    placeholders,
                )
                params = relation_types + list(frontier)
            elif direction == "in":
                where = "relation IN (%s) AND dst_concept_id IN (%s)" % (
                    rel_placeholders,
                    placeholders,
                )
                params = relation_types + list(frontier)
            else:
                where = "relation IN (%s) AND (src_concept_id IN (%s) OR dst_concept_id IN (%s))" % (
                    rel_placeholders,
                    placeholders,
                    placeholders,
                )
                params = relation_types + list(frontier) + list(frontier)
            rows = conn.execute("SELECT src_concept_id,dst_concept_id FROM learning_edge WHERE " + where, params).fetchall()
            next_frontier = set()
            for edge in rows:
                candidates = []
                if direction in ("out", "both") and edge["src_concept_id"] in frontier:
                    candidates.append(edge["dst_concept_id"])
                if direction in ("in", "both") and edge["dst_concept_id"] in frontier:
                    candidates.append(edge["src_concept_id"])
                for candidate in candidates:
                    if candidate not in visited:
                        if len(visited) >= max_nodes:
                            truncated = True
                            break
                        visited.add(candidate)
                        next_frontier.add(candidate)
                if truncated:
                    break
            frontier = next_frontier
        if not visited:
            return {"nodes": [], "edges": [], "domain_progress": [], "truncated": False}
        placeholders = ",".join("?" for _ in visited)
        node_rows = conn.execute(
            "SELECT * FROM learning_concept WHERE concept_id IN (%s) ORDER BY concept_id" % placeholders,
            list(visited),
        ).fetchall()
        nodes = []
        for row in node_rows:
            concept = self._concept_dto(conn, row)
            progress_rows = conn.execute(
                "SELECT * FROM learning_concept_progress WHERE concept_id=? ORDER BY scope_key",
                (row["concept_id"],),
            ).fetchall()
            nodes.append(
                {
                    "id": row["concept_id"],
                    **concept,
                    "progress": [
                        self._progress_dto(
                            row["concept_id"],
                            Scope.of(p["scope_type"], p["domain_id"], p["line_id"]),
                            p,
                        )
                        for p in progress_rows
                    ],
                }
            )
        edge_rows = conn.execute(
            "SELECT * FROM learning_edge WHERE src_concept_id IN (%s)"
            " AND dst_concept_id IN (%s) ORDER BY edge_id" % (placeholders, placeholders),
            list(visited) + list(visited),
        ).fetchall()
        edges = [
            {
                "id": row["edge_id"],
                "source": row["src_concept_id"],
                "target": row["dst_concept_id"],
                "type": row["relation"],
                "metadata": _json_load(row["metadata_json"], {}),
            }
            for row in edge_rows
            if row["relation"] in relation_types
        ]
        domain_ids = {domain_id} if domain_id else set()
        for node in nodes:
            domain_ids.update(d["domain_id"] for d in node["domains"])
        domain_progress = [
            self.get_domain_progress(d) for d in sorted(domain_ids) if d
        ]
        return {
            "root_concept_id": root_concept_id,
            "domain_id": domain_id,
            "depth": depth,
            "direction": direction,
            "nodes": nodes,
            "edges": edges,
            "domain_progress": domain_progress,
            "truncated": truncated,
        }

    # ---- 旧学习线文本迁移（只新增映射，不修改旧 JSON） ---------------

    def _migrate_items(
        self,
        conn,
        items,
        domain_id,
        field,
        collection_id,
        line_id,
        mastered,
    ):
        self._ensure_domain(conn, domain_id)
        if not isinstance(items, (list, tuple)):
            raise bad_request("旧学习项必须是数组", {"field": field})
        result = []
        seen = set()
        for item in items:
            identity = legacy_identity(item, field)
            if identity in seen:
                continue
            seen.add(identity)
            text = legacy_text(item, field)
            mapping = conn.execute(
                "SELECT * FROM learning_legacy_concept_map WHERE identity=?", (identity,)
            ).fetchone()
            created = mapping is None
            if created:
                concept_id = legacy_concept_id(identity)
                existing = conn.execute(
                    "SELECT concept_id FROM learning_concept WHERE concept_id=?", (concept_id,)
                ).fetchone()
                if existing is None:
                    slug = "legacy-" + util.sha256_text(identity)[:20]
                    self._create_concept(
                        conn,
                        text,
                        concept_id,
                        slug,
                        "legacy",
                        [domain_id],
                        {"migration": "legacy-line-v1", "identity": identity},
                    )
                conn.execute(
                    "INSERT INTO learning_legacy_concept_map"
                    "(identity,concept_id,normalized_text,created_at) VALUES(?,?,?,?)",
                    (identity, concept_id, text, util.now_iso()),
                )
            else:
                concept_id = mapping["concept_id"]
                self._ensure_concept(conn, concept_id)
                if not self._is_member(conn, concept_id, domain_id):
                    self._assign_domain(conn, concept_id, domain_id, "legacy")
            conn.execute(
                "INSERT OR IGNORE INTO learning_legacy_item_map"
                "(collection_id,line_id,field,identity,concept_id,source_json,migrated_at)"
                " VALUES(?,?,?,?,?,?,?)",
                (
                    collection_id or "",
                    line_id or "",
                    field,
                    identity,
                    concept_id,
                    canonical_json(item),
                    util.now_iso(),
                ),
            )
            output = {
                "field": field,
                "identity": identity,
                "text": text,
                "concept_id": concept_id,
                "created": created,
                "event_id": None,
            }
            if mastered:
                event_id = legacy_event_id(collection_id, line_id, domain_id, identity)
                request = self._training_request(
                    event_id,
                    concept_id,
                    1.0,
                    "domain",
                    domain_id,
                    None,
                    "legacy_mastered",
                    None,
                    None,
                    {"legacy_item": item},
                    {
                        "migration": "legacy-line-v1",
                        "collection_id": collection_id or "",
                        "line_id": line_id or "",
                        "identity": identity,
                    },
                    [],
                    None,
                )
                event = self._record_training(conn, request)
                output["event_id"] = event["event_id"]
                output["event_idempotent"] = event["idempotent"]
            result.append(output)
        return result

    def migrate_legacy_items(
        self,
        items,
        domain_id,
        field="topic",
        collection_id="",
        line_id="",
        mastered=False,
    ):
        with self._write() as conn:
            return self._migrate_items(
                conn, items, domain_id, field, collection_id, line_id, mastered
            )

    def migrate_legacy_line(self, line, domain_id, collection_id=""):
        if not isinstance(line, dict):
            raise bad_request("旧学习线必须是对象")
        line_id = required_id(line.get("line_id"), "line_id")
        output = {"line_id": line_id, "items": [], "events": []}
        with self._write() as conn:
            for field, key, mastered in (
                ("mastered", "topic", True),
                ("review_queue", "topic", False),
                ("open_questions", "question", False),
                ("next_actions", "action", False),
            ):
                items = self._migrate_items(
                    conn,
                    line.get(field) or [],
                    domain_id,
                    key,
                    collection_id,
                    line_id,
                    mastered,
                )
                output["items"].extend(items)
                output["events"].extend(
                    item["event_id"] for item in items if item["event_id"]
                )
        return output
