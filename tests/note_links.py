#!/usr/bin/env python3
"""note_links 自测：[[slug]] 投影、出链、反链与一跳关联。

纯标准库、临时 sqlite、不碰真实仓库；只建最小 doc 表，不建完整 schema。
用法：python3 tests/note_links.py
退出码 0 = 全绿。
"""

import os
import sqlite3
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))

from kb import note_links  # noqa: E402

FAILS = []
CHECKS = [0]


def check(name, cond, detail=""):
    CHECKS[0] += 1
    if not cond:
        FAILS.append(name)
        print("✗ %s%s" % (name, (": " + detail) if detail else ""))


def make_conn(path):
    conn = sqlite3.connect(path, isolation_level=None)
    conn.execute("PRAGMA foreign_keys=ON")
    conn.executescript(
        """
        CREATE TABLE doc (
          doc_id TEXT PRIMARY KEY,
          kind   TEXT NOT NULL,
          slug   TEXT NOT NULL,
          title  TEXT NOT NULL
        );
        CREATE UNIQUE INDEX doc_kind_slug ON doc(kind, slug);
        """
    )
    return conn


def add_note(conn, note_id, slug, title, kind="note"):
    conn.execute(
        "INSERT INTO doc(doc_id, kind, slug, title) VALUES (?, ?, ?, ?)",
        (note_id, kind, slug, title),
    )


def test_note_links():
    with tempfile.TemporaryDirectory() as tmp:
        conn = make_conn(os.path.join(tmp, "index.sqlite"))
        note_links.ensure_schema(conn)
        note_links.ensure_schema(conn)  # 幂等

        cols = {
            row[1]: row for row in conn.execute("PRAGMA table_info(note_link)")
        }
        check(
            "schema 列齐全且顺序正确",
            list(cols)
            == ["src_note_id", "dst_slug", "dst_note_id", "rel", "created_at"],
            repr(list(cols)),
        )
        check("rel 默认值为 links", cols["rel"][4] == "'links'", repr(cols["rel"]))
        check(
            "复合主键 (src_note_id, dst_slug)",
            cols["src_note_id"][5] == 1 and cols["dst_slug"][5] == 2,
            "%s/%s" % (cols["src_note_id"][5], cols["dst_slug"][5]),
        )
        indexes = {row[1] for row in conn.execute("PRAGMA index_list(note_link)")}
        check(
            "反链/目标索引存在",
            {"note_link_dst", "note_link_dst_id"} <= indexes,
            repr(indexes),
        )

        add_note(conn, "n_a", "a", "笔记 A")
        add_note(conn, "n_b", "b", "笔记 B")
        add_note(conn, "n_c", "c", "笔记 C")
        add_note(conn, "n_src", "src", "资料 S", kind="source")
        add_note(conn, "n_root", "root", "根笔记")

        t1 = "2026-11-30T11:00:00+08:00"
        t2 = "2026-11-30T12:00:00+08:00"
        t3 = "2026-11-30T13:00:00+08:00"
        t4 = "2026-11-30T14:00:00+08:00"
        t5 = "2026-11-30T15:00:00+08:00"
        t6 = "2026-11-30T16:00:00+08:00"

        body = (
            "见 [[a]]、[[b|别名 B]]、重复 [[a]]，"
            "引用 [[c#p1]]，资料 [[src]]，悬挂 [[ghost]]"
        )
        written = note_links.replace_links(conn, "n_root", body, t1)
        check("写入数=4：a/b/src/ghost，重复与带 # 的跳过", written == 4, repr(written))

        got = note_links.outgoing(conn, "n_root")
        check("出链数=4", len(got) == 4, repr(got))
        check(
            "出链保持正文首次出现顺序",
            [x["slug"] for x in got] == ["a", "b", "src", "ghost"],
            repr(got),
        )
        check(
            "a 解析到 note id 与标题",
            got[0] == {
                "slug": "a",
                "dst_note_id": "n_a",
                "title": "笔记 A",
                "exists": True,
            },
            repr(got[0]),
        )
        check(
            "[[b|别名]] 只取 b 且 title 来自 doc",
            got[1]["slug"] == "b"
            and got[1]["dst_note_id"] == "n_b"
            and got[1]["title"] == "笔记 B"
            and got[1]["exists"] is True,
            repr(got[1]),
        )
        check(
            "带 # 的 [[c#p1]] 不入链接（即使 c 是笔记）",
            all(x["slug"] != "c" for x in got),
            repr(got),
        )
        check(
            "kind=source 的同名 slug 视为悬挂",
            got[2]["dst_note_id"] is None
            and got[2]["exists"] is False
            and got[2]["title"] == "src",
            repr(got[2]),
        )
        check(
            "悬挂链接保留 slug、exists=False",
            got[3]["dst_note_id"] is None
            and got[3]["exists"] is False
            and got[3]["title"] == "ghost",
            repr(got[3]),
        )
        row_count = conn.execute(
            "SELECT COUNT(*) FROM note_link WHERE src_note_id = 'n_root'"
        ).fetchone()[0]
        check("正文重复 slug 在表中只存一行", row_count == 4, repr(row_count))

        # 反链：n_root / n_d 都链到 a
        add_note(conn, "n_d", "d", "笔记 D")
        note_links.replace_links(conn, "n_d", "[[a]]", t2)
        back = note_links.backlinks(conn, "a")
        check("反链数=2", len(back) == 2, repr(back))
        check(
            "反链按链接时间倒序",
            [x["note_id"] for x in back] == ["n_d", "n_root"],
            repr(back),
        )
        check(
            "反链字段齐全",
            set(back[0]) == {"note_id", "slug", "title", "created_at"},
            repr(back[0]),
        )
        check(
            "反链返回来源笔记的 slug/title",
            back[1]["slug"] == "root"
            and back[1]["title"] == "根笔记"
            and back[1]["created_at"] == t1,
            repr(back[1]),
        )

        # 一跳相关：root -> a,b；a,b -> root；g -> root
        note_links.replace_links(conn, "n_a", "[[root]]", t3)
        note_links.replace_links(conn, "n_b", "[[root]] [[a]]", t4)
        add_note(conn, "n_g", "g", "笔记 G")
        note_links.replace_links(conn, "n_g", "[[root]]", t5)

        rel = note_links.related(conn, "n_root")
        check("related 去重后=3（a/b 出链 + g 反链）", len(rel) == 3, repr(rel))
        check(
            "related 先出链后反链",
            [(x["slug"], x["relation"]) for x in rel]
            == [("a", "outgoing"), ("b", "outgoing"), ("g", "backlink")],
            repr(rel),
        )
        check("related 中 a 只出现一次", [x["slug"] for x in rel].count("a") == 1)
        check("related 跳过悬挂出链", all(x["slug"] != "ghost" for x in rel), repr(rel))
        check("related limit=2", len(note_links.related(conn, "n_root", 2)) == 2)
        check("related limit=0 返回空", note_links.related(conn, "n_root", 0) == [])
        check(
            "related 对不存在笔记返回空（无出链）",
            note_links.related(conn, "n_missing") == [],
        )

        # 悬挂链接后来被补上：读取时按 slug 现解析
        add_note(conn, "n_ghost", "ghost", "后来才有的笔记")
        ghost = [x for x in note_links.outgoing(conn, "n_root") if x["slug"] == "ghost"]
        check(
            "悬挂链接在目标出现后解析为存在",
            len(ghost) == 1
            and ghost[0]["dst_note_id"] == "n_ghost"
            and ghost[0]["title"] == "后来才有的笔记"
            and ghost[0]["exists"] is True,
            repr(ghost),
        )

        # 目标笔记被删：出链回落为悬挂
        conn.execute("DELETE FROM doc WHERE doc_id = 'n_b'")
        b = [x for x in note_links.outgoing(conn, "n_root") if x["slug"] == "b"]
        check(
            "目标删除后出链回落为悬挂",
            len(b) == 1
            and b[0]["dst_note_id"] is None
            and b[0]["exists"] is False
            and b[0]["title"] == "b",
            repr(b),
        )

        # 重建：旧链接先删除，重复去重
        written = note_links.replace_links(conn, "n_root", "[[a]] [[a]]", t6)
        check("重建返回唯一链接数=1", written == 1, repr(written))
        check(
            "重建删除旧出链",
            [x["slug"] for x in note_links.outgoing(conn, "n_root")] == ["a"],
            repr(note_links.outgoing(conn, "n_root")),
        )

        # 自链接：出链保留，一跳相关里跳过
        add_note(conn, "n_self", "self", "自链笔记")
        note_links.replace_links(conn, "n_self", "[[self]]", t6)
        check(
            "自链接在出链中保留",
            [x["slug"] for x in note_links.outgoing(conn, "n_self")] == ["self"],
        )
        check("自链接不进 related", note_links.related(conn, "n_self") == [])

        # FK 级联：删除来源笔记时它的出链一起删除
        before = conn.execute(
            "SELECT COUNT(*) FROM note_link WHERE src_note_id = 'n_d'"
        ).fetchone()[0]
        conn.execute("DELETE FROM doc WHERE doc_id = 'n_d'")
        after = conn.execute(
            "SELECT COUNT(*) FROM note_link WHERE src_note_id = 'n_d'"
        ).fetchone()[0]
        check("删除笔记级联删除其出链", before == 1 and after == 0, "%s->%s" % (before, after))

        conn.close()


def main():
    test_note_links()
    print("\n%d 项检查，%d 项失败" % (CHECKS[0], len(FAILS)))
    if FAILS:
        print("失败：" + ", ".join(FAILS))
        return 1
    print("全部通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
