"""全局笔记的 ``[[slug]]`` 链接投影：出链、反链与一跳关联。

正文里的 ``[[slug]]`` / ``[[slug|别名]]`` 是笔记间链接；带 ``#`` 的形式
（``[[slug#p12]]``、``[[slug#heading]]``）是资料引用，不进本表。

文件仍是笔记的真相，本表只是可重建投影：``replace_links`` 用正文整体
重建某个笔记的出链。本模块只依赖标准库，不 import GlobalNotes / HTTP；
也不管理事务，调用方负责事务边界（本模块不 commit / rollback）。
"""

import re

# note_link 的投影 schema；doc 表由调用方保证已存在。
SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS note_link (
  src_note_id TEXT NOT NULL REFERENCES doc(doc_id) ON DELETE CASCADE,
  dst_slug    TEXT NOT NULL,
  dst_note_id TEXT,
  rel         TEXT NOT NULL DEFAULT 'links',
  created_at  TEXT NOT NULL,
  PRIMARY KEY (src_note_id, dst_slug)
);
CREATE INDEX IF NOT EXISTS note_link_dst ON note_link(dst_slug);
CREATE INDEX IF NOT EXISTS note_link_dst_id ON note_link(dst_note_id);
"""

_WIKILINK_RE = re.compile(r"\[\[([^\[\]\r\n]+?)\]\]")


def ensure_schema(conn):
    """创建 ``note_link`` 表与索引，幂等。"""
    conn.executescript(SCHEMA_SQL)


def parse_links(body):
    """提取正文中的笔记 slug，按首次出现顺序去重。

    ``[[slug]]`` 与 ``[[slug|别名]]`` 只取 slug；空目标、带 ``#`` 的
    资料引用（``[[slug#p12]]``）跳过。
    """
    slugs = []
    seen = set()
    for match in _WIKILINK_RE.finditer(body or ""):
        target = match.group(1).split("|", 1)[0].strip()
        if not target or "#" in target or target in seen:
            continue
        seen.add(target)
        slugs.append(target)
    return slugs


def replace_links(conn, note_id, body, now):
    """用 ``body`` 中的笔记链接整体替换 ``note_id`` 的出链。

    先删除旧链接，再逐条写入；``dst_note_id`` 在写入时按
    ``doc WHERE kind='note' AND slug=?`` 解析，悬挂链接留 NULL。
    返回写入的唯一链接数（正文重复的 slug 已去重）。
    """
    slugs = parse_links(body)
    conn.execute("DELETE FROM note_link WHERE src_note_id = ?", (note_id,))
    written = 0
    for slug in slugs:
        row = conn.execute(
            "SELECT doc_id FROM doc WHERE kind = 'note' AND slug = ?"
            " ORDER BY doc_id LIMIT 1",
            (slug,),
        ).fetchone()
        dst_note_id = row[0] if row is not None else None
        conn.execute(
            "INSERT OR REPLACE INTO note_link"
            "(src_note_id, dst_slug, dst_note_id, rel, created_at)"
            " VALUES (?, ?, ?, 'links', ?)",
            (note_id, slug, dst_note_id, now),
        )
        written += 1
    return written


def outgoing(conn, note_id):
    """返回 ``note_id`` 的出链。

    每项 ``{slug, dst_note_id, title, exists}``；目标按 slug 现解析，
    悬挂链接 ``dst_note_id`` 为 ``None``、``exists`` 为 ``False``、
    ``title`` 回落为 slug。
    """
    rows = conn.execute(
        "SELECT l.dst_slug, d.doc_id, d.title"
        " FROM note_link AS l"
        " LEFT JOIN doc AS d ON d.kind = 'note' AND d.slug = l.dst_slug"
        " WHERE l.src_note_id = ?"
        " ORDER BY l.rowid",
        (note_id,),
    ).fetchall()
    result = []
    for slug, dst_note_id, title in rows:
        exists = dst_note_id is not None
        result.append(
            {
                "slug": slug,
                "dst_note_id": dst_note_id,
                "title": title if exists else slug,
                "exists": exists,
            }
        )
    return result


def backlinks(conn, slug):
    """返回引用了 ``slug`` 的笔记。

    每项 ``{note_id, slug, title, created_at}``，其中 ``slug``/``title``
    是来源笔记的，``created_at`` 是链接写入时间；来源笔记已不存在时跳过。
    """
    rows = conn.execute(
        "SELECT l.src_note_id, d.slug, d.title, l.created_at"
        " FROM note_link AS l"
        " JOIN doc AS d ON d.doc_id = l.src_note_id AND d.kind = 'note'"
        " WHERE l.dst_slug = ?"
        " ORDER BY l.created_at DESC, d.slug ASC, l.src_note_id ASC",
        (slug,),
    ).fetchall()
    return [
        {
            "note_id": row[0],
            "slug": row[1],
            "title": row[2],
            "created_at": row[3],
        }
        for row in rows
    ]


def related(conn, note_id, limit=10):
    """一跳相关：出链目标 + 反链来源，按 ``note_id`` 去重。

    每项 ``{note_id, slug, title, relation}``，``relation`` 为
    ``"outgoing"`` 或 ``"backlink"``；悬挂出链与自链接跳过。同一笔记
    既是出链又是反链时保留 ``"outgoing"``。结果先出链（正文顺序）后
    反链（新链接在前），``limit`` 在去重后生效。
    """
    try:
        limit = int(limit)
    except (TypeError, ValueError):
        limit = 10
    if limit <= 0:
        return []

    result = []
    seen = set()

    for item in outgoing(conn, note_id):
        dst_note_id = item["dst_note_id"]
        if not item["exists"] or dst_note_id == note_id or dst_note_id in seen:
            continue
        seen.add(dst_note_id)
        result.append(
            {
                "note_id": dst_note_id,
                "slug": item["slug"],
                "title": item["title"],
                "relation": "outgoing",
            }
        )
        if len(result) >= limit:
            return result

    row = conn.execute(
        "SELECT slug FROM doc WHERE doc_id = ? AND kind = 'note'",
        (note_id,),
    ).fetchone()
    if row is not None:
        for item in backlinks(conn, row[0]):
            if item["note_id"] == note_id or item["note_id"] in seen:
                continue
            seen.add(item["note_id"])
            result.append(
                {
                    "note_id": item["note_id"],
                    "slug": item["slug"],
                    "title": item["title"],
                    "relation": "backlink",
                }
            )
            if len(result) >= limit:
                return result
    return result
