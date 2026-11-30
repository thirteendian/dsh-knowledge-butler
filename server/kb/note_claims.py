"""全局笔记的 claim 投影：正文里的 ```kb-claim 块 → SQLite 表。

笔记正文是唯一真相；本模块只做投影，`replace_claims` 可随时从正文重建。
一条 claim 一个 fenced block：

    ```kb-claim
    id: c1
    domain: partimento
    subject: cadenza.half
    predicate: resolution
    object: 4-3 延留须在重拍解决
    text: 半终止处的 4-3 延留...
    status: active
    confidence: 0.8
    valid_from: 2026-01-01
    valid_to: 2027-01-01
    evidence: C011#p49
    evidence: C012#p12
    quote: 4-3 延留...
    ```

约定：

- `evidence` 可重复，格式 `slug#p12` / `slug#heading` / `slug`；`quote` 可选、
  可重复（一条 quote 配多条 evidence 时该 quote 应用到全部证据）。
- `slot = domain.norm(subject).norm(predicate)`；`UNIQUE(domain, slot, object)` 让
  同一个命题只落一行，跨域同名的 subject 不会互撞。
- 表 FK 到 `doc(doc_id)`；调用方负责建 doc 表并在连接上
  `PRAGMA foreign_keys=ON`，否则级联删除不生效（本模块不建 doc 表，也不改 PRAGMA）。
- 只使用传入的 conn：不自己开连接、不 commit；事务边界由调用方控制。
"""

import datetime
import json
import re
import sqlite3
import unicodedata

CLAIM_FENCE = "kb-claim"

#: 合法 claim 状态；refuted/superseded/archived 视为不再参与矛盾比较。
STATUSES = ("proposed", "active", "conjecture", "refuted", "superseded", "archived")
TERMINAL_STATUSES = ("refuted", "superseded", "archived")

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS claim (
  claim_id      TEXT PRIMARY KEY,
  note_id       TEXT NOT NULL REFERENCES doc(doc_id) ON DELETE CASCADE,
  local_id      TEXT NOT NULL,
  domain        TEXT NOT NULL,
  subject       TEXT NOT NULL,
  predicate     TEXT NOT NULL,
  slot          TEXT NOT NULL,
  object        TEXT NOT NULL,
  polarity      INTEGER NOT NULL DEFAULT 1,
  text          TEXT,
  status        TEXT NOT NULL DEFAULT 'proposed',
  confidence    REAL,
  valid_from    TEXT,
  valid_to      TEXT,
  recorded_at   TEXT NOT NULL,
  superseded_by TEXT,
  present       INTEGER NOT NULL DEFAULT 1,
  meta_json     TEXT NOT NULL DEFAULT '{}',
  UNIQUE(note_id, local_id),
  UNIQUE(domain, slot, object, polarity)
);

CREATE TABLE IF NOT EXISTS claim_evidence (
  claim_id      TEXT NOT NULL REFERENCES claim(claim_id) ON DELETE CASCADE,
  slug          TEXT NOT NULL,
  page          INTEGER,
  heading       TEXT,
  quote         TEXT,
  relation      TEXT NOT NULL DEFAULT 'supports',
  anchor_status TEXT NOT NULL DEFAULT 'unverified',
  PRIMARY KEY(claim_id, slug, page, quote)
);

CREATE INDEX IF NOT EXISTS claim_domain_slot ON claim(domain, slot);
CREATE INDEX IF NOT EXISTS claim_note ON claim(note_id);
CREATE INDEX IF NOT EXISTS claim_evidence_slug ON claim_evidence(slug);
"""

_EVIDENCE_RELATIONS = {"supports", "refutes", "mentions", "context"}

_FENCE_RE = re.compile(r"^\s{0,3}(?P<fence>`{3,}|~{3,})\s*(?P<info>[^\s`]*)\s*$")
_KEY_RE = re.compile(r"^([A-Za-z0-9_.\-]+)\s*:\s*(.*)$")
_PAGE_RE = re.compile(r"^p(\d+)$")
_DATE_RE = re.compile(
    r"^(\d{4})-(\d{2})-(\d{2})"
    r"(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$"
)
_REQUIRED = ("domain", "subject", "predicate", "object")
_FIELDS = (
    "id",
    "domain",
    "subject",
    "predicate",
    "object",
    "polarity",
    "text",
    "status",
    "confidence",
    "valid_from",
    "valid_to",
)


def ensure_schema(conn):
    """建 claim / claim_evidence 表与索引（幂等）。"""
    conn.executescript(SCHEMA_SQL)
    cols = {row[1] for row in conn.execute("PRAGMA table_info(claim)").fetchall()}
    if "polarity" not in cols:
        # 兼容已有库：旧表先补列，旧 UNIQUE 约束仍在，负极性要等重建库后才能
        # 与同 object 的正极性共存；新库直接使用含 polarity 的唯一键。
        conn.execute(
            "ALTER TABLE claim ADD COLUMN polarity INTEGER NOT NULL DEFAULT 1"
        )


def _norm(value):
    """slot 片段归一：NFKC、小写、空白折成 '-'。"""
    text = unicodedata.normalize("NFKC", str(value or "")).strip().lower()
    return re.sub(r"\s+", "-", text)


def claim_slot(domain, subject, predicate):
    """`domain.subject.predicate` 的规范化槽位。"""
    return "%s.%s.%s" % (_norm(domain), _norm(subject), _norm(predicate))


def _norm_polarity(value):
    """极性：正=1，负=-1；接受 1/-1、true/false、yes/no、pos/neg。"""
    raw = str(value or "").strip().lower()
    if not raw:
        return 1
    if raw in ("1", "true", "yes", "pos", "positive", "+"):
        return 1
    if raw in ("-1", "0", "false", "no", "neg", "negative", "-"):
        return -1
    return None


def _clean(value):
    """去掉值两侧空白与成对引号（支持简单转义）。"""
    text = (value or "").strip()
    if len(text) >= 2 and text[0] == text[-1] == '"':
        try:
            parsed = json.loads(text)
        except ValueError:
            return text[1:-1]
        return parsed if isinstance(parsed, str) else text[1:-1]
    if len(text) >= 2 and text[0] == text[-1] == "'":
        return text[1:-1].replace("''", "'")
    return text


def _split_inline(value):
    """支持 `evidence: [a, b]` 这种内联列表。"""
    text = value.strip()
    if len(text) >= 2 and text[0] == "[" and text[-1] == "]":
        return [item.strip() for item in text[1:-1].split(",") if item.strip()]
    return [text]


def _norm_date(value):
    """ISO 日期 → `YYYY-MM-DD`；非法日期抛 ValueError。"""
    text = str(value or "").strip()
    if not text or text.lower() in ("null", "none", "~"):
        return None
    match = _DATE_RE.match(text)
    if not match:
        raise ValueError("不是 ISO 日期：%r" % text)
    try:
        day = datetime.date(int(match.group(1)), int(match.group(2)), int(match.group(3)))
    except ValueError:
        raise ValueError("日期不存在：%r" % text)
    return day.isoformat()


def _claim_blocks(body):
    """按出现顺序返回 (起始行号, 块内容) 的 ```kb-claim 块。"""
    lines = (body or "").splitlines()
    blocks = []
    index = 0
    while index < len(lines):
        match = _FENCE_RE.match(lines[index])
        if not match:
            index += 1
            continue
        fence = match.group("fence")
        char, width = fence[0], len(fence)
        info = match.group("info").strip()
        start = index + 1
        index += 1
        content = []
        closed = False
        close_re = re.compile(r"^\s{0,3}%s{%d,}\s*$" % (re.escape(char), width))
        while index < len(lines):
            if close_re.match(lines[index]):
                closed = True
                index += 1
                break
            content.append(lines[index])
            index += 1
        if closed and info == CLAIM_FENCE:
            blocks.append((start, "\n".join(content)))
    return blocks


def _parse_block(raw):
    """解析块内容 → (data, errors)。evidence/quote 是列表。"""
    data = {"evidence": [], "quote": [], "extra": {}}
    errors = []
    for offset, line in enumerate(raw.splitlines(), 1):
        text = line.strip()
        if not text or text.startswith("#"):
            continue
        match = _KEY_RE.match(text)
        if not match:
            errors.append("第 %d 行无法解析（应为 key: value）：%s" % (offset, text[:40]))
            continue
        key = match.group(1).strip().lower()
        value = _clean(match.group(2))
        if key == "evidence":
            data["evidence"].extend(item for item in _split_inline(value) if item)
        elif key == "quote":
            if value:
                data["quote"].append(value)
        elif key in _FIELDS:
            data[key] = value
        else:
            data["extra"][key] = value
    return data, errors


def _parse_evidence(raw):
    """`slug#p12:supports` / `slug#heading` / `slug` → 证据 + 关系。"""
    text = _clean(raw)
    if text.startswith("[[") and text.endswith("]]"):
        text = text[2:-2].strip()
    if not text:
        raise ValueError("证据为空")
    relation = "supports"
    if ":" in text:
        head, _sep, tail = text.rpartition(":")
        if tail.strip().lower() in _EVIDENCE_RELATIONS:
            text = head.strip()
            relation = tail.strip().lower()
    slug, sep, anchor = text.partition("#")
    slug = slug.strip()
    if not slug:
        raise ValueError("证据缺少 slug：%r" % raw)
    page = None
    heading = None
    if sep:
        anchor = anchor.strip()
        if anchor:
            match = _PAGE_RE.match(anchor)
            if match:
                page = int(match.group(1))
            else:
                heading = anchor
    return {
        "slug": slug,
        "page": page,
        "heading": heading,
        "relation": relation,
    }


def _rows(conn, sql, params=()):
    """执行查询并按列名返回 dict 列表（不依赖 row_factory）。"""
    cursor = conn.execute(sql, params)
    names = [item[0] for item in (cursor.description or [])]
    return [dict(zip(names, row)) for row in cursor.fetchall()]


def _attach_evidence(conn, rows):
    """给 claim 行补 `evidence` 列表（保持插入顺序）。"""
    if not rows:
        return rows
    ids = [row["claim_id"] for row in rows]
    marks = ",".join("?" for _ in ids)
    items = _rows(
        conn,
        "SELECT claim_id, slug, page, heading, quote, relation, anchor_status"
        " FROM claim_evidence WHERE claim_id IN (%s) ORDER BY rowid" % marks,
        ids,
    )
    grouped = {}
    for item in items:
        grouped.setdefault(item.pop("claim_id"), []).append(item)
    for row in rows:
        row["evidence"] = grouped.get(row["claim_id"], [])
    return rows


def _limit(value, default=50, cap=500):
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return max(1, min(number, cap))


def _like(value):
    escaped = value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return "%" + escaped + "%"


def replace_claims(conn, note_id, body, now):
    """用正文重建一条笔记的 claim 投影（先删后插）。

    坏块只影响自身：字段缺失、id 重复、confidence/日期非法、status 未知、
    无法解析的行都会写进 `errors`，其余块照常写入。
    """
    note_id = str(note_id)
    now = str(now)
    blocks = _claim_blocks(body)
    errors = []
    written = 0
    evidence_written = 0
    used_ids = set()

    # 先删旧投影（claim_evidence 依赖 ON DELETE CASCADE）。
    conn.execute("DELETE FROM claim WHERE note_id=?", (note_id,))

    for position, (lineno, raw) in enumerate(blocks, 1):
        label = "claim 块 %d（第 %d 行）" % (position, lineno)
        data, parse_errors = _parse_block(raw)
        if parse_errors:
            errors.extend("%s: %s" % (label, item) for item in parse_errors)
            continue

        missing = [key for key in _REQUIRED if not data.get(key)]
        if missing:
            errors.append("%s: 缺少 %s" % (label, ", ".join(missing)))
            continue

        status = (data.get("status") or "").strip().lower() or "proposed"
        if status not in STATUSES:
            errors.append(
                "%s: 未知 status %r（允许 %s）"
                % (label, data.get("status"), "/".join(STATUSES))
            )
            continue

        confidence = None
        raw_confidence = (data.get("confidence") or "").strip()
        if raw_confidence:
            try:
                confidence = float(raw_confidence)
            except ValueError:
                confidence = None
            if confidence is None or not 0.0 <= confidence <= 1.0:
                errors.append("%s: confidence 非法 %r（应为 0..1）" % (label, raw_confidence))
                continue

        polarity = _norm_polarity(data.get("polarity"))
        if polarity is None:
            errors.append(
                "%s: polarity 非法 %r（应为 1/-1、true/false、pos/neg）"
                % (label, data.get("polarity"))
            )
            continue

        try:
            valid_from = _norm_date(data.get("valid_from"))
            valid_to = _norm_date(data.get("valid_to"))
        except ValueError as exc:
            errors.append("%s: %s" % (label, exc))
            continue

        evidence = []
        seen_anchor = set()
        broken = False
        for item in data["evidence"]:
            try:
                parsed = _parse_evidence(item)
            except ValueError as exc:
                errors.append("%s: %s" % (label, exc))
                broken = True
                break
            anchor = (parsed["slug"], parsed["page"], parsed["heading"])
            if anchor in seen_anchor:
                continue
            seen_anchor.add(anchor)
            evidence.append(parsed)
        if broken:
            continue

        local_id = (data.get("id") or "").strip()
        if local_id:
            if local_id in used_ids:
                errors.append("%s: local id 重复 %r" % (label, local_id))
                continue
        else:
            candidate = written + 1
            while "c%d" % candidate in used_ids:
                candidate += 1
            local_id = "c%d" % candidate

        domain = data["domain"].strip()
        subject = data["subject"].strip()
        predicate = data["predicate"].strip()
        slot = claim_slot(domain, subject, predicate)
        claim_id = "%s:%s" % (note_id, local_id)
        meta_json = json.dumps(data["extra"], ensure_ascii=False, sort_keys=True)

        try:
            conn.execute(
                "INSERT INTO claim (claim_id, note_id, local_id, domain, subject, predicate,"
                " slot, object, polarity, text, status, confidence, valid_from, valid_to,"
                " recorded_at, superseded_by, present, meta_json)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,1,?)",
                (
                    claim_id,
                    note_id,
                    local_id,
                    domain,
                    subject,
                    predicate,
                    slot,
                    data["object"].strip(),
                    polarity,
                    data.get("text") or None,
                    status,
                    confidence,
                    valid_from,
                    valid_to,
                    now,
                    meta_json,
                ),
            )
        except sqlite3.IntegrityError as exc:
            message = str(exc)
            if "claim.domain" in message or "claim.slot" in message:
                errors.append(
                    "%s: 同 domain+slot+object 的 claim 已存在（%s）" % (label, local_id)
                )
            else:
                errors.append("%s: 写入失败（%s）" % (label, message))
            continue

        written += 1
        used_ids.add(local_id)

        quotes = data["quote"]
        seen_evidence = set()
        for index, item in enumerate(evidence):
            if index < len(quotes):
                quote = quotes[index]
            elif len(quotes) == 1:
                quote = quotes[0]
            else:
                quote = None
            key = (item["slug"], item["page"], quote)
            if key in seen_evidence:
                continue
            seen_evidence.add(key)
            conn.execute(
                "INSERT INTO claim_evidence"
                " (claim_id, slug, page, heading, quote, relation)"
                " VALUES (?,?,?,?,?,?)",
                (
                    claim_id,
                    item["slug"],
                    item["page"],
                    item["heading"],
                    quote,
                    item.get("relation") or "supports",
                ),
            )
            evidence_written += 1

    return {"claims": written, "evidence": evidence_written, "errors": errors}


def list_claims(
    conn, domain=None, slot=None, status=None, q=None, note_id=None, limit=50
):
    """按条件列 claim（含 evidence）；domain/slot 精确匹配，q 模糊匹配文本与证据。"""
    sql = ["SELECT * FROM claim"]
    where = []
    params = []
    if domain:
        where.append("domain = ?")
        params.append(str(domain))
    if slot:
        where.append("slot = ?")
        params.append(str(slot))
    if status:
        values = [status] if isinstance(status, str) else [str(item) for item in status if item]
        if values:
            where.append("status IN (%s)" % ",".join("?" for _ in values))
            params.extend(values)
    if note_id:
        where.append("note_id = ?")
        params.append(str(note_id))
    if q:
        pattern = _like(str(q))
        where.append(
            "(text LIKE ? ESCAPE '\\' OR object LIKE ? ESCAPE '\\'"
            " OR subject LIKE ? ESCAPE '\\' OR predicate LIKE ? ESCAPE '\\'"
            " OR EXISTS (SELECT 1 FROM claim_evidence e WHERE e.claim_id = claim.claim_id"
            " AND (e.quote LIKE ? ESCAPE '\\' OR e.slug LIKE ? ESCAPE '\\'"
            " OR e.heading LIKE ? ESCAPE '\\')))"
        )
        params.extend([pattern] * 7)
    if where:
        sql.append("WHERE " + " AND ".join(where))
    sql.append("ORDER BY domain, slot, claim_id LIMIT ?")
    params.append(_limit(limit))
    return _attach_evidence(conn, _rows(conn, " ".join(sql), params))


def get_claim(conn, claim_id):
    """按 claim_id 取一条（含 evidence），不存在返回 None。"""
    rows = _rows(conn, "SELECT * FROM claim WHERE claim_id = ?", (str(claim_id),))
    if not rows:
        return None
    return _attach_evidence(conn, rows)[0]


def contradictions(conn, domain=None, limit=50):
    """同 domain+slot、有效期重叠、object 或极性不同的 live claim 对。

    `present=1` 且 status 不属于 refuted/superseded/archived 才算 live；
    valid_from/valid_to 为 NULL 视为无界，日期按 `YYYY-MM-DD` 字符串比较。
    """
    sql = [
        "SELECT a.claim_id AS left_id, b.claim_id AS right_id, a.slot AS slot",
        "FROM claim a JOIN claim b",
        "  ON a.domain = b.domain AND a.slot = b.slot",
        " AND a.claim_id < b.claim_id"
        " AND (a.object <> b.object OR a.polarity <> b.polarity)",
        "WHERE a.present = 1 AND b.present = 1",
        " AND a.status NOT IN (%s) AND b.status NOT IN (%s)"
        % (",".join("?" for _ in TERMINAL_STATUSES), ",".join("?" for _ in TERMINAL_STATUSES)),
        " AND (a.valid_from IS NULL OR b.valid_to IS NULL"
        " OR substr(a.valid_from,1,10) <= substr(b.valid_to,1,10))",
        " AND (b.valid_from IS NULL OR a.valid_to IS NULL"
        " OR substr(b.valid_from,1,10) <= substr(a.valid_to,1,10))",
    ]
    params = list(TERMINAL_STATUSES) + list(TERMINAL_STATUSES)
    if domain:
        sql.append(" AND a.domain = ?")
        params.append(str(domain))
    sql.append("ORDER BY a.slot, a.claim_id, b.claim_id LIMIT ?")
    params.append(_limit(limit))

    pairs = _rows(conn, " ".join(sql), params)
    if not pairs:
        return []
    ids = sorted({pair["left_id"] for pair in pairs} | {pair["right_id"] for pair in pairs})
    rows = _attach_evidence(
        conn,
        _rows(
            conn,
            "SELECT * FROM claim WHERE claim_id IN (%s)" % ",".join("?" for _ in ids),
            ids,
        ),
    )
    by_id = {row["claim_id"]: row for row in rows}
    result = []
    for pair in pairs:
        left = by_id.get(pair["left_id"])
        right = by_id.get(pair["right_id"])
        if left is None or right is None:
            continue
        result.append({"slot": pair["slot"], "left": left, "right": right})
    return result


def coverage(conn, domain=None):
    """槽位覆盖：`{slots, claims, notes_without_claims}`。

    传 domain 时统计/缺笔记都只看该域；notes_without_claims 只算 `doc.kind='note'`，
    按 doc_id 排序。
    """
    where = "present = 1"
    params = []
    if domain:
        where += " AND domain = ?"
        params.append(str(domain))
    slots = conn.execute(
        "SELECT COUNT(DISTINCT slot) FROM claim WHERE " + where, params
    ).fetchone()[0]
    claims = conn.execute("SELECT COUNT(*) FROM claim WHERE " + where, params).fetchone()[0]
    if domain:
        notes = _rows(
            conn,
            "SELECT d.doc_id AS doc_id FROM doc d"
            " LEFT JOIN claim c ON c.note_id = d.doc_id AND c.domain = ?"
            " WHERE d.kind = 'note' AND c.claim_id IS NULL ORDER BY d.doc_id",
            (str(domain),),
        )
    else:
        notes = _rows(
            conn,
            "SELECT d.doc_id AS doc_id FROM doc d"
            " LEFT JOIN claim c ON c.note_id = d.doc_id"
            " WHERE d.kind = 'note' AND c.claim_id IS NULL ORDER BY d.doc_id",
        )
    return {
        "slots": int(slots or 0),
        "claims": int(claims or 0),
        "notes_without_claims": [row["doc_id"] for row in notes],
    }
