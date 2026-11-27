"""笔记：notes/<slug>.md 的创建、读取、PATCH 与索引维护。

- 文件是唯一真相；frontmatter 用极简 YAML 子集（frontmatter.py）。
- 正文变化 rev+1；PATCH 必须带 base_rev，否则 409 conflict。
- frontmatter 坏掉时笔记状态为 error，不自动修复。
- 每次写入后重新切块并更新 FTS/trigram 索引。
"""

import json
import os
import sqlite3

from . import chunking, frontmatter, lines as lines_mod, util
from .errors import bad_request, conflict, not_found

NOTE_TYPES = ("concept", "session", "plan", "speculation", "answer")
DEFAULT_TYPE = "concept"
MAX_TITLE = 200
MAX_DEDUPE_KEY = 128


def _notes_dir(collection):
    util.ensure_dir(collection.notes_dir, 0o700)
    return collection.notes_dir


def _like(value):
    escaped = (
        value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    )
    return "%" + escaped + "%"


def _slug_exists(collection, slug):
    if os.path.exists(os.path.join(collection.notes_dir, slug + ".md")):
        return True
    try:
        row = collection.db.doc_by_slug(slug)
    except Exception:
        return False
    return row is not None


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


def _validate_dedupe_key(dedupe_key):
    """去重键：可选，≤128 字符；空串等价于不传。"""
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
    """返回 (meta, body, raw, error)；error 非空表示 frontmatter 坏掉。"""
    raw = util.read_text(path)
    try:
        meta, body, _ = frontmatter.parse(raw)
        return meta, body, raw, None
    except ValueError as exc:
        return {}, raw, raw, str(exc)


def _index_note(
    collection,
    doc_id,
    slug,
    title,
    body,
    rel_path,
    line_id,
    note_type,
    tags,
    rev,
    created_at,
    updated_at,
    status="ok",
    sources=None,
    index_error=None,
    provider=None,
    handle=None,
    dedupe_key=None,
):
    parsed = chunking.build_note_chunks(body)
    sha = util.sha256_text(body)
    now = util.now_iso()
    with collection.db.tx() as conn:
        row = collection.db.doc(doc_id, conn)
        if row is None:
            conn.execute(
                "INSERT INTO doc(doc_id, kind, slug, title, rel_path, source_path,"
                " format, sha256, chars, pages, status, line_id, note_type,"
                " tags_json, meta_json, created_at, updated_at)"
                " VALUES(?, 'note', ?, ?, ?, NULL, 'md', ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)",
                (
                    doc_id,
                    slug,
                    title,
                    rel_path,
                    sha,
                    parsed["chars"],
                    status,
                    line_id,
                    note_type,
                    util.json_dumps(tags),
                    util.json_dumps({"index_error": index_error} if index_error else {}),
                    created_at,
                    updated_at,
                ),
            )
        else:
            conn.execute(
                "UPDATE doc SET slug=?, title=?, rel_path=?, sha256=?, chars=?,"
                " status=?, line_id=?, note_type=?, tags_json=?, meta_json=?,"
                " updated_at=? WHERE doc_id=?",
                (
                    slug,
                    title,
                    rel_path,
                    sha,
                    parsed["chars"],
                    status,
                    line_id,
                    note_type,
                    util.json_dumps(tags),
                    util.json_dumps({"index_error": index_error} if index_error else {}),
                    updated_at,
                    doc_id,
                ),
            )
        conn.execute("DELETE FROM chunk WHERE doc_id=?", (doc_id,))
        collection.db.insert_chunks(doc_id, parsed["chunks"], conn)
        conn.execute(
            "INSERT INTO note(note_id, rev, created_at, updated_at, sources_json)"
            " VALUES(?, ?, ?, ?, ?)"
            " ON CONFLICT(note_id) DO UPDATE SET rev=excluded.rev,"
            " updated_at=excluded.updated_at, sources_json=excluded.sources_json",
            (
                doc_id,
                int(rev),
                created_at,
                updated_at,
                util.json_dumps(sources or []),
            ),
        )
        if dedupe_key:
            # 与上面的 note 写入同一事务：唯一索引冲突时整笔回滚。
            collection.db.set_note_dedupe_key(doc_id, dedupe_key, conn)
    collection.mark_fresh()
    if provider is not None and getattr(provider, "has_key", False):
        from . import ingest as ingest_mod

        if not ingest_mod.embed_chunks(collection, doc_id, provider, handle):
            collection.mark_stale("embedding_failed")
    return parsed["chars"]


def create_note(
    collection,
    title,
    body="",
    note_type=None,
    line=None,
    tags=None,
    provider=None,
    handle=None,
    dedupe_key=None,
):
    title = _validate_title(title)
    note_type = _validate_type(note_type)
    if body is None:
        body = ""
    if not isinstance(body, str):
        raise bad_request("笔记正文必须是字符串")
    line_id = None
    if line not in (None, ""):
        if not isinstance(line, str):
            raise bad_request("line 必须是学习线 id")
        lines_mod.get_line(collection, line)  # 不存在 → not_found
        line_id = line
    tag_list = util.coerce_str_list(tags)
    dedupe_key = _validate_dedupe_key(dedupe_key)

    if dedupe_key:
        existing = collection.db.note_by_dedupe_key(dedupe_key)
        if existing is not None:
            # 同一个去重键只落一条：不写文件、不写库，直接回已有笔记。
            return _duplicate_result(existing)

    _notes_dir(collection)
    slug = util.unique_name(
        util.slugify(title, fallback="note", max_len=60),
        lambda key: _slug_exists(collection, key),
    )
    note_id = util.new_id("n", 10)
    now = util.now_iso()
    meta = {
        "id": note_id,
        "title": title,
        "collection": collection.collection_id,
        "line": line_id,
        "type": note_type,
        "tags": tag_list,
        "sources": [],
        "created": now,
        "updated": now,
        "rev": 1,
    }
    rel_path = "notes/%s.md" % slug
    path = util.safe_join(collection.path, rel_path)
    util.atomic_write_text(path, _file_text(meta, body), mode=0o600, backup=True)
    try:
        _index_note(
            collection,
            note_id,
            slug,
            title,
            body,
            rel_path,
            line_id,
            note_type,
            tag_list,
            1,
            now,
            now,
            provider=provider,
            handle=handle,
            dedupe_key=dedupe_key,
        )
    except sqlite3.IntegrityError as exc:
        # 跨进程并发：唯一索引拦下第二条。清掉刚落盘的文件，返回已有笔记。
        if not dedupe_key or "note.dedupe_key" not in str(exc):
            raise
        existing = collection.db.note_by_dedupe_key(dedupe_key)
        if existing is None:
            raise
        try:
            os.unlink(path)
        except OSError:
            pass
        return _duplicate_result(existing)
    collection.store.audit(
        {
            "tool": "notes.create",
            "collection": collection.collection_id,
            "target": rel_path,
            "rev": 1,
            "result": "ok",
        }
    )
    return {
        "note_id": note_id,
        "slug": slug,
        "title": title,
        "rev": 1,
        "path": path,
    }


def _duplicate_result(note_row):
    return {
        "note_id": note_row["note_id"],
        "duplicate_of": True,
        "rev": util.int_or(note_row.get("rev"), 1),
    }


def _doc_row(collection, note_id):
    row = collection.db.doc(note_id)
    if row is None or row.get("kind") != "note":
        raise not_found("笔记不存在", {"note_id": note_id})
    return row


def get_note(collection, note_id):
    doc = _doc_row(collection, note_id)
    rel_path = doc.get("rel_path") or ("notes/%s.md" % doc["slug"])
    path = util.safe_join(collection.path, rel_path)
    if not os.path.isfile(path):
        raise not_found("笔记文件不存在", {"note_id": note_id, "path": rel_path})
    meta, body, raw, error = _read_file(path)
    note_row = collection.db.note_row(note_id) or {}
    rev = meta.get("rev")
    if not isinstance(rev, int):
        rev = util.int_or(note_row.get("rev"), 1)
    payload = {
        "note_id": note_id,
        "slug": doc.get("slug"),
        "title": meta.get("title") or doc.get("title"),
        "body": body,
        "frontmatter": meta,
        "rev": rev,
        "created_at": meta.get("created") or doc.get("created_at"),
        "updated_at": meta.get("updated") or doc.get("updated_at"),
        "path": path,
    }
    if error:
        payload["status"] = "error"
        payload["error"] = error
    return payload


def update_note(collection, note_id, body, base_rev, provider=None, handle=None):
    if not isinstance(base_rev, int) or isinstance(base_rev, bool):
        raise bad_request("缺少或非法的 base_rev")
    if body is None or not isinstance(body, str):
        raise bad_request("缺少笔记正文 body")
    doc = _doc_row(collection, note_id)
    rel_path = doc.get("rel_path") or ("notes/%s.md" % doc["slug"])
    path = util.safe_join(collection.path, rel_path)
    if not os.path.isfile(path):
        raise not_found("笔记文件不存在", {"note_id": note_id, "path": rel_path})
    meta, _old_body, _raw, error = _read_file(path)
    if error:
        raise conflict(
            "笔记 frontmatter 已损坏，拒绝自动改写，请先人工修复",
            {"note_id": note_id, "reason": error},
        )
    current = meta.get("rev")
    if not isinstance(current, int):
        current = util.int_or((collection.db.note_row(note_id) or {}).get("rev"), 1)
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
    util.atomic_write_text(
        path, _file_text(new_meta, body), mode=0o600, backup=True
    )
    tags = util.coerce_str_list(new_meta.get("tags"))
    note_type = new_meta.get("type") or doc.get("note_type") or DEFAULT_TYPE
    line_id = new_meta.get("line")
    _index_note(
        collection,
        note_id,
        doc["slug"],
        new_meta.get("title") or doc["title"],
        body,
        rel_path,
        line_id if isinstance(line_id, str) else None,
        note_type,
        tags,
        current + 1,
        new_meta.get("created") or doc.get("created_at") or now,
        now,
        sources=util.coerce_str_list(new_meta.get("sources")),
        provider=provider,
        handle=handle,
    )
    collection.store.audit(
        {
            "tool": "notes.update",
            "collection": collection.collection_id,
            "target": rel_path,
            "rev": current + 1,
            "result": "ok",
        }
    )
    return {"note_id": note_id, "rev": current + 1}


def list_notes(collection, line=None, note_type=None, q=None):
    sql = (
        "SELECT d.doc_id, d.slug, d.title, d.line_id, d.note_type, d.tags_json,"
        " d.created_at, d.updated_at, n.rev, n.dedupe_key"
        " FROM doc d JOIN note n ON n.note_id = d.doc_id WHERE d.kind='note'"
    )
    params = []
    if line:
        sql += " AND d.line_id=?"
        params.append(line)
    if note_type:
        sql += " AND d.note_type=?"
        params.append(note_type)
    if q:
        sql += " AND (d.title LIKE ? ESCAPE '\\' OR d.doc_id IN"
        sql += " (SELECT doc_id FROM chunk WHERE text LIKE ? ESCAPE '\\'))"
        pattern = _like(q)
        params.extend([pattern, pattern])
    sql += " ORDER BY d.updated_at DESC, d.slug"
    with collection.db.connection() as conn:
        rows = conn.execute(sql, params).fetchall()
    out = []
    for row in rows:
        try:
            tags = json.loads(row["tags_json"] or "[]")
        except ValueError:
            tags = []
        if not isinstance(tags, list):
            tags = []
        out.append(
            {
                "note_id": row["doc_id"],
                "slug": row["slug"],
                "title": row["title"],
                "line": row["line_id"],
                "type": row["note_type"],
                "tags": tags,
                "rev": util.int_or(row["rev"], 1),
                "created_at": row["created_at"],
                "updated_at": row["updated_at"],
                "dedupe_key": row["dedupe_key"],
            }
        )
    return out
