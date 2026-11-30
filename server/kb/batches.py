"""OCR 两阶段批次管理器。

批次是 OCR 的「任务真源」：
  阶段 1（stage1）  —— 一个会话，可以改 server/ocr/** 与 tests/ocr_core.py；
                       用户点「阶段 1 完成」后，daemon 跑验收门（git 白名单 +
                       tests/ocr_core.py + compileall），通过才放行批量。
  运行中（running）  —— 逐本调 server/ocr/worker.py 子进程跑 OCR（顺序、可取消、
                       单本失败不拖垮整批）。
  阶段 2（stage2）   —— 一个会话，逐本 review / fix / reassemble / archive；
                       失败的书标 needs_human，其余继续。
  完成（done）       —— 每本书 archived 或 parked。

所有状态落在 <runtime>/ocr/batches/<id>/batch.json，daemon 重启不丢；重启时把
running 标成 interrupted，用户可 retry（页缓存在 run_dir 里，重跑只补缺页）。
"""

import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid
from collections import Counter

from . import util
from .errors import KBError, bad_request, conflict, not_found
from . import service as service_mod

PAGE_MARK_RE = re.compile(r"〔p\.(\d+)〕")
PAGE_UNKNOWN_RE = re.compile(r"〔p\.\?\?/pdf\.(\d+)〕")
# 页标和「跨页扫描的右页」都算一页正文：切页取文本时两种记号都要认。
PAGE_ANY_RE = re.compile(r"〔p\.(\d+)〕|〔p\.\?\?/pdf\.(\d+)〕")
ALLOWED_PREFIXES = ("server/ocr/",)
ALLOWED_FILES = ("tests/ocr_core.py",)
# 插件自身的维护性改动（文档、忽略清单）不算阶段 1 越界；真正危险的是
# 改服务端/客户端逻辑，那些仍会被 allowlist 拦住。批次创建后 daemon 自己
# 也会改这些文件，不能因为维护动作把用户批次卡死。
IGNORED_DRIFT = (".gitignore", "BUILDLOG.md", "README.md", "docs/")
# 重复扫描的页对：assemble 没去重、正文词袋又高度重合，才算「确认重复」
# （硬项，不能靠 release 放行）；只是长得像（同版式、同章节标题）一律按
# suspected 处理，人可以逐条豁免。
DUPLICATE_CONFIRM_OVERLAP = 0.6
DUPLICATE_MIN_TOKENS = 20
TERMINAL = ("done", "cancelled", "needs_human")


def _now():
    return util.now_iso()


def _read_json(path, default=None):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
        return data
    except (OSError, ValueError):
        return default


def _write_json(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(data, handle, ensure_ascii=False, indent=1, default=str)
        handle.write("\n")
    os.replace(tmp, path)


def _sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while True:
            chunk = handle.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _tail(text, limit=4000):
    text = str(text or "")
    return text[-limit:]


def _git_status(repo):
    proc = subprocess.run(
        ["git", "status", "--porcelain"], cwd=repo,
        capture_output=True, text=True, timeout=30,
    )
    if proc.returncode != 0:
        raise KBError("internal", "git status 失败", {"stderr": _tail(proc.stderr)})
    entries = []
    for line in proc.stdout.splitlines():
        if not line.strip():
            continue
        raw = line[3:] if len(line) > 3 else line.strip()
        paths = [raw]
        if " -> " in raw:
            paths = [p.strip() for p in raw.split(" -> ", 1)]
        for path in paths:
            path = path.strip().strip('"')
            if path:
                entries.append({"code": line[:2], "path": path})
    return entries


def _allowed(path):
    if path in ALLOWED_FILES:
        return True
    if path == ".gitignore" or path in IGNORED_DRIFT:
        return True
    if any(path.startswith(prefix) for prefix in IGNORED_DRIFT if prefix.endswith("/")):
        return True
    return any(path.startswith(prefix) for prefix in ALLOWED_PREFIXES)


def _repo_hashes(repo):
    """阶段 1 允许改动的文件的当前 sha256（server/ocr/*.py + tests/ocr_core.py）。

    门禁不能只看 git 路径差集：批次创建前就已经 dirty 的文件在 `git status`
    里一直挂着同一个路径，改了也不会「新出现」，差集完全失明。所以创建时
    记一份 sha256，验收时逐文件比内容。
    """
    names = []
    try:
        names = sorted(os.listdir(os.path.join(repo, "server", "ocr")))
    except OSError:
        names = []
    rels = [os.path.join("server", "ocr", name) for name in names
            if name.endswith(".py")]
    rels.append("tests/ocr_core.py")
    out = {}
    for rel in rels:
        try:
            out[rel] = _sha256(os.path.join(repo, rel))
        except OSError:
            continue
    return out


def _snapshot_dir_hashes(batch_dir):
    """老批次没有 snapshot_sha256 时，用创建时复制的那份源码快照反推基线。"""
    base = os.path.join(batch_dir, "snapshot")
    names = []
    try:
        names = sorted(os.listdir(os.path.join(base, "server", "ocr")))
    except OSError:
        names = []
    rels = [os.path.join("server", "ocr", name) for name in names
            if name.endswith(".py")]
    rels.append("tests/ocr_core.py")
    out = {}
    for rel in rels:
        path = os.path.join(base, rel)
        if not os.path.isfile(path):
            continue
        try:
            out[rel] = _sha256(path)
        except OSError:
            continue
    return out


def _changed_paths(before, after):
    """两份 rel_path -> sha256 映射里内容不同的路径（新增/删除也算）。"""
    before = before if isinstance(before, dict) else {}
    after = after if isinstance(after, dict) else {}
    return sorted(rel for rel in set(before) | set(after)
                  if before.get(rel) != after.get(rel))


def _page_list(pages, limit=8):
    """把页码列表压成一行短的（错误信息里用）。"""
    items = [str(page) for page in pages or []]
    if len(items) > limit:
        return "、".join(items[:limit]) + "…（共 %d 页）" % len(items)
    return "、".join(items) or "-"


def _page_body(md, page):
    """从 book.md 里切出某一页（含页标）。"""
    matches = list(PAGE_MARK_RE.finditer(md or ""))
    for idx, match in enumerate(matches):
        if int(match.group(1)) != int(page):
            continue
        # 返回页标本身的位置：_apply_fixes 的替换段已经含页标，
        # 若这里返回 match.end()，md[:start] 会再带一次页标，
        # 每应用一条 fix 就复制一个 〔p.N〕。
        start = match.start()
        body_start = match.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(md)
        return match.group(0) + md[body_start:end], start, end
    return None, None, None


def _apply_fixes(md, fixes):
    """把 review 的修补应用到 markdown。返回 (新 md, 应用条数, 未命中页码)。"""
    applied = 0
    missed = []
    for fix in fixes or []:
        if not isinstance(fix, dict):
            continue
        try:
            page = int(fix.get("page") or 0)
        except (TypeError, ValueError):
            continue
        segment, start, end = _page_body(md, page)
        if segment is None:
            missed.append(page)
            continue
        if fix.get("text") is not None:
            new_segment = PAGE_MARK_RE.search(segment).group(0) + "\n" + str(fix["text"]).strip() + "\n"
        else:
            find = str(fix.get("find") or "")
            replace = str(fix.get("replace") or "")
            if not find or find not in segment:
                missed.append(page)
                continue
            new_segment = segment.replace(find, replace, 1)
        md = md[:start] + new_segment + md[end:]
        applied += 1
    return md, applied, missed


def _pdf_book_pages(page_map):
    """page_map 的 pdf_page -> 该书页（同一 pdf 页不会被两页共用）。"""
    out = {}
    for row in page_map or []:
        if not isinstance(row, dict):
            continue
        try:
            pdf_page = int(row.get("pdf_page") or 0)
            book_page = int(row.get("book_page") or 0)
        except (TypeError, ValueError):
            continue
        if pdf_page > 0 and book_page > 0:
            out.setdefault(pdf_page, book_page)
    return out


def _md_page_texts(md):
    """按页标把 book.md 切成 {书页: 正文} 与 {pdf 页: 正文}（跨页右页）。"""
    md = md or ""
    matches = list(PAGE_ANY_RE.finditer(md))
    by_book = {}
    by_pdf = {}
    for idx, match in enumerate(matches):
        body_end = matches[idx + 1].start() if idx + 1 < len(matches) else len(md)
        body = md[match.end():body_end]
        if match.group(1) is not None:
            by_book.setdefault(int(match.group(1)), body)
        else:
            by_pdf.setdefault(int(match.group(2)), body)
    return by_book, by_pdf


def _token_bag(text):
    """正文的词袋：拉丁词按词，CJK 按单字。"""
    text = (text or "").lower()
    bag = Counter(re.findall(r"[0-9a-z\u00c0-\u024f]+", text))
    cjk = [ch for ch in text if "\u4e00" <= ch <= "\u9fff"]
    if cjk:
        bag.update(cjk)
    return bag


def _text_overlap(left, right):
    """两页正文的词袋重叠；正文太短不可靠时返回 None（只能 suspected）。"""
    a = _token_bag(left)
    b = _token_bag(right)
    total_a = sum(a.values())
    total_b = sum(b.values())
    if total_a < DUPLICATE_MIN_TOKENS or total_b < DUPLICATE_MIN_TOKENS:
        return None
    shared = sum(min(count, b.get(token, 0)) for token, count in a.items())
    return shared / float(max(total_a, total_b))


def _duplicate_states(md, page_map, meta, duplicates, decisions=None):
    """把 duplicates.json 报的页对分成 resolved / suspected / confirmed 三态。

    resolved：assemble 已经按「同一 pdf 页跨页扫描」去重（meta.duplicates）；
    其余页对再看正文：词袋重合就先当 suspected（可豁免），重合很高才是
    confirmed（硬项）。取不到正文时也按 suspected，宁可让人看一眼也不误杀。
    """
    handled = set()
    for row in (meta or {}).get("duplicates") or []:
        if not isinstance(row, dict):
            continue
        try:
            handled.add((int(row.get("pdf") or 0), int(row.get("of") or 0)))
            handled.add((int(row.get("of") or 0), int(row.get("pdf") or 0)))
        except (TypeError, ValueError):
            continue
    pdf_book = _pdf_book_pages(page_map)
    by_book, by_pdf = _md_page_texts(md)
    decided = {}
    for row in decisions or []:
        if not isinstance(row, dict):
            continue
        try:
            a = int(row.get("a") or 0)
            b = int(row.get("b") or 0)
        except (TypeError, ValueError):
            continue
        if a > 0 and b > 0 and a != b:
            decided[(min(a, b), max(a, b))] = row

    def text_of(pdf_page):
        book_page = pdf_book.get(pdf_page)
        if book_page is not None and book_page in by_book:
            return by_book.get(book_page)
        return by_pdf.get(pdf_page)

    states = []
    for pair in (duplicates or {}).get("pairs") or []:
        if not isinstance(pair, dict):
            continue
        try:
            a = int(pair.get("a") or 0)
            b = int(pair.get("b") or 0)
        except (TypeError, ValueError):
            continue
        if a <= 0 or b <= 0 or a == b:
            continue
        row = {
            "a": a,
            "b": b,
            "pdf_a": pdf_book.get(a),
            "pdf_b": pdf_book.get(b),
            "distance": pair.get("distance"),
            "state": "suspected",
            "reason": "",
            "overlap": None,
        }
        if (a, b) in handled or (b, a) in handled:
            row["state"] = "resolved"
            row["reason"] = "assemble 已按跨页扫描去重"
        else:
            overlap = _text_overlap(text_of(a), text_of(b))
            if overlap is None:
                row["reason"] = "正文太短，无法判断是否真的重复"
            else:
                row["overlap"] = round(overlap, 3)
                if overlap >= DUPLICATE_CONFIRM_OVERLAP:
                    row["state"] = "confirmed"
                    row["reason"] = "正文重合 %.0f%% 且 assemble 没有去重" % (overlap * 100)
                else:
                    row["reason"] = "正文重合只有 %.0f%%，可能只是同版式" % (overlap * 100)
        dec = decided.get((min(a, b), max(a, b)))
        if dec:
            action = str(dec.get("decision") or "")
            if action in ("not_duplicate", "keep_both"):
                row["state"] = "resolved"
                row["reason"] = str(dec.get("reason") or
                                     "人工判定同版式/非重复，保留两页")
                row["decided_by"] = dec.get("by")
                row["decided_at"] = dec.get("at")
        states.append(row)
    return states


def _book_percent(book):
    """一本书的完成度：识别/归档/失败都算跑完，其余用 worker 上报的百分比。"""
    status = book.get("status")
    if status in ("archived", "parked", "ocr_done", "failed"):
        return 100.0
    try:
        pct = float(book.get("progress") or 0)
    except (TypeError, ValueError):
        pct = 0.0
    return max(0.0, min(100.0, pct))


def _batch_progress(books):
    """整体进度（0..100）与已完成本数。

    按页数加权：OCR 的耗时跟页数几乎成正比，不按页数算的话，
    一本 500 页的书写完前进度条会一直停在 0，看起来像卡住了。
    没页数的（还在解析、或 md 转来）按 1 处理。
    """
    if not books:
        return 0, 0
    weight_total = 0.0
    weight_done = 0.0
    finished = 0
    for book in books:
        try:
            weight = float(max(1, int(book.get("pages") or 0)))
        except (TypeError, ValueError):
            weight = 1.0
        weight_total += weight
        weight_done += weight * _book_percent(book) / 100.0
        # 失败的书也算「跑过」（不然进度条永远差一截），但不算「已完成」。
        if book.get("status") in ("archived", "parked", "ocr_done"):
            finished += 1
    if weight_total <= 0:
        return 0, finished
    return int(round(weight_done / weight_total * 100)), finished


def _current_book(books, current):
    """正在跑的那本（给进度条下面那行「p.78/164」用）。"""
    doc_id = str(current or "")
    if not doc_id:
        return None
    for book in books:
        if str(book.get("doc_id") or "") != doc_id:
            continue
        try:
            page = int(book.get("page") or 0)
        except (TypeError, ValueError):
            page = 0
        try:
            total = int(book.get("total") or 0)
        except (TypeError, ValueError):
            total = 0
        return {
            "doc_id": doc_id,
            "slug": book.get("slug"),
            "title": book.get("title"),
            "status": book.get("status"),
            "progress": int(round(_book_percent(book))),
            "page": page,
            "total": total,
        }
    return None


class BatchManager:
    def __init__(self, service):
        self.service = service
        self.root = os.path.join(service.runtime_dir, "ocr", "batches")
        util.ensure_dir(self.root, 0o700)
        self._lock = threading.RLock()
        self._batches = {}
        self._threads = {}
        self._cancel = {}
        self._procs = {}
        self._load()

    # ---- 持久化 ------------------------------------------------------

    def _dir(self, batch_id):
        return os.path.join(self.root, batch_id)

    def _path(self, batch_id):
        return os.path.join(self._dir(batch_id), "batch.json")

    def _load(self):
        for name in sorted(os.listdir(self.root)):
            data = _read_json(os.path.join(self.root, name, "batch.json"))
            if not isinstance(data, dict) or not data.get("id"):
                continue
            if data.get("state") in ("running", "validating"):
                data["state"] = "interrupted"
                data["updated_at"] = _now()
                data["resumed"] = True
                _write_json(self._path(data["id"]), data)
            self._batches[data["id"]] = data

    def _save(self, batch):
        batch["updated_at"] = _now()
        _write_json(self._path(batch["id"]), batch)
        self._batches[batch["id"]] = batch

    def _book(self, batch, doc_id):
        for book in batch.get("books") or []:
            if str(book.get("doc_id")) == str(doc_id):
                return book
        raise not_found("这批里没有这份资料", {"doc_id": doc_id})

    # ---- 创建 / 查询 --------------------------------------------------

    def create(self, doc_ids, store_selector=None, collection_selector=None,
               force=False):
        if not isinstance(doc_ids, list) or not doc_ids:
            raise bad_request("doc_ids 不能为空")
        if len(doc_ids) > 50:
            raise bad_request("一次最多 50 本", {"count": len(doc_ids)})
        store = self.service.resolve_store(store_selector)
        books = []
        seen = set()
        for doc_id in doc_ids:
            doc_id = str(doc_id or "").strip()
            if not doc_id or doc_id in seen:
                continue
            seen.add(doc_id)
            col, doc = self.service._find_doc(store, doc_id, collection_selector)
            _pdflink, info, path = self.service._doc_pdf_path(store, col, doc)
            books.append({
                "doc_id": doc_id,
                "slug": doc.get("slug"),
                "title": doc.get("title"),
                "pdf": path,
                "pdf_rel": info.get("rel_path"),
                "collection": col.collection_id,
                "pages": int(doc.get("pages") or 0),
                "status": "pending",
                "progress": 0,
                "total": 0,
                "qa": None,
                "error": None,
                "run_dir": None,
                "fixes": [],
            })
        if not books:
            raise bad_request("没有有效的 doc_id")
        batch_id = "b-%s-%s" % (time.strftime("%Y%m%d%H%M%S"), uuid.uuid4().hex[:6])
        batch = {
            "id": batch_id,
            "created_at": _now(),
            "updated_at": _now(),
            "state": "stage1",
            "store": store.store_id,
            "collection": books[0]["collection"] if len({b["collection"] for b in books}) == 1 else None,
            "repo": self.service.plugin_root,
            "force": bool(force),
            "books": books,
            "stage1_session_id": None,
            "stage2_session_id": None,
            "stage2_round": 1,
            "gate": None,
            "current": None,
            "error": None,
            "events": [{"at": _now(), "event": "created", "books": len(books)}],
        }
        util.ensure_dir(self._dir(batch_id), 0o700)
        self._snapshot(batch)
        with self._lock:
            self._save(batch)
        return self.get(batch_id)

    def _snapshot(self, batch):
        """阶段 1 开始前把允许改的文件留一份，失败时能 restore-src。"""
        base = os.path.join(self._dir(batch["id"]), "snapshot")
        util.ensure_dir(base, 0o700)
        files = []
        repo = self.service.plugin_root
        for rel in ("tests/ocr_core.py",):
            src = os.path.join(repo, rel)
            if os.path.isfile(src):
                dst = os.path.join(base, rel)
                util.ensure_dir(os.path.dirname(dst), 0o700)
                shutil.copy2(src, dst)
                files.append(rel)
        ocr_dir = os.path.join(repo, "server", "ocr")
        for name in sorted(os.listdir(ocr_dir)):
            if not name.endswith(".py"):
                continue
            rel = os.path.join("server", "ocr", name)
            dst = os.path.join(base, rel)
            util.ensure_dir(os.path.dirname(dst), 0o700)
            shutil.copy2(os.path.join(repo, rel), dst)
            files.append(rel)
        batch["snapshot_files"] = files
        batch["snapshot_at"] = _now()
        # 创建时的 sha256 快照：git 路径差集对「创建前就已经 dirty」的文件
        # 是瞎的（路径一直挂着，改了也不算新增），只能靠内容哈希兜底。
        hashes = {}
        for rel in files:
            try:
                hashes[rel] = _sha256(os.path.join(repo, rel))
            except OSError:
                continue
        batch["snapshot_sha256"] = hashes
        try:
            batch["baseline_paths"] = sorted({e["path"] for e in _git_status(repo)})
        except Exception:
            batch["baseline_paths"] = []

    def list(self, active=False):
        with self._lock:
            rows = [self._summary(b) for b in self._batches.values()]
        if active:
            rows = [r for r in rows if r["state"] not in ("done", "cancelled")]
        rows.sort(key=lambda r: r.get("created_at") or "", reverse=True)
        return {"batches": rows}

    @staticmethod
    def _summary(batch):
        books = batch.get("books") or []
        counts = {}
        for book in books:
            counts[book.get("status")] = counts.get(book.get("status"), 0) + 1
        progress, finished = _batch_progress(books)
        current = _current_book(books, batch.get("current"))
        return {
            "id": batch["id"],
            "state": batch.get("state"),
            "created_at": batch.get("created_at"),
            "updated_at": batch.get("updated_at"),
            "store": batch.get("store"),
            "collection": batch.get("collection"),
            "count": len(books),
            "counts": counts,
            # 「待处理」徽标用的聚合：还没归档、也不是取消/纯跑失败的书。
            "pending_count": sum(
                1 for b in books
                if b.get("status") in ("parked", "ocr_done")
            ),
            # 进度条要的两样：整体百分比（按页数加权）与「跑到第几本」。
            "progress": progress,
            "finished": finished,
            "current_book": current,
            "stage1_session_id": batch.get("stage1_session_id"),
            "stage2_session_id": batch.get("stage2_session_id"),
            "stage2_round": batch.get("stage2_round") or 1,
            "gate_ok": bool((batch.get("gate") or {}).get("ok")),
            "current": batch.get("current"),
            "error": batch.get("error"),
        }

    def get(self, batch_id):
        batch = self._batches.get(batch_id)
        if not batch:
            raise not_found("批次不存在", {"batch_id": batch_id})
        out = dict(batch)
        out.pop("_proc", None)
        return out

    # ---- 阶段 1 验收门 ------------------------------------------------

    def stage1_done(self, batch_id, body=None):
        body = body or {}
        batch = self.get(batch_id)
        if batch.get("state") not in ("stage1", "needs_human", "interrupted"):
            raise conflict("当前批次状态不能执行阶段 1 验收", {"state": batch.get("state")})
        repo = self.service.plugin_root
        gate = {"checked_at": _now(), "ok": False, "steps": [], "changed": []}
        try:
            # 先算内容哈希的变化：这些文件可能在批次创建前就已经 dirty，
            # git 路径差集看不出它们又被改过，只能靠 sha256 快照比对。
            try:
                before = batch.get("snapshot_sha256")
                if not isinstance(before, dict) or not before:
                    before = _snapshot_dir_hashes(self._dir(batch_id))
                after = _repo_hashes(repo)
                gate["changed"] = _changed_paths(before, after)
                gate["snapshot_files"] = len(after)
                gate["steps"].append({
                    "name": "snapshot",
                    "ok": True,
                    "files": len(after),
                    "changed": gate["changed"],
                })
            except Exception as exc:  # noqa: BLE001 - 只记录，不阻断验收
                gate["changed"] = []
                gate["steps"].append({
                    "name": "snapshot", "ok": True,
                    "detail": "快照比对失败：%s" % str(exc)[:300],
                })
            entries = _git_status(repo)
            baseline = set(batch.get("baseline_paths") or [])
            entries = [e for e in entries if e["path"] not in baseline]
            outside = [e for e in entries if not _allowed(e["path"])]
            gate["status"] = entries
            gate["outside"] = outside
            if outside:
                gate["reason"] = "改了允许范围之外的文件"
                gate["steps"].append({"name": "allowlist", "ok": False,
                                      "detail": outside[:20]})
                raise KBError("conflict", "阶段 1 改了不允许的文件",
                              {"paths": [e["path"] for e in outside][:20]})
            gate["steps"].append({"name": "allowlist", "ok": True,
                                  "files": [e["path"] for e in entries]})

            compile_proc = subprocess.run(
                [sys.executable, "-m", "compileall", "-q", "server/ocr"],
                cwd=repo, capture_output=True, text=True, timeout=120,
            )
            gate["steps"].append({
                "name": "compileall", "ok": compile_proc.returncode == 0,
                "code": compile_proc.returncode,
                "tail": _tail(compile_proc.stderr or compile_proc.stdout, 1200),
            })
            if compile_proc.returncode != 0:
                gate["reason"] = "compileall 失败"
                raise KBError("conflict", "server/ocr 编译失败", {})

            timeout_s = body.get("test_timeout_s") or 1800
            try:
                timeout_s = max(60, min(3600, int(timeout_s)))
            except (TypeError, ValueError):
                timeout_s = 1800
            started = time.time()
            test_proc = subprocess.run(
                [sys.executable, "tests/ocr_core.py"],
                cwd=repo, capture_output=True, text=True, timeout=timeout_s,
            )
            gate["steps"].append({
                "name": "tests/ocr_core.py",
                "ok": test_proc.returncode == 0,
                "code": test_proc.returncode,
                "duration_s": round(time.time() - started, 1),
                "tail": _tail(test_proc.stdout or test_proc.stderr, 3000),
            })
            if test_proc.returncode != 0:
                gate["reason"] = "tests/ocr_core.py 未通过"
                raise KBError("conflict", "OCR 契约测试未通过", {})
            gate["ok"] = True
        except subprocess.TimeoutExpired:
            gate["reason"] = "验收超时"
            gate["steps"].append({"name": "timeout", "ok": False})
        except KBError as exc:
            gate.setdefault("reason", exc.message)
            gate["error"] = exc.to_payload()["error"]
        except Exception as exc:  # noqa: BLE001
            gate["reason"] = "验收异常：%s" % str(exc)[:200]
            gate["steps"].append({"name": "exception", "ok": False,
                                  "detail": str(exc)[:500]})
        batch["gate"] = gate
        if not gate.get("ok"):
            batch["state"] = "needs_human"
            batch["error"] = gate.get("reason")
            self._save(batch)
            raise KBError("conflict", "阶段 1 验收未通过：%s" % gate.get("reason"),
                          {"gate": gate})
        batch["state"] = "running"
        batch["error"] = None
        self._save(batch)
        self._start(batch["id"])
        return self.get(batch_id)

    def restore_src(self, batch_id):
        batch = self.get(batch_id)
        base = os.path.join(self._dir(batch_id), "snapshot")
        repo = self.service.plugin_root
        restored = []
        for rel in batch.get("snapshot_files") or []:
            src = os.path.join(base, rel)
            if not os.path.isfile(src):
                continue
            dst = os.path.join(repo, rel)
            util.ensure_dir(os.path.dirname(dst), 0o700)
            shutil.copy2(src, dst)
            restored.append(rel)
        # 删掉阶段 1 新建、但快照里没有的允许文件
        snapshot = set(batch.get("snapshot_files") or [])
        try:
            entries = _git_status(repo)
        except Exception:
            entries = []
        removed = []
        for entry in entries:
            path = entry["path"]
            if entry["code"] == "??" and _allowed(path) and path not in snapshot:
                try:
                    os.remove(os.path.join(repo, path))
                    removed.append(path)
                except OSError:
                    pass
        batch["gate"] = None
        batch["state"] = "stage1"
        batch["error"] = None
        batch["restored_at"] = _now()
        batch["events"].append({"at": _now(), "event": "restore-src",
                                "restored": restored, "removed": removed})
        self._save(batch)
        return {"restored": restored, "removed": removed}

    # ---- 批量执行 ------------------------------------------------------

    def _start(self, batch_id):
        if batch_id in self._threads and self._threads[batch_id].is_alive():
            return
        self._cancel[batch_id] = threading.Event()
        thread = threading.Thread(target=self._run_batch, args=(batch_id,),
                                  name="kb-ocr-%s" % batch_id, daemon=True)
        self._threads[batch_id] = thread
        thread.start()

    def _resolve(self, batch, book):
        store = self.service.resolve_store(batch.get("store"))
        col, doc = self.service._find_doc(store, book["doc_id"],
                                          book.get("collection"))
        return store, col, doc

    def _prepare_run_dir(self, batch, book, col):
        if book.get("run_dir"):
            return book["run_dir"]
        sha = None
        try:
            sha = _sha256(book["pdf"])
        except OSError:
            sha = None
        book["run_dir"] = service_mod._ocr_run_dir(col, book["doc_id"], sha)
        util.ensure_dir(os.path.join(book["run_dir"], "pages"), 0o700)
        return book["run_dir"]

    def _worker(self, batch, book, action, extra=None, timeout=7200,
                on_progress=None):
        cmd = [
            sys.executable, "-m", "server.ocr.worker", action,
            "--pdf", book["pdf"],
            "--run-dir", book["run_dir"],
            "--collection", book.get("collection") or batch.get("collection") or "",
        ]
        cmd.extend(extra or [])
        proc = subprocess.Popen(
            cmd, cwd=self.service.plugin_root,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, bufsize=1, start_new_session=True,
        )
        self._procs[batch["id"]] = proc
        result = None
        timed_out = {"value": False}

        def _on_timeout():
            timed_out["value"] = True
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except OSError:
                pass

        timer = threading.Timer(timeout, _on_timeout)
        timer.daemon = True
        timer.start()
        try:
            for line in proc.stdout:
                if self._cancel.get(batch["id"], threading.Event()).is_set():
                    try:
                        os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
                    except OSError:
                        pass
                line = line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                if msg.get("type") == "progress" and on_progress:
                    on_progress(msg)
                elif msg.get("type") == "result":
                    result = msg
            code = proc.wait()
        except Exception:  # noqa: BLE001 - 读管道出错也要杀掉子进程
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except OSError:
                pass
            proc.wait()
            raise
        finally:
            timer.cancel()
            self._procs.pop(batch["id"], None)
        if timed_out["value"]:
            return {
                "ok": False,
                "error": {"code": "timeout", "message": "单本 OCR 超时"},
            }, 124
        if result is None:
            stderr = proc.stderr.read() if proc.stderr else ""
            return {
                "ok": False,
                "error": {"code": "worker_no_result",
                          "message": "worker 没有返回 result",
                          "detail": _tail(stderr)},
            }, code or 1
        return result, code

    def _run_batch(self, batch_id):
        batch = self._batches.get(batch_id)
        if not batch:
            return
        try:
            for book in batch.get("books") or []:
                if self._cancel.get(batch_id, threading.Event()).is_set():
                    break
                if book.get("status") in ("archived", "parked", "ocr_done"):
                    continue
                batch["current"] = book["doc_id"]
                book["status"] = "running"
                book["error"] = None
                book["progress"] = 0
                self._save(batch)
                try:
                    _store, col, _doc = self._resolve(batch, book)
                    self._prepare_run_dir(batch, book, col)
                except Exception as exc:  # noqa: BLE001
                    book["status"] = "failed"
                    book["error"] = {"code": "resolve", "message": str(exc)[:300]}
                    self._save(batch)
                    continue

                def on_progress(msg, book=book):
                    book["progress"] = msg.get("percent") or book.get("progress")
                    book["page"] = msg.get("page")
                    book["total"] = msg.get("total") or book.get("total")
                    self._save(batch)

                result, code = self._worker(
                    batch, book, "run",
                    timeout=int(batch.get("book_timeout_s") or 7200),
                    on_progress=on_progress,
                )
                if code == 0 and result.get("ok"):
                    data = result.get("data") or {}
                    qa = data.get("qa") or {}
                    book["status"] = "ocr_done"
                    book["qa"] = qa
                    book["pages"] = (qa or {}).get("pages") or book.get("pages")
                    book["summary"] = result.get("summary")
                    book["progress"] = 100
                else:
                    book["status"] = "failed"
                    book["error"] = result.get("error") or {"code": "worker_failed",
                                                            "message": "worker 退出 %s" % code}
                self._save(batch)
        finally:
            cancelled = self._cancel.get(batch_id, threading.Event()).is_set()
            books = batch.get("books") or []
            if cancelled:
                batch["state"] = "cancelled"
            elif any(b.get("status") == "ocr_done" for b in books):
                batch["state"] = "stage2"
                failed = [b for b in books if b.get("status") == "failed"]
                if failed:
                    batch["error"] = "%d 本失败，等人工" % len(failed)
            elif any(b.get("status") == "failed" for b in books):
                batch["state"] = "needs_human"
                batch["error"] = "全部失败，等人工"
            else:
                batch["state"] = "needs_human"
                batch["error"] = "没有可归档的书"
            batch["current"] = None
            batch["events"].append({"at": _now(), "event": "batch-end",
                                    "state": batch["state"]})
            self._save(batch)

    def cancel(self, batch_id):
        batch = self.get(batch_id)
        if batch.get("state") in ("done", "cancelled"):
            return batch
        self._cancel.setdefault(batch_id, threading.Event()).set()
        proc = self._procs.get(batch_id)
        if proc is not None:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
            except OSError:
                pass
        batch["state"] = "cancelled"
        batch["error"] = "用户取消"
        self._save(batch)
        return self.get(batch_id)

    def cancel_all(self):
        for batch_id in list(self._batches):
            try:
                self._cancel.setdefault(batch_id, threading.Event()).set()
            except Exception:
                pass
        for proc in list(self._procs.values()):
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
            except OSError:
                pass

    def retry(self, batch_id, doc_ids=None, body=None):
        batch = self.get(batch_id)
        if batch.get("state") not in ("needs_human", "interrupted", "stage2", "cancelled"):
            raise conflict("当前状态不能重试", {"state": batch.get("state")})
        wanted = set(str(x) for x in (doc_ids or [])) or None
        for book in batch.get("books") or []:
            if book.get("status") in ("failed", "pending", "running", "interrupted"):
                if wanted and str(book["doc_id"]) not in wanted:
                    continue
                book["status"] = "pending"
                book["error"] = None
                book["progress"] = 0
                # 重跑 OCR 会重写 book.md，上一轮的 verify/release 全部作废。
                book.pop("verify", None)
                book.pop("release", None)
        batch["state"] = "running"
        batch["error"] = None
        self._save(batch)
        self._start(batch_id)
        return self.get(batch_id)

    # ---- 阶段 2：review / fix / archive -------------------------------

    def _assembled(self, book):
        data = _read_json(os.path.join(book["run_dir"], "assemble.json"))
        if not isinstance(data, dict):
            raise not_found("这本书还没有 assemble 产物", {"doc_id": book["doc_id"]})
        md_path = data.get("md_path")
        try:
            with open(md_path, "r", encoding="utf-8") as handle:
                data["md"] = handle.read()
        except (OSError, TypeError):
            data["md"] = ""
        return data

    def review(self, batch_id, doc_id, offset=0, limit=None):
        batch = self.get(batch_id)
        book = self._book(batch, doc_id)
        if not book.get("run_dir"):
            raise not_found("这本书还没跑 OCR", {"doc_id": doc_id})
        assembled = self._assembled(book)
        qa = _read_json(os.path.join(book["run_dir"], "qa.json")) or book.get("qa")
        # 读当前的 book.md（reassemble 之后 assemble.json 里的 md 是旧的），
        # 阶段 2 的 review 必须看到修补后的版本。
        md, md_path = self._md_text(book)
        if not md:
            md = assembled.get("md") or ""
        try:
            offset = max(0, int(offset or 0))
        except (TypeError, ValueError):
            offset = 0
        total = len(md)
        if limit is not None:
            try:
                limit = max(1, int(limit))
            except (TypeError, ValueError):
                limit = None
        end = total if limit is None else min(total, offset + limit)
        chunk = md[offset:end]
        return {
            "doc_id": doc_id,
            "title": book.get("title"),
            "slug": book.get("slug"),
            "status": book.get("status"),
            "pages": (assembled.get("stats") or {}).get("pages"),
            "qa": qa,
            "verify": book.get("verify"),
            "previous_round": book.get("previous_round"),
            "reopened_round": book.get("reopened_round"),
            "page_map": assembled.get("page_map") or [],
            "frontmatter": assembled.get("frontmatter") or {},
            "anchors": (assembled.get("anchors") or [])[:200],
            "fixes": book.get("fixes") or [],
            "fixes_missed": book.get("fixes_missed") or [],
            "md_path": md_path,
            "md_chars": total,
            "offset": offset,
            "limit": limit,
            "next_offset": end if end < total else None,
            "md": chunk,
            "truncated": end < total,
        }

    def sample(self, batch_id, doc_id, pages=None):
        """阶段 1：抽页试跑，返回每页文本 + 页图路径（含 text_layer 的渲染图）。"""
        batch = self.get(batch_id)
        book = self._book(batch, doc_id)
        _store, col, _doc = self._resolve(batch, book)
        self._prepare_run_dir(batch, book, col)
        if not os.path.isfile(os.path.join(book["run_dir"], "plan.json")):
            result, code = self._worker(batch, book, "prepare", timeout=600)
            if code != 0 or not result.get("ok"):
                raise KBError("internal", "抽页准备失败",
                              {"error": result.get("error")})
        extra = []
        if pages:
            extra = ["--pages", ",".join(str(int(p)) for p in pages)]
        result, code = self._worker(batch, book, "sample", extra=extra, timeout=600)
        if code != 0 or not result.get("ok"):
            raise KBError("internal", "抽页失败", {"error": result.get("error")})
        rows = ((result.get("data") or {}).get("results") or [])
        out = []
        for row in rows:
            number = row.get("page")
            image = row.get("image") or self._render_page(book, number)
            out.append({
                "page": number,
                "engine": row.get("engine"),
                "source": row.get("source"),
                "chars": row.get("chars"),
                "confidence": row.get("confidence"),
                "text": row.get("text_head") or "",
                "image": image,
            })
        self._save(batch)
        data = result.get("data") or {}
        return {
            "doc_id": doc_id,
            "run_dir": book["run_dir"],
            "pages": out,
            "metrics": data.get("metrics"),
            # 整页重复扫描报告；阶段 1 看到 pairs 就应先处理，不要留到阶段 2。
            "duplicates": data.get("duplicates") or [],
        }

    def page(self, batch_id, doc_id, number=None, dpi=150, pdf_page=None):
        batch = self.get(batch_id)
        book = self._book(batch, doc_id)
        if not book.get("run_dir"):
            raise not_found("这本书还没跑 OCR", {"doc_id": doc_id})
        assembled = _read_json(os.path.join(book["run_dir"], "assemble.json")) or {}
        page_map = assembled.get("page_map") or []
        mapped = None
        if pdf_page is not None:
            try:
                pdf_page = int(pdf_page)
            except (TypeError, ValueError):
                raise bad_request("pdf_page 必须是整数")
            if pdf_page < 1:
                raise bad_request("pdf_page 必须大于 0")
            for row in page_map:
                if int(row.get("pdf_page") or 0) == pdf_page:
                    mapped = int(row.get("book_page") or 0)
                    break
            if not mapped:
                raise not_found("PDF 页没有对应的书页",
                                {"pdf_page": pdf_page})
            number = mapped
        else:
            if number is None:
                raise bad_request("page 与 pdf_page 至少给一个")
            try:
                number = int(number)
            except (TypeError, ValueError):
                raise bad_request("page 必须是整数")
            if number < 1:
                raise bad_request("page 必须大于 0")
            pdf_page = number
            for row in page_map:
                if int(row.get("book_page") or 0) == number:
                    pdf_page = int(row.get("pdf_page") or number)
                    mapped = number
                    break
        result, code = self._worker(
            batch, book, "sample",
            extra=["--pages", str(int(pdf_page))],
            timeout=180,
        )
        if code != 0 or not result.get("ok"):
            raise KBError("internal", "取页失败", {"error": result.get("error")})
        rows = ((result.get("data") or {}).get("results") or [])
        row = rows[0] if rows else {}
        image = row.get("image")
        if not image:
            image = self._render_pdf_page(book, pdf_page, dpi=dpi)
        text = ""
        try:
            with open(assembled.get("md_path") or "", encoding="utf-8") as handle:
                body = handle.read()
            segment = _page_body(body, number)[0]
            text = segment or ""
        except OSError:
            text = row.get("text_head") or ""
        return {
            "doc_id": doc_id, "page": int(number), "book_page": int(number),
            "pdf_page": int(pdf_page), "book_page_mapped": bool(mapped),
            "image": image,
            "text": text, "chars": row.get("chars"), "confidence": row.get("confidence"),
            "engine": row.get("engine"), "source": row.get("source"),
            "annotations": self._annotations_for_pdf_page(book, int(pdf_page)),
        }

    def rebuild_page_map(self, batch_id, doc_id, numbering="synthetic"):
        """用已有页缓存重新组稿，不重新 OCR。

        主要给「整本没有印刷页码」的旧 run 补合成页号：plan.json 改
        numbering 后重跑 assemble，page_map/book.md/frontmatter 一起更新，
        再应用已有 fixes 并重跑 QA。原 PDF 与页图缓存都不动。
        """
        batch = self.get(batch_id)
        book = self._book(batch, doc_id)
        if not book.get("run_dir"):
            raise not_found("这本书还没跑 OCR", {"doc_id": doc_id})
        if book.get("status") in ("running", "archived"):
            raise conflict(
                "运行中或已归档的书不能重建页标（当前 %s）" % book.get("status"),
                {"code": "page_map_not_pending", "doc_id": doc_id,
                 "status": book.get("status")})
        if numbering not in ("auto", "folio", "synthetic"):
            raise bad_request("numbering 只能是 auto / folio / synthetic")
        run_dir = book["run_dir"]
        plan_path = os.path.join(run_dir, "plan.json")
        plan = _read_json(plan_path)
        if not isinstance(plan, dict):
            raise not_found("这本书还没有 plan.json", {"doc_id": doc_id})
        md_path = os.path.join(run_dir, "book.md")
        old_md = ""
        try:
            with open(md_path, "r", encoding="utf-8") as handle:
                old_md = handle.read()
        except OSError:
            old_md = ""
        old_plan = dict(plan)
        plan["numbering"] = numbering
        _write_json(plan_path, plan)
        try:
            result, code = self._worker(batch, book, "assemble", timeout=900)
            if code != 0 or not result.get("ok"):
                raise KBError(
                    "conflict", "重新组稿失败",
                    {"error": (result or {}).get("error"),
                     "code": (result or {}).get("error", {}).get("code")})
            assembled = self._assembled(book)
            base_md = assembled.get("md") or ""
            if base_md:
                with open(os.path.join(run_dir, "book.raw.md"), "w",
                          encoding="utf-8") as handle:
                    handle.write(base_md)
            fixed, applied, missed = _apply_fixes(base_md, book.get("fixes") or [])
            fixed = fixed.replace("\x00", "")
            with open(md_path, "w", encoding="utf-8") as handle:
                handle.write(fixed)
            qa = ((result.get("data") or {}).get("qa")
                  or _read_json(os.path.join(run_dir, "qa.json")) or {})
            book["qa"] = qa
            book["md_path"] = md_path
            book["numbering"] = numbering
            book["fixes_applied"] = applied
            book["fixes_missed"] = missed
            book["fixes_pending"] = False
            book["rebuilt_at"] = _now()
            book.pop("verify", None)
            book.pop("release", None)
            self._save(batch)
            return {
                "doc_id": doc_id,
                "numbering": numbering,
                "page_map": assembled.get("page_map") or [],
                "qa": qa,
                "applied": applied,
                "missed": missed,
                "md_path": md_path,
            }
        except Exception:
            # 组稿失败：把 plan 与 book.md 恢复到调用前，别留下半成品。
            _write_json(plan_path, old_plan)
            try:
                with open(md_path, "w", encoding="utf-8") as handle:
                    handle.write(old_md)
            except OSError:
                pass
            raise

    def duplicates_decision(self, batch_id, doc_id, pairs, decision="not_duplicate",
                            reason="", by="local"):
        """登记重复页对的人工判断；只解除误报，不删页。

        stage2 只能把 confirmed/suspected 判成 not_duplicate（同版式模板、
        连续规则页、固定谱表标签等）或 keep_both；真要删页必须走专门的
        page_map 重建，不在这个接口里静默删内容。
        """
        batch = self.get(batch_id)
        book = self._book(batch, doc_id)
        if not book.get("run_dir"):
            raise not_found("这本书还没跑 OCR", {"doc_id": doc_id})
        if book.get("status") in ("running", "archived"):
            raise conflict(
                "运行中或已归档的书不能改重复页判断（当前 %s）" % book.get("status"),
                {"code": "duplicates_not_pending", "doc_id": doc_id,
                 "status": book.get("status")})
        if decision not in ("not_duplicate", "keep_both"):
            raise bad_request("decision 只能是 not_duplicate / keep_both")
        if isinstance(pairs, dict):
            pairs = [pairs]
        if not isinstance(pairs, list) or not pairs:
            raise bad_request("pairs 必须是非空数组")
        path = os.path.join(book["run_dir"], "duplicates.decisions.json")
        existing = _read_json(path, []) or []
        if not isinstance(existing, list):
            existing = []
        by_key = {}
        for row in existing:
            if not isinstance(row, dict):
                continue
            try:
                a, b = int(row.get("a")), int(row.get("b"))
            except (TypeError, ValueError):
                continue
            by_key[(min(a, b), max(a, b))] = row
        for pair in pairs:
            try:
                a = int(pair.get("a"))
                b = int(pair.get("b"))
            except (TypeError, ValueError):
                raise bad_request("每条 pair 需要整数 a/b", {"pair": pair})
            if a < 1 or b < 1 or a == b:
                raise bad_request("pair 的 a/b 必须是两个不同正数", {"pair": pair})
            key = (min(a, b), max(a, b))
            by_key[key] = {
                "a": key[0], "b": key[1], "decision": decision,
                "reason": str(reason or ""), "by": str(by or "local"),
                "at": _now(),
            }
        values = [by_key[key] for key in sorted(by_key)]
        _write_json(path, values)
        book["duplicate_decisions"] = len(values)
        book.pop("verify", None)
        book.pop("release", None)
        self._save(batch)
        return {"doc_id": doc_id, "decisions": values,
                "count": len(values), "path": path}

    # -- P2-2 页面标注 -----------------------------------------------------
    @staticmethod
    def _annotations_path(book, manual=False):
        name = "annotations.manual.json" if manual else "annotations.json"
        return os.path.join(book.get("run_dir") or "", name)

    def _annotations(self, book):
        """自动标注 + 人工标注，按 id 去重，自动在前。"""
        out = []
        seen = set()
        for path in (self._annotations_path(book),
                     self._annotations_path(book, manual=True)):
            rows = _read_json(path) or []
            if not isinstance(rows, list):
                continue
            for row in rows:
                if not isinstance(row, dict):
                    continue
                ident = str(row.get("id") or "")
                if ident and ident in seen:
                    continue
                if ident:
                    seen.add(ident)
                out.append(row)
        return out

    def _annotations_for_pdf_page(self, book, pdf_page):
        return [
            row for row in self._annotations(book)
            if int(row.get("pdf_page") or 0) == int(pdf_page)
        ][:200]

    def annotate(self, batch_id, doc_id, annotations):
        """阶段 2 人工补页级/区域标注；只写运行目录，不动 PDF。"""
        batch = self.get(batch_id)
        book = self._book(batch, doc_id)
        if not book.get("run_dir"):
            raise not_found("这本书还没跑 OCR", {"doc_id": doc_id})
        if not isinstance(annotations, list) or not annotations:
            raise bad_request("annotations 必须是非空数组")
        if len(annotations) > 500:
            raise bad_request("一次最多补 500 条标注")
        page_map = (_read_json(os.path.join(book["run_dir"], "assemble.json")) or {}).get("page_map") or []
        pdf_pages = {int(row.get("pdf_page") or 0) for row in page_map}
        cleaned = []
        for raw in annotations:
            if not isinstance(raw, dict):
                raise bad_request("每条 annotation 必须是对象")
            try:
                pdf_page = int(raw.get("pdf_page"))
            except (TypeError, ValueError):
                raise bad_request("annotation.pdf_page 必须是整数")
            if pdf_page not in pdf_pages:
                raise bad_request("annotation.pdf_page 不在 page_map 中",
                                  {"pdf_page": pdf_page})
            kind = str(raw.get("kind") or "").strip()
            if not kind or len(kind) > 40:
                raise bad_request("annotation.kind 必须是非空短字符串")
            bbox = raw.get("bbox")
            if bbox is not None:
                if not isinstance(bbox, list) or len(bbox) != 4:
                    raise bad_request("annotation.bbox 必须是 4 个数 [x,y,w,h]")
                try:
                    bbox = [round(max(0.0, min(1.0, float(v))), 4) for v in bbox]
                except (TypeError, ValueError):
                    raise bad_request("annotation.bbox 必须是 0..1 的数")
            text = " ".join(str(raw.get("text") or "").split())[:1000]
            cleaned.append({
                "id": str(raw.get("id") or ("manual:%s" % uuid.uuid4().hex)),
                "pdf_page": pdf_page,
                "book_page": raw.get("book_page"),
                "kind": kind,
                "bbox": bbox,
                "text": text,
                "source": "manual",
                "by": str(raw.get("by") or "local"),
                "confidence": 1.0,
                "created_at": _now(),
            })
        path = self._annotations_path(book, manual=True)
        rows = _read_json(path) or []
        if not isinstance(rows, list):
            rows = []
        rows.extend(cleaned)
        util.atomic_write_json(path, rows[-2000:])
        book["annotations_count"] = len(self._annotations(book))
        book["annotations_pending"] = True
        self._save(batch)
        return {
            "doc_id": doc_id,
            "added": len(cleaned),
            "count": len(self._annotations(book)),
            "annotations": cleaned,
        }

    def _render_pdf_page(self, book, pdf_page, dpi=150):
        """按 PDF 页码直接渲染一页，给 kb_ocr_page(pdf_page=...) 用。"""
        try:
            import fitz
        except ImportError:
            return None
        try:
            pdf_page = int(pdf_page)
        except (TypeError, ValueError):
            return None
        out_dir = os.path.join(book["run_dir"], "images")
        util.ensure_dir(out_dir, 0o700)
        out = os.path.join(out_dir, "pdf%04d.png" % pdf_page)
        try:
            handle = fitz.open(book["pdf"])
        except Exception:
            return None
        try:
            idx = max(0, min(pdf_page - 1, handle.page_count - 1))
            pix = handle.load_page(idx).get_pixmap(dpi=max(72, min(300, int(dpi or 150))))
            pix.save(out)
        except Exception:
            return None
        finally:
            handle.close()
        return out

    def _render_page(self, book, number, dpi=150):
        """text_layer 的页缓存没有图；review 仍需要看原页，这里按 book_page 渲染。"""
        try:
            number = int(number)
        except (TypeError, ValueError):
            return None
        pdf_page = number
        assembled = _read_json(os.path.join(book["run_dir"], "assemble.json")) or {}
        for row in assembled.get("page_map") or []:
            if int(row.get("book_page") or 0) == number:
                pdf_page = int(row.get("pdf_page") or number)
                break
        out = self._render_pdf_page(book, pdf_page, dpi=dpi)
        return out

    def fix(self, batch_id, doc_id, fixes):
        batch = self.get(batch_id)
        book = self._book(batch, doc_id)
        if not isinstance(fixes, list):
            raise bad_request("fixes 必须是数组")
        if not book.get("run_dir"):
            raise not_found("这本书还没跑 OCR", {"doc_id": doc_id})
        md_path = os.path.join(book["run_dir"], "book.md")
        try:
            with open(md_path, "r", encoding="utf-8") as handle:
                md = handle.read()
        except OSError:
            md = ""
        assembled = self._assembled(book)
        pages = {int(row.get("book_page")) for row in (assembled.get("page_map") or [])
                 if str(row.get("book_page") or "").isdigit()}
        pages |= {int(x) for x in PAGE_MARK_RE.findall(md)}
        checked = []
        for idx, item in enumerate(fixes):
            if not isinstance(item, dict) or "page" not in item:
                raise bad_request("每条 fix 至少要有 page")
            try:
                page = int(item.get("page"))
            except (TypeError, ValueError):
                raise bad_request("fix.page 必须是整数", {"index": idx})
            if page not in pages:
                raise bad_request("fix.page 在本书页标/page_map 里不存在",
                                  {"index": idx, "page": page})
            segment = _page_body(md, page)[0] or ""
            find = item.get("find")
            text = item.get("text")
            if text is not None:
                text = str(text)
                if "〔p." in text:
                    raise bad_request("fix.text 不能包含页标〔p.N〕；页标由 reassemble 维护",
                                      {"index": idx, "page": page})
                if len(text) > 20000:
                    raise bad_request("fix.text 超过 20000 字符",
                                      {"index": idx, "page": page, "chars": len(text)})
            elif find is not None:
                find = str(find)
                replace = str(item.get("replace") or "")
                if not find:
                    raise bad_request("fix.find 不能为空", {"index": idx})
                if "〔p." in find or "〔p." in replace:
                    raise bad_request("fix.find/replace 不能包含页标〔p.N〕",
                                      {"index": idx, "page": page})
                if len(find) > 2000 or len(replace) > 4000:
                    raise bad_request("fix.find/replace 过长",
                                      {"index": idx, "page": page,
                                       "find_chars": len(find), "replace_chars": len(replace)})
                count = segment.count(find)
                if count == 0:
                    raise bad_request("fix.find 在本页找不到；先 kb_ocr_page 核对原文",
                                      {"index": idx, "page": page})
                if count > 1:
                    raise bad_request("fix.find 在本页匹配不唯一，请加长上下文",
                                      {"index": idx, "page": page, "matches": count})
            else:
                raise bad_request("每条 fix 需要 find 或 text", {"index": idx})
            checked.append(dict(item))
        book.setdefault("fixes", []).extend(checked)
        book["fixes_pending"] = True
        book.pop("verify", None)
        # 豁免单是针对某份 book.md 签发的；改了 fix 必须重新 verify + release。
        book.pop("release", None)
        self._save(batch)
        return {"doc_id": doc_id, "fixes": book["fixes"],
                "count": len(book["fixes"])}

    def reassemble(self, batch_id, doc_id):
        batch = self.get(batch_id)
        book = self._book(batch, doc_id)
        if not book.get("run_dir"):
            raise not_found("这本书还没跑 OCR", {"doc_id": doc_id})
        assembled = self._assembled(book)
        md_path = assembled.get("md_path")
        raw_path = os.path.join(book["run_dir"], "book.raw.md")
        if not os.path.isfile(raw_path):
            try:
                shutil.copy2(md_path, raw_path)
            except OSError:
                pass
        base_md = ""
        try:
            with open(raw_path, "r", encoding="utf-8") as handle:
                base_md = handle.read()
        except OSError:
            base_md = assembled.get("md") or ""
        fixed, applied, missed = _apply_fixes(base_md, book.get("fixes") or [])
        fixed = fixed.replace("\x00", "")
        with open(md_path, "w", encoding="utf-8") as handle:
            handle.write(fixed)
        result, code = self._worker(batch, book, "qa", timeout=180)
        qa = (result.get("data") if result.get("ok") else None) or _read_json(
            os.path.join(book["run_dir"], "qa.json"))
        book["qa"] = qa
        book["fixes_applied"] = applied
        book["fixes_missed"] = missed
        book["fixes_pending"] = False
        book["md_path"] = md_path
        book.pop("verify", None)
        book.pop("release", None)
        book["reassembled_at"] = _now()
        self._save(batch)
        return {"doc_id": doc_id, "applied": applied, "missed": missed,
                "qa": qa, "md_path": md_path}

    def _md_text(self, book):
        path = os.path.join(book.get("run_dir") or "", "book.md")
        try:
            with open(path, "r", encoding="utf-8") as handle:
                return handle.read(), path
        except OSError:
            return "", path

    def verify(self, batch_id, doc_id):
        """归档前自检：页标/重复扫描/missed/NUL/QA，结果落 batch.json。

        结果里的 findings 是阶段 2 的通行证：每条 finding 标了 blocking
        （不解决就不能归档）和 waivable（能不能由人 release 豁免）。硬项
        （页标缺失/重复、NUL、错位的 fix、确认重复扫描）永远不能豁免，
        其余问题可以逐条写进 release；verify 之后 book.md 与 fixes 不能再
        变，变了要重新 verify + release。
        """
        batch = self.get(batch_id)
        book = self._book(batch, doc_id)
        if not book.get("run_dir"):
            raise not_found("这本书还没跑 OCR", {"doc_id": doc_id})
        assembled = self._assembled(book)
        md, md_path = self._md_text(book)
        page_map = assembled.get("page_map") or []
        expected_pages = sorted({
            int(row.get("book_page")) for row in page_map
            if str(row.get("book_page") or "").isdigit()
        })
        if not expected_pages:
            expected_pages = list(range(1, int((assembled.get("stats") or {}).get("pages") or 0) + 1))
        markers = [int(x) for x in PAGE_MARK_RE.findall(md)]
        unknown = [int(x) for x in PAGE_UNKNOWN_RE.findall(md)]
        missing = sorted(set(expected_pages) - set(markers))
        extra = sorted(set(markers) - set(expected_pages))
        duplicate_marker_pages = sorted({
            page for page in set(markers) if markers.count(page) > 1
        })
        duplicate_markers = bool(duplicate_marker_pages)
        nul = md.count("\x00")
        duplicates = _read_json(os.path.join(book["run_dir"], "duplicates.json")) or {}
        if not isinstance(duplicates, dict):
            duplicates = {}
        duplicate_decisions = _read_json(
            os.path.join(book["run_dir"], "duplicates.decisions.json"), []) or []
        if not isinstance(duplicate_decisions, list):
            duplicate_decisions = []
        dup_pages = duplicates.get("duplicate_pages") or []
        qa = _read_json(os.path.join(book["run_dir"], "qa.json")) or book.get("qa") or {}
        if not isinstance(qa, dict):
            qa = {}
        missed = book.get("fixes_missed") or []
        pending = bool(book.get("fixes_pending"))
        states = _duplicate_states(md, page_map, assembled.get("meta") or {},
                                   duplicates, duplicate_decisions)
        confirmed = [row for row in states if row.get("state") == "confirmed"]
        suspected = [row for row in states if row.get("state") == "suspected"]
        resolved = [row for row in states if row.get("state") == "resolved"]
        checks = [c for c in (qa.get("checks") or []) if isinstance(c, dict)]
        failed_checks = [c for c in checks if not c.get("ok")]

        findings = []

        def add(finding_id, kind, title, blocking, waivable, detail, **extra):
            # title 给待处理界面当勾选项的标题，detail 是长理由：客户端只认
            # id/title/reason(=detail)/waivable，别只给 detail 让它显示未命名。
            row = {
                "id": finding_id,
                "kind": kind,
                "title": title,
                "message": title,
                "blocking": bool(blocking),
                "waivable": bool(waivable),
                "detail": detail,
                "reason": detail,
            }
            row.update(extra)
            findings.append(row)

        if not checks:
            add("qa:missing", "qa", "缺少 QA 报告", True, False,
                "没有 QA 报告（qa.json 缺失或为空），先 reassemble 重跑 QA")
        for check in failed_checks:
            check_id = str(check.get("id") or check.get("name") or "?")
            check_label = str(check.get("label") or check_id)
            add("qa:%s" % check_id, "qa", "%s 未达标" % check_label, True, True,
                str(check.get("detail") or "")
                or "%s 未达标" % check_label,
                check=check,
                value=check.get("value"), threshold=check.get("threshold"))
        if checks and not qa.get("passed") and not failed_checks:
            add("qa:report", "qa", "QA 报告自相矛盾", True, True,
                "QA 报告 passed=false 却没列出失败项（报告不一致），建议重跑 QA")
        for row in confirmed:
            add("duplicates:confirmed:%d-%d" % (row["a"], row["b"]),
                "duplicates",
                "确认重复扫描 p.%d-%d" % (row["a"], row["b"]), True, False,
                "pdf p.%d 与 p.%d %s" % (
                    row["a"], row["b"],
                    row.get("reason") or "正文重合且 assemble 没有去重"),
                pages=[row["a"], row["b"]], overlap=row.get("overlap"),
                pdf_pages=[row.get("pdf_a"), row.get("pdf_b")])
        for row in suspected:
            add("duplicates:suspected:%d-%d" % (row["a"], row["b"]),
                "duplicates",
                "疑似重复扫描 p.%d-%d" % (row["a"], row["b"]), False, True,
                "pdf p.%d 与 p.%d %s" % (
                    row["a"], row["b"],
                    row.get("reason") or "疑似重复扫描，但证据不足"),
                pages=[row["a"], row["b"]], overlap=row.get("overlap"),
                pdf_pages=[row.get("pdf_a"), row.get("pdf_b")])
        if missing:
            add("markers:missing", "markers", "页标缺失", True, False,
                "页标缺失 %d 页：%s" % (len(missing), _page_list(missing)),
                pages=missing[:50], count=len(missing))
        if extra:
            add("markers:extra", "markers", "多出页标", True, False,
                "多出 %d 个页标：%s" % (len(extra), _page_list(extra)),
                pages=extra[:50], count=len(extra))
        if duplicate_markers:
            add("markers:duplicate", "markers", "页标重复", True, False,
                "页标重复：%s" % _page_list(duplicate_marker_pages),
                pages=duplicate_marker_pages[:50])
        if len(markers) != len(expected_pages) and not (missing or extra or duplicate_markers):
            add("markers:count", "markers", "页标数不对", True, False,
                "页标数 %d ≠ 预期书页数 %d" % (len(markers), len(expected_pages)))
        if nul:
            add("nul", "nul", "正文含 NUL", True, False,
                "正文里有 %d 个 NUL 字符，先 reassemble（会自动清掉）或逐页修" % nul,
                count=nul)
        if missed:
            add("fixes:missed", "fixes", "修补没命中页码", True, False,
                "有 %d 条修补没命中页码：%s" % (len(missed), _page_list(missed)),
                pages=missed[:50])
        if pending:
            add("fixes:pending", "fixes", "fix 还没重新组稿", True, False,
                "fix 还没重新组稿（reassemble）")

        blocking = [f["id"] for f in findings if f["blocking"]]
        waivable = [f["id"] for f in findings if f["waivable"]]
        ok = bool(checks) and not blocking
        checked_at = _now()
        rec = {
            "ok": ok,
            "md_path": md_path,
            "md_sha256": hashlib.sha256(md.encode("utf-8")).hexdigest(),
            "fixes_count": len(book.get("fixes") or []),
            "fixes_missed": missed,
            "fixes_pending": pending,
            "expected_pages": len(expected_pages),
            "markers": len(markers),
            "missing_pages": missing[:50],
            "extra_pages": extra[:50],
            "duplicate_markers": duplicate_markers,
            "duplicate_pages": dup_pages,
            "nul": nul,
            "qa_passed": bool(qa.get("passed")),
            "qa_score": qa.get("score"),
            "findings": findings,
            "blocking": blocking,
            "waivable": waivable,
            "duplicates": {
                "pairs": states,
                "confirmed": len(confirmed),
                "suspected": len(suspected),
                "resolved": len(resolved),
            },
            "checked_at": checked_at,
        }
        book["verify"] = rec
        release = book.get("release")
        if isinstance(release, dict):
            unchanged = (release.get("md_sha256") == rec["md_sha256"]
                         and release.get("fixes_count") == rec["fixes_count"])
            if unchanged:
                # 内容没变：release 还有效，把它的 verify 时间对齐，免得
                # verify → release → 再 verify → archive 被误判成 stale。
                release["verify_checked_at"] = checked_at
        self._save(batch)
        return {"doc_id": doc_id, **rec}

    def release(self, batch_id, doc_id, reason, waived, by="local",
                override=False, acknowledge=""):
        """给一本书开人工豁免单：把 verify 里可放行的问题逐条放行。

        waived 是 finding id 列表（verify.findings 里 blocking 且 waivable
        的那些）。硬项（页标、NUL、错位的 fix、确认重复扫描）默认不能
        豁免；只有调用方显式 override=True 并写下 acknowledge 时才放行，
        放行后的归档会带 quality=incomplete。不能用一句「全部放行」糊
        过去——每条 id 都要人明确写出来，重复 id 会自动去重。

        所有 blocking 项必须被 waived 覆盖；否则整张豁免单不落盘，直接
        返回 409 release_incomplete。这样不会出现「已放行、归档却失败」
        的半张单。
        """
        batch = self.get(batch_id)
        book = self._book(batch, doc_id)
        if not book.get("run_dir"):
            raise not_found("这本书还没跑 OCR", {"doc_id": doc_id})
        if book.get("status") in ("running", "archived"):
            raise conflict(
                "运行中或已归档的书不能人工放行（当前 %s）"
                % book.get("status"),
                {"code": "release_not_pending", "doc_id": doc_id,
                 "status": book.get("status")})
        reason = str(reason or "").strip()
        if not reason:
            raise bad_request("放行必须写理由", {"doc_id": doc_id})
        acknowledge = str(acknowledge or "").strip()
        if isinstance(waived, str):
            waived = [waived]
        if waived is None:
            waived = []
        if not isinstance(waived, (list, tuple)):
            raise bad_request("waived 必须是 finding id 数组", {"waived": waived})
        ids = []
        for item in waived:
            if not isinstance(item, str) or not item.strip():
                raise bad_request("waived 只能放 finding id 字符串", {"item": item})
            item = item.strip()
            if item not in ids:
                ids.append(item)
        # 豁免单必须针对「此刻的 verify」签发：先重算一遍，别拿旧结果放行。
        rec = self.verify(batch_id, doc_id)
        batch = self.get(batch_id)
        book = self._book(batch, doc_id)
        findings = rec.get("findings") or []
        known = {f.get("id"): f for f in findings if f.get("id")}
        unknown = [item for item in ids if item not in known]
        if unknown:
            raise conflict(
                "这些 finding 不在当前 verify 结果里；先重新 verify 再逐条豁免：%s"
                % "、".join(unknown),
                {"code": "release_unknown_finding", "doc_id": doc_id,
                 "unknown": unknown,
                 "findings": [f.get("id") for f in findings]})
        hard = [item for item in ids if not known[item].get("waivable")]
        if hard and not override:
            raise conflict(
                "这些是结构硬项，需要显式接受结构缺陷才能放行：%s"
                % "、".join(hard),
                {"code": "release_not_waivable", "doc_id": doc_id,
                 "hard": hard,
                 "blocking": [f.get("id") for f in findings if f.get("blocking")]})
        if hard and len(acknowledge) < 4:
            raise bad_request(
                "放行结构硬项必须写下确认语（例如：我接受结构缺陷）",
                {"code": "release_ack_required", "doc_id": doc_id, "hard": hard})
        blocking = [f.get("id") for f in findings if f.get("blocking")]
        waived_ids = set(ids)
        uncovered = [fid for fid in blocking if fid not in waived_ids]
        if uncovered:
            raise conflict(
                "还有阻塞项没有勾选：%s" % "、".join(uncovered),
                {"code": "release_incomplete", "doc_id": doc_id,
                 "uncovered": uncovered,
                 "waivable": [f.get("id") for f in findings
                              if f.get("blocking") and f.get("waivable")],
                 "hard": [f.get("id") for f in findings
                          if f.get("blocking") and not f.get("waivable")],
                 "findings": findings})
        at = _now()
        quality = "incomplete" if hard else "verified"
        book["release"] = {
            "by": str(by or "local"),
            "at": at,
            "reason": str(reason or "")[:2000],
            "waived": ids,
            "findings": findings,
            "blocking": blocking,
            "verify_ok": bool(rec.get("ok")),
            "md_sha256": rec.get("md_sha256"),
            "fixes_count": rec.get("fixes_count"),
            "verify_checked_at": rec.get("checked_at"),
            "override": bool(hard),
            "hard_waived": hard,
            "acknowledged": acknowledge[:500] if hard else "",
            "quality": quality,
        }
        self._save(batch)
        return {
            "doc_id": doc_id,
            "released": True,
            "by": book["release"]["by"],
            "at": at,
            "reason": book["release"]["reason"],
            "waived": ids,
            "blocking": blocking,
            "hard": [f.get("id") for f in findings
                     if f.get("blocking") and not f.get("waivable")],
            "uncovered": uncovered,
            "ok": True,
            "override": bool(hard),
            "hard_waived": hard,
            "quality": quality,
            "findings": findings,
        }

    def _check_archive_gate(self, batch, book, doc_id):
        """非 force 归档闸门：要么 verify 干净，要么 release 覆盖全部阻塞项。

        返回 {"md_sha256": 当前正文哈希, "released": 是否靠豁免放行}。
        """
        verified = book.get("verify") or {}
        release = book.get("release")
        if not isinstance(release, dict):
            release = None
        md, _path = self._md_text(book)
        sha = hashlib.sha256(md.encode("utf-8")).hexdigest()
        fixes_count = len(book.get("fixes") or [])
        current = {
            "md_sha256": sha,
            "fixes_count": fixes_count,
            "verify_checked_at": verified.get("checked_at"),
        }
        if not verified:
            raise conflict(
                "归档前先 kb_ocr_verify；verify 不通过时还要先 kb_ocr_release "
                "把可放行项写进豁免单",
                {"code": "release_required", "doc_id": doc_id,
                 "findings": [], "blocking": [], "waivable": []})
        findings = verified.get("findings") or []
        blocking = [f for f in findings if f.get("blocking")]
        blocking_ids = [f.get("id") for f in blocking]
        waivable_ids = [f.get("id") for f in findings if f.get("waivable")]
        verified_ok = bool(verified.get("ok"))
        if verified_ok and sha == verified.get("md_sha256") \
                and fixes_count == verified.get("fixes_count"):
            # verify 本身干净、且之后 book.md/fixes 没再动：不需要 release。
            return {"md_sha256": sha, "released": False}
        if release is None:
            if not verified_ok:
                raise conflict(
                    "verify 未通过；先把可放行项写进 kb_ocr_release",
                    {"code": "release_required", "doc_id": doc_id,
                     "findings": findings, "blocking": blocking_ids,
                     "waivable": waivable_ids})
            raise conflict(
                "verify 之后 book.md 或 fixes 又变了，请重新 verify",
                {"code": "verify_stale", "doc_id": doc_id,
                 "verify": {"md_sha256": verified.get("md_sha256"),
                            "fixes_count": verified.get("fixes_count")},
                 "current": current})
        stale = []
        if sha != release.get("md_sha256"):
            stale.append("md_sha256")
        if fixes_count != release.get("fixes_count"):
            stale.append("fixes_count")
        if (release.get("verify_checked_at") or None) != \
                (verified.get("checked_at") or None):
            stale.append("verify_checked_at")
        if stale:
            raise conflict(
                "release 是对旧版本签发的（%s 变了），请重新 verify + release"
                % "、".join(stale),
                {"code": "release_stale", "doc_id": doc_id, "changed": stale,
                 "release": {"md_sha256": release.get("md_sha256"),
                             "fixes_count": release.get("fixes_count"),
                             "verify_checked_at": release.get("verify_checked_at"),
                             "waived": release.get("waived") or []},
                 "current": current})
        waived = {str(item) for item in (release.get("waived") or [])}
        uncovered = [fid for fid in blocking_ids if fid not in waived]
        if uncovered:
            hard = [f.get("id") for f in blocking if not f.get("waivable")]
            raise conflict(
                "release 还没有覆盖全部阻塞项：%s"
                % "、".join(uncovered),
                {"code": "release_incomplete", "doc_id": doc_id,
                 "uncovered": uncovered, "hard": hard,
                 "findings": findings})
        hard_ids = {f.get("id") for f in blocking if not f.get("waivable")}
        hard_waived = [fid for fid in blocking_ids if fid in hard_ids]
        if hard_waived and not release.get("override"):
            raise conflict(
                "这些结构硬项没有显式 override，不能归档：%s"
                % "、".join(hard_waived),
                {"code": "release_not_waivable", "doc_id": doc_id,
                 "hard": hard_waived})
        return {"md_sha256": sha, "released": True,
                "quality": "incomplete" if hard_waived else "verified"}

    def archive(self, batch_id, doc_id, force=False):
        batch = self.get(batch_id)
        book = self._book(batch, doc_id)
        # 已归档后如果又追加了 fix，fix() 只置 fixes_pending，status 仍是
        # archived；这里必须先看 fixes_pending，否则二次归档会静默丢掉新修补。
        archived_count = int(book.get("archived_fixes_count") or 0)
        current_count = len(book.get("fixes") or [])
        if (book.get("status") == "archived" and not book.get("fixes_pending")
                and not book.get("annotations_pending")
                and current_count == archived_count):
            return {"doc_id": doc_id, "archived": True, "already": True}
        if book.get("status") == "archived" and current_count != archived_count:
            # 归档后又 reassemble 过（fixes_pending 已被清掉）：这不是 already，
            # 要把新版本重新写回 extracted/。先回到 ocr_done，失败时可重试。
            book["status"] = "ocr_done"
            book.pop("archived_at", None)
        if force and not batch.get("force"):
            raise conflict("批次未开启 force；阶段 2 不能自行强制归档",
                           {"batch_id": batch_id, "doc_id": doc_id})
        if book.get("fixes_missed"):
            raise conflict("还有未命中的 fix，先重新 reassemble 或修正",
                           {"doc_id": doc_id, "fixes_missed": book.get("fixes_missed")})
        if book.get("fixes_pending"):
            # 先回到 ocr_done 再推进：即使 reassemble 后 QA 不通过、archive
            # 抛 409，下一次 archive 也不会因为 status=archived 直接 already。
            if book.get("status") == "archived":
                book["status"] = "ocr_done"
                book.pop("archived_at", None)
            self.reassemble(batch_id, doc_id)
            batch = self.get(batch_id)
            book = self._book(batch, doc_id)
            if not force:
                self.verify(batch_id, doc_id)
                batch = self.get(batch_id)
                book = self._book(batch, doc_id)
        assembled = self._assembled(book)
        # P2-2：归档时把自动标注与阶段 2 人工补的标注一起落进资料 meta。
        assembled = dict(assembled or {})
        assembled["page_annotations"] = self._annotations(book)
        qa = _read_json(os.path.join(book["run_dir"], "qa.json")) or book.get("qa") or {}
        # QA 不再单独设闸：QA 失败项已经是 verify findings 里可豁免的一条，
        # 统一走「verify 干净」或「release 覆盖全部阻塞项」这一条路。
        gate_info = None
        if not force:
            gate_info = self._check_archive_gate(batch, book, doc_id)
        release = book.get("release")
        quality = "incomplete" if (
            isinstance(release, dict) and release.get("override")
        ) else "verified"
        store, col, doc = self._resolve(batch, book)
        self.service.apply_ocr_output(
            col, doc_id, doc, book["run_dir"], assembled, qa,
            reviewed=True, quality=quality
        )
        book["status"] = "archived"
        book["archived_at"] = _now()
        book["archived_fixes_count"] = len(book.get("fixes") or [])
        book.pop("annotations_pending", None)
        book["qa"] = qa
        if gate_info is not None and isinstance(release, dict):
            # 留痕：这张豁免单实际放行的是哪一版正文。
            release["archived_at"] = book["archived_at"]
            release["archived_md_sha256"] = gate_info.get("md_sha256")
            release["quality"] = quality
        self._save(batch)
        self._maybe_done(batch)
        return {"doc_id": doc_id, "archived": True, "qa": qa,
                "quality": quality}

    def park(self, batch_id, doc_id, reason=""):
        batch = self.get(batch_id)
        book = self._book(batch, doc_id)
        book["status"] = "parked"
        book["park_reason"] = str(reason or "")[:1000]
        book["parked_at"] = _now()
        book["park_round"] = int(batch.get("stage2_round") or 1)
        self._save(batch)
        self._maybe_done(batch)
        return {"doc_id": doc_id, "parked": True}

    def reopen_stage2(self, batch_id):
        batch = self.get(batch_id)
        if batch.get("state") != "done":
            raise conflict("只有已完成的批次能重开阶段 2", {"state": batch.get("state")})
        # 旧批次没有 stage2_round；用历史事件补出真实轮次，避免把已经重开过一次
        # 的批次又标成第 2 轮。
        reopened_before = sum(
            1 for event in (batch.get("events") or [])
            if event.get("event") == "stage2-reopen"
        )
        old_round = max(int(batch.get("stage2_round") or 1), reopened_before + 1)
        next_round = old_round + 1
        reopened = []
        for book in batch.get("books") or []:
            if book.get("status") == "parked":
                book["status"] = "ocr_done"
                # 重开不是从零重跑：把上一轮的结论原样留给下一轮会话。
                book["previous_round"] = {
                    "round": old_round,
                    "status": "parked",
                    "park_reason": book.get("park_reason") or "",
                    "parked_at": book.get("parked_at"),
                    "verify": book.get("verify"),
                    "release": book.get("release"),
                    "fixes_count": len(book.get("fixes") or []),
                    "qa": book.get("qa"),
                }
                book["reopened_round"] = next_round
                # 旧豁免单不能带进新会话，否则可能绕过新一轮 verify；
                # 但它已经放进 previous_round，供新会话阅读。
                book.pop("verify", None)
                book.pop("release", None)
                book.pop("park_reason", None)
                book.pop("parked_at", None)
                reopened.append(book.get("doc_id"))
        batch["state"] = "stage2"
        batch["stage2_session_id"] = None
        batch["stage2_round"] = next_round
        batch["error"] = None
        batch["events"].append({
            "at": _now(),
            "event": "stage2-reopen",
            "round": next_round,
            "reopened": len(reopened),
        })
        self._save(batch)
        return self.get(batch_id)

    def _maybe_done(self, batch):
        if batch.get("state") == "done":
            return
        books = batch.get("books") or []
        if all(b.get("status") in ("archived", "parked") for b in books):
            batch["state"] = "done"
            batch["events"].append({"at": _now(), "event": "done"})
            self._save(batch)

    # ---- 会话回写 ------------------------------------------------------

    def set_sessions(self, batch_id, body):
        batch = self.get(batch_id)
        if body.get("stage1_session_id") is not None:
            batch["stage1_session_id"] = body.get("stage1_session_id")
        if body.get("stage2_session_id") is not None:
            batch["stage2_session_id"] = body.get("stage2_session_id")
        self._save(batch)
        return {"id": batch_id, "stage1_session_id": batch.get("stage1_session_id"),
                "stage2_session_id": batch.get("stage2_session_id")}
