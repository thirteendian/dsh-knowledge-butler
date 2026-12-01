"""摄入：原始文件 → sources/、PDF 抽取 → extracted/、切块 → FTS/trigram/向量。

单写者原则：只有 daemon 调这里的函数写 SQLite 与仓库文件；每个 collection 一把锁由
调用方（service）持有，这里只做事务内的原子更新。
"""

import json
import os

from . import chunking, frontmatter, util
from .embed import pack_vector, unpack_vector
from .errors import (
    bad_request,
    internal,
    not_found,
    too_large,
    unsupported_type,
)

SUPPORTED_EXT = {
    ".md": "md",
    ".markdown": "md",
    ".txt": "txt",
    ".pdf": "pdf",
}
MAX_UPLOAD_BYTES = 200 * 1024 * 1024

# 向量写入的批次大小：必须与 embed.BATCH_SIZE 保持一致，这样「取一批 → 写一批」
# 才能在进程被杀时保住已完成的部分（否则一次进程中断会丢掉全部已算向量）。
VEC_BATCH = 16


def _noop_progress(*args, **kwargs):
    return None


class _Progress:
    def __init__(self, handle=None):
        self._handle = handle

    def update(self, *args, **kwargs):
        if self._handle is None:
            return
        try:
            self._handle.update(*args, **kwargs)
        except Exception:
            pass


class _ChunkProgress:
    """跨文件累计的「块」进度。

    重建/补算的粒度是块：一个 132 页的书也有几千块，只报「0 / 1 个资料库」
    或「3 / 41 个文件」都看不出还在不在动。这里把每批 embedding 的块数
    累加起来上报，total 是开始时算好的总块数。
    """

    def __init__(self, handle=None, total=0, message="计算向量"):
        self._progress = _Progress(handle)
        self.total = max(0, int(total or 0))
        self.done = 0
        self.message = message

    def label(self, message):
        """换一句舞台说明（下一批回调时生效）。"""
        self.message = message
        return self

    def add(self, n):
        step = int(n or 0)
        if step <= 0:
            return
        self.done += step
        self._progress.update(
            progress=self.done,
            total=max(self.total, self.done),
            message=self.message,
        )

    def flush(self, message=None):
        self._progress.update(
            progress=self.done,
            total=max(self.total, self.done),
            message=message or self.message,
        )


def _decode(data):
    return data.decode("utf-8-sig", "replace")


def _safe_filename(filename):
    name = (filename or "").strip()
    if "\x00" in name:
        raise bad_request("文件名含非法字符")
    # 客户端可能带目录，只取最后一段
    name = name.replace("\\", "/").rsplit("/", 1)[-1].strip()
    if not name or name in (".", ".."):
        raise bad_request("缺少有效的文件名（x-kb-filename）")
    return name


def _derive_title(text, fallback):
    head = (text or "")[:6000]
    if head.startswith("---"):
        try:
            block, _ = frontmatter.split(head)
            meta = frontmatter.parse_block(block)
            title = meta.get("title")
            if isinstance(title, str) and title.strip():
                return title.strip()[:200]
        except ValueError:
            pass
    nodes = chunking.outline_nodes(head)
    for node in nodes:
        if node["level"] <= 2 and node["title"].strip():
            return node["title"].strip()[:200]
    for line in head.splitlines():
        stripped = line.strip()
        if not stripped or chunking.PAGE_RE.match(stripped):
            continue
        return stripped[:120]
    return fallback


def extract_pdf(data):
    """返回 (markdown 文本, 页数, 是否有文本层)。"""
    try:
        import fitz  # PyMuPDF：系统已装，惰性导入避免拖慢启动
    except ImportError:
        raise internal(
            "服务器缺少 PyMuPDF（fitz），无法处理 PDF",
            {"hint": "安装 PyMuPDF 或改用 md/txt"},
        )
    try:
        document = fitz.open(stream=data, filetype="pdf")
    except Exception as exc:  # noqa: BLE001
        raise bad_request("PDF 无法解析", {"error": str(exc)[:300]})
    try:
        total = document.page_count
        parts = []
        for index in range(total):
            try:
                text = document.load_page(index).get_text("text") or ""
            except Exception:
                text = ""
            text = text.strip()
            if text:
                parts.append("〔p.%d〕\n%s" % (index + 1, text))
    finally:
        try:
            document.close()
        except Exception:
            pass
    if not parts:
        return "", total, False
    return "\n\n".join(parts) + "\n", total, True


def pdf_layer_scan(source, limit=60):
    """判断这份 PDF 是不是「整页扫描图 + 叠上去的 OCR 文本层」。

    JSTOR 之类的扫描本会把每一页做成一张整页位图，再把当年那次 OCR 的结果
    作为不可见文字压在上面。这类文本层能抽出几万字，却不等于正文可信：
    词序错乱、重复字、断词都很常见（见 Serebrennikov 那本的 p.2）。
    所以「抽得出文本」和「文本可不可信」要分开判：这里只回答结构问题——
    这 PDF 的正文是排版出来的真文本，还是扫描页的 OCR 叠层。
    """
    try:
        import fitz
    except ImportError:
        return {"scan": False, "checked": 0, "pages": 0, "reason": "no-pymupdf"}
    opened_by_path = isinstance(source, str)
    try:
        document = (
            fitz.open(source) if opened_by_path
            else fitz.open(stream=source, filetype="pdf")
        )
    except Exception:  # noqa: BLE001
        return {"scan": False, "checked": 0, "pages": 0, "reason": "unreadable"}
    try:
        total = document.page_count
        checked = max(0, min(total, int(limit or 0)))
        image_pages = 0
        text_pages = 0
        for index in range(checked):
            try:
                page = document.load_page(index)
            except Exception:  # noqa: BLE001
                continue
            area = abs(float(page.rect.width) * float(page.rect.height)) or 1.0
            covered = 0.0
            try:
                for image in page.get_images(full=True):
                    for rect in page.get_image_rects(image[0]):
                        covered = max(
                            covered,
                            abs(float(rect.width) * float(rect.height)) / area,
                        )
            except Exception:  # noqa: BLE001
                covered = 0.0
            if covered > 0.5:
                image_pages += 1
            try:
                if (page.get_text("text") or "").strip():
                    text_pages += 1
            except Exception:  # noqa: BLE001
                pass
    finally:
        try:
            document.close()
        except Exception:  # noqa: BLE001
            pass
    if not checked:
        return {"scan": False, "checked": 0, "pages": total}
    image_ratio = image_pages / checked
    # 过半页面是整页图、且这些页里也有文本 → 扫描件 + OCR 叠层。
    scan = image_ratio >= 0.5 and text_pages >= max(1, checked // 2)
    return {
        "scan": bool(scan),
        "pages": total,
        "checked": checked,
        "image_pages": image_pages,
        "text_pages": text_pages,
        "image_ratio": round(image_ratio, 3),
    }


def _source_slug(collection, stem, ext):
    base = util.slugify(stem, fallback="source", max_len=64)

    def exists(candidate):
        for suffix in (ext, ".md"):
            if os.path.exists(os.path.join(collection.sources_dir, candidate + suffix)):
                return True
            if os.path.exists(
                os.path.join(collection.extracted_dir, candidate + suffix)
            ):
                return True
        with collection.db.connection() as conn:
            row = conn.execute(
                "SELECT 1 FROM doc WHERE kind='source' AND slug=? LIMIT 1",
                (candidate,),
            ).fetchone()
        return row is not None

    return util.unique_name(base, exists)


def _insert_doc_row(
    collection,
    doc_id,
    slug,
    title,
    rel_path,
    source_path,
    fmt,
    sha,
    chars,
    pages,
    status,
    meta,
    conn=None,
):
    now = util.now_iso()
    if conn is not None:
        _insert_doc_row_conn(collection, conn, doc_id, slug, title, rel_path,
                             source_path, fmt, sha, chars, pages, status, meta, now)
        return now
    with collection.db.tx() as own:
        _insert_doc_row_conn(collection, own, doc_id, slug, title, rel_path,
                             source_path, fmt, sha, chars, pages, status, meta, now)
    return now


def _insert_doc_row_conn(collection, conn, doc_id, slug, title, rel_path,
                         source_path, fmt, sha, chars, pages, status, meta, now):
    conn.execute(
        "INSERT INTO doc(doc_id, kind, slug, title, rel_path, source_path,"
        " format, sha256, chars, pages, status, line_id, note_type,"
        " tags_json, meta_json, created_at, updated_at)"
        " VALUES(?, 'source', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, '[]', ?, ?, ?)",
        (
            doc_id,
            slug,
            title,
            rel_path,
            source_path,
            fmt,
            sha,
            chars,
            pages,
            status,
            util.json_dumps(meta or {}),
            now,
            now,
        ),
    )


def _replace_chunks(collection, doc_id, chunks, conn=None):
    if conn is not None:
        conn.execute("DELETE FROM chunk WHERE doc_id=?", (doc_id,))
        collection.db.insert_chunks(doc_id, chunks, conn)
        return
    with collection.db.tx() as own:
        own.execute("DELETE FROM chunk WHERE doc_id=?", (doc_id,))
        collection.db.insert_chunks(doc_id, chunks, own)


def _set_index_meta(collection):
    emb = collection.embedding or {}
    with collection.db.tx() as conn:
        collection.db._meta_set(conn, "embed_model", emb.get("model") or "")
        collection.db._meta_set(conn, "dim", str(emb.get("dim") or ""))
        collection.db._meta_set(conn, "stale", "0")
        collection.db._meta_set(conn, "stale_reason", "")
        collection.db._meta_set(conn, "last_indexed_at", util.now_iso())


def _mark_stale(collection, reason):
    """Collection 与 GlobalNotes 的轻量 target 都能使用的 stale 标记。"""
    try:
        marker = getattr(collection, "mark_stale", None)
        if callable(marker):
            marker(reason)
            return
        with collection.db.tx() as conn:
            collection.db._meta_set(conn, "stale", "1")
            collection.db._meta_set(conn, "stale_reason", reason)
    except Exception:
        # 检索仍会根据实际 vec 覆盖率报告 partial；stale 标记尽力而为。
        pass


def embed_chunks(collection, doc_id, provider, handle=None, chunk_progress=None):
    """为 doc 的 chunk 计算向量；失败只返回 False，不阻断 FTS 可用。

    分批「取一批 → 写一批」，并把算过的文本记进 embed_cache：
    - 进程中途被杀，已写入的向量留在库里，下次补算只补缺的；
    - 重跑同样的文本直接命中缓存，不重复消耗 embedding 配额。
    """
    if provider is None or not provider.has_key:
        return False
    rows = collection.db.chunks_for_doc(doc_id)
    if not rows:
        return True
    emb = collection.embedding or {}
    model = emb.get("model") or "BAAI/bge-m3"
    dim = int(emb.get("dim") or 1024)
    base_url = emb.get("base_url")
    if chunk_progress is None:
        _Progress(handle).update(message="计算向量")
    try:
        with collection.db.tx() as conn:
            conn.execute(
                "DELETE FROM vec WHERE chunk_id IN"
                " (SELECT id FROM chunk WHERE doc_id=?)",
                (doc_id,),
            )
    except Exception:
        _mark_stale(collection, "embedding_failed")
        return False

    stored = 0
    for offset in range(0, len(rows), VEC_BATCH):
        batch = rows[offset : offset + VEC_BATCH]
        hashes = [util.sha256_text(row["text"]) for row in batch]
        vectors = [None] * len(batch)
        missing = []
        for index, text_hash in enumerate(hashes):
            blob = collection.db.embed_cache_get(model, text_hash)
            if blob is None:
                missing.append(index)
                continue
            try:
                cached = unpack_vector(blob, dim)
            except Exception:
                missing.append(index)
                continue
            if len(cached) != dim:
                missing.append(index)
                continue
            vectors[index] = cached

        if missing:
            try:
                fresh = provider.embed(
                    [batch[i]["text"] for i in missing],
                    model=model,
                    base_url=base_url,
                )
            except Exception:
                _mark_stale(collection, "embedding_failed")
                return False
            if len(fresh) != len(missing):
                _mark_stale(collection, "embedding_failed")
                return False
            for slot, index in enumerate(missing):
                vectors[index] = fresh[slot]

        try:
            with collection.db.tx() as conn:
                for row, text_hash, vector in zip(batch, hashes, vectors):
                    if not vector or len(vector) != dim:
                        # 维度对不上就不写脏数据；一个都没写进去要让上层算失败，
                        # 否则「补算成功但 vec 还是空」会被误报成完成。
                        continue
                    blob = pack_vector(vector)
                    # 带上 model：换 embedding 模型后能判定「这些向量是旧模型算的」。
                    collection.db.put_vec(row["id"], dim, blob, conn, model=model)
                    collection.db.embed_cache_put(model, text_hash, dim, blob, conn)
                    stored += 1
        except Exception:
            _mark_stale(collection, "embedding_failed")
            return False
        if chunk_progress is not None:
            try:
                chunk_progress.add(len(batch))
            except Exception:
                pass
    complete = stored == len(rows)
    if not complete:
        _mark_stale(collection, "embedding_failed")
    return complete


def ingest_upload(collection, filename, data, handle=None, provider=None):
    """同步摄入一个上传文件；返回结果 dict（duplicate_of 表示重复）。"""
    progress = _Progress(handle)
    name = _safe_filename(filename)
    ext = os.path.splitext(name)[1].lower()
    fmt = SUPPORTED_EXT.get(ext)
    if fmt is None:
        raise unsupported_type(
            "不支持的文件类型",
            {"filename": name, "supported": sorted(SUPPORTED_EXT)},
        )
    if not isinstance(data, (bytes, bytearray)) or not data:
        raise bad_request("文件内容为空")
    data = bytes(data)
    if len(data) > MAX_UPLOAD_BYTES:
        raise too_large(
            "文件超过 200MB 上限",
            {"size": len(data), "max": MAX_UPLOAD_BYTES},
        )

    sha = util.sha256_bytes(data)
    existing = collection.db.doc_by_sha(sha, kind="source")
    if existing is not None:
        progress.update(progress=1, total=1, message="重复文件，已跳过")
        return {
            "doc_id": existing["doc_id"],
            "slug": existing["slug"],
            "title": existing["title"],
            "status": "duplicate",
            "duplicate_of": existing["doc_id"],
            "chars": existing.get("chars") or 0,
            "pages": existing.get("pages") or 0,
        }

    stem = os.path.splitext(name)[0]
    slug = _source_slug(collection, stem, ext)
    util.ensure_dir(collection.sources_dir, 0o700)
    util.ensure_dir(collection.extracted_dir, 0o700)
    pdf_info = None
    layer_info = None  # 只有 PDF 才做文本层结构判定
    if fmt == "pdf":
        # PDF 原件进 originals/（sources/ 只放 md）：面板要靠它按页出图、
        # 阅读器要按 HTTP Range 流式读整本，两条路都复用它。
        from . import pdflink

        progress.update(progress=1, total=4, message="保存 PDF 原件")
        kept = pdflink.ingest_pdf(collection, name, data)
        original_rel = kept["rel_path"]
        original_path = util.safe_join(collection.path, original_rel)
        pdf_info = kept.get("pdf") or {}
        # 原件位置必须写进 meta.pdf 本身：doc.rel_path 之后会被 OCR / 重新抽取改写成
        # extracted/*.md，只靠 doc.rel_path 兜底的话，那之后这份书就"没有 PDF"了
        # （阅读器跳页失效，删资料时原件也不会跟着进回收站）。
        pdf_info["rel_path"] = original_rel
    else:
        original_rel = "sources/%s%s" % (slug, ext)
        original_path = util.safe_join(collection.path, original_rel)
        progress.update(progress=1, total=4, message="保存原件")
        util.atomic_write_bytes(original_path, data, mode=0o600, backup=True)

    extracted_rel = None
    if fmt == "pdf":
        progress.update(progress=2, total=4, message="抽取 PDF 文本")
        text, page_count, has_text = extract_pdf(data)
        # 「抽得出文本」不等于「文本可信」：扫描件自带的是当年那次 OCR 的叠层，
        # 记下结构判定，列表和检索提示才知道该不该催用户重 OCR。
        layer_info = pdf_layer_scan(data) if has_text else None
        if has_text:
            extracted_rel = "extracted/%s.md" % slug
            extracted_path = util.safe_join(collection.path, extracted_rel)
            util.atomic_write_text(
                extracted_path,
                chunking.normalize_page_markers(text),
                mode=0o600,
                backup=True,
            )
        title = _derive_title("", stem)
    else:
        progress.update(progress=2, total=4, message="解析文本")
        text = _decode(data)
        page_count = chunking.page_span_totals(chunking.extract_pages(text))
        title = _derive_title(text, stem)

    doc_id = util.new_id("d", 10)
    meta = {"original_name": name}
    if pdf_info:
        # 页码换算（书页 ↔ PDF 页、跨页扫描）由 pdflink 读这里的字段
        meta["pdf"] = pdf_info
        if not page_count and pdf_info.get("pages"):
            page_count = int(pdf_info["pages"])
    if extracted_rel:
        meta["extracted"] = extracted_rel
    if layer_info:
        meta["text_layer"] = layer_info
    if fmt == "pdf" and not text:
        _insert_doc_row(
            collection,
            doc_id,
            slug,
            title,
            original_rel,
            original_path,
            fmt,
            sha,
            0,
            page_count,
            "needs_ocr",
            meta,
        )
        progress.update(progress=4, total=4, message="PDF 无文本层，需 OCR")
        collection.store.audit(
            {
                "tool": "ingest.upload",
                "collection": collection.collection_id,
                "target": original_rel,
                "result": "needs_ocr",
            }
        )
        return {
            "doc_id": doc_id,
            "slug": slug,
            "title": title,
            "status": "needs_ocr",
            "chars": 0,
            "pages": page_count,
            "chunks": 0,
        }

    progress.update(progress=3, total=4, message="切块并建立索引")
    parsed = chunking.build_source_chunks(text)
    if not parsed["chunks"]:
        # 文件全是空白/不可读文本：不留下无索引的空 doc
        try:
            os.unlink(original_path)
        except OSError:
            pass
        raise bad_request(
            "文件没有可索引的文本",
            {"filename": name, "chars": parsed["chars"]},
        )
    status = "done"
    # doc 行与 chunk 必须一起提交：否则中途失败会留下「有资料、没索引」的
    # 半成品，重传同一文件又会被 sha 去重挡住。
    with collection.db.tx() as conn:
        now = _insert_doc_row(
            collection,
            doc_id,
            slug,
            title,
            original_rel,
            original_path,
            fmt,
            sha,
            parsed["chars"] if status == "done" else 0,
            page_count or parsed["pages"],
            status,
            meta,
            conn=conn,
        )
        _replace_chunks(collection, doc_id, parsed["chunks"], conn=conn)
    _set_index_meta(collection)
    progress.update(progress=4, total=4, message="计算向量")
    embedded = embed_chunks(collection, doc_id, provider, handle)
    embedding_failed = not embedded and provider is not None and provider.has_key
    if embedding_failed:
        collection.mark_stale("embedding_failed")
    progress.update(
        progress=4,
        total=4,
        message="完成" if status == "done" else "未生成索引",
    )
    collection.store.audit(
        {
            "tool": "ingest.upload",
            "collection": collection.collection_id,
            "target": original_rel,
            "doc_id": doc_id,
            "status": status,
            "result": "partial" if embedding_failed else "ok",
            "embedded": bool(embedded),
        }
    )
    return {
        "doc_id": doc_id,
        "slug": slug,
        "title": title,
        "status": status,
        # status 说的是「这篇资料索引到什么程度」，result 说的是「这次请求
        # 整体算不算成功」：向量没算完时 result=partial，调用方不该只看
        # status=done 就当成功了。
        "result": "partial" if embedding_failed else "ok",
        "chars": parsed["chars"] if status == "done" else 0,
        "pages": page_count or parsed["pages"],
        "chunks": len(parsed["chunks"]),
        "embedded": bool(embedded),
        "updated_at": now,
    }


def _read_source_text(collection, doc):
    """按 doc 记录重新读取正文（用于重建索引 / 查看正文）。"""
    rel_path = doc.get("rel_path") or ""
    path = util.safe_join(collection.path, rel_path)
    if not os.path.isfile(path):
        raise not_found(
            "原件文件不存在",
            {"doc_id": doc.get("doc_id"), "path": rel_path},
        )
    if doc.get("format") == "pdf":
        text, page_count, has_text = extract_pdf(_read_bytes(path))
        if not has_text:
            return "", page_count, False
        return text, page_count, True
    data = _read_bytes(path)
    return _decode(data), 0, True


def _read_bytes(path):
    with open(path, "rb") as fh:
        return fh.read()


def source_body(collection, doc):
    """GET /docs 用：返回可读正文（PDF 优先读 extracted/<slug>.md）。"""
    if doc.get("kind") == "note":
        rel_path = doc.get("rel_path") or ("notes/%s.md" % doc.get("slug"))
        path = util.safe_join(collection.path, rel_path)
        meta, body, _raw, error = _read_note_text(path)
        return body, error
    meta = _doc_meta(doc)
    extracted = meta.get("extracted")
    if extracted:
        path = util.safe_join(collection.path, extracted)
        if os.path.isfile(path):
            return chunking.normalize_page_markers(util.read_text(path)), None
    text, _pages, has_text = _read_source_text(collection, doc)
    if not has_text:
        return "", "PDF 无文本层"
    return text, None


def _doc_meta(doc):
    raw = doc.get("meta_json") or "{}"
    try:
        value = json.loads(raw)
        return value if isinstance(value, dict) else {}
    except ValueError:
        return {}


def _read_note_text(path):
    raw = util.read_text(path)
    try:
        meta, body, _ = frontmatter.parse(raw)
        return meta, body, raw, None
    except ValueError as exc:
        return {}, raw, raw, str(exc)


def apply_extracted(collection, doc_id, text, provider=None, extra_meta=None):
    """把 OCR 组稿出来的正文写回资料：落 extracted/、重建块、按需补向量。

    OCR 跑完不等于「能搜」，必须把 md 挂回 doc 并重新切块；向量没 key 就留空，
    之后面板上的「补算向量」会补上。
    """
    doc = collection.db.doc(doc_id)
    if doc is None:
        raise not_found("资料不存在", {"doc_id": doc_id})
    slug = doc.get("slug") or doc_id
    rel = "extracted/%s.md" % slug
    path = util.safe_join(collection.path, rel)
    util.ensure_dir(collection.extracted_dir, 0o700)
    body = chunking.normalize_page_markers(text)
    parsed = chunking.build_source_chunks(body)
    meta = {}
    try:
        meta = json.loads(doc.get("meta_json") or "{}")
    except (TypeError, ValueError):
        meta = {}
    if not isinstance(meta, dict):
        meta = {}
    meta["extracted"] = rel
    if extra_meta:
        meta.update(extra_meta)
    now = util.now_iso()
    old_bytes = None
    had_old = os.path.exists(path)
    if had_old:
        with open(path, "rb") as fh:
            old_bytes = fh.read()
    try:
        util.atomic_write_text(path, body, mode=0o600, backup=True)
        # 正文文件、doc 行、chunk 必须同一事务/同一失败边界：DB 失败时把
        # 旧正文恢复，避免「文件已换、索引没换」的半成品。
        with collection.db.tx() as conn:
            conn.execute(
                "UPDATE doc SET format=?, rel_path=?, source_path=?, chars=?, pages=?, status=?,"
                " meta_json=?, updated_at=? WHERE doc_id=?",
                (
                    # OCR 之后正文就是这份 md：格式改成 md，和另外 41 本书一样，
                    # 原件仍在 originals/ 里供核对（点引用直接跳到 PDF 那一页）。
                    "md",
                    rel,
                    path,
                    parsed["chars"],
                    chunking.page_span_totals(chunking.extract_pages(body)),
                    "done" if parsed["chunks"] else "error",
                    util.json_dumps(meta),
                    now,
                    doc_id,
                ),
            )
            _replace_chunks(collection, doc_id, parsed["chunks"], conn=conn)
    except BaseException:
        try:
            if old_bytes is not None:
                util.atomic_write_bytes(path, old_bytes, mode=0o600)
            elif not had_old:
                os.unlink(path)
        except OSError:
            pass
        raise
    _set_index_meta(collection)
    embedded = embed_chunks(collection, doc_id, provider) if provider is not None else False
    return {
        "doc_id": doc_id,
        "rel_path": rel,
        "chars": parsed["chars"],
        "chunks": len(parsed["chunks"]),
        "embedded": bool(embedded),
    }


CATALOGUE_SLUG = "catalogue"


def index_catalogue(collection, provider=None):
    """把 catalogue/00_INDEX.md 注册成一篇可检索的资料。

    用户要的是「总索引自己也能被搜到」：问「哪本书讲七音」时，索引本身就是
    最好的答案入口。它按普通 md 切块，正文改动后（重建 catalogue）覆盖重建。
    """
    path = util.safe_join(collection.path, os.path.join("catalogue", "00_INDEX.md"))
    if not os.path.isfile(path):
        return None
    text = _read_bytes(path).decode("utf-8", "replace")
    parsed = chunking.build_source_chunks(text)
    if not parsed["chunks"]:
        return None
    sha = util.sha256_bytes(text.encode("utf-8"))
    title = "资料总索引"
    rel_path = "catalogue/00_INDEX.md"
    existing = collection.db.doc_by_slug(CATALOGUE_SLUG)
    now = util.now_iso()
    if existing is None:
        doc_id = util.new_id("d", 10)
        _insert_doc_row(
            collection,
            doc_id,
            CATALOGUE_SLUG,
            title,
            rel_path,
            path,
            "md",
            sha,
            parsed["chars"],
            0,
            "done",
            {"generated": "catalogue"},
        )
    else:
        doc_id = existing["doc_id"]
        with collection.db.tx() as conn:
            conn.execute(
                "UPDATE doc SET title=?, rel_path=?, source_path=?, sha256=?,"
                " chars=?, status='done', meta_json=?, updated_at=? WHERE doc_id=?",
                (
                    title,
                    rel_path,
                    path,
                    sha,
                    parsed["chars"],
                    util.json_dumps({"generated": "catalogue"}),
                    now,
                    doc_id,
                ),
            )
    _replace_chunks(collection, doc_id, parsed["chunks"])
    _set_index_meta(collection)
    return {"doc_id": doc_id, "slug": CATALOGUE_SLUG, "chunks": len(parsed["chunks"])}


def reindex_collection(
    collection, provider=None, handle=None, include_notes=True, doc_keys=None
):
    """重建 collection 的索引（不移动/不复制原件）。

    doc_keys 给定时只重建列出的资料（doc_id 或 slug）；用于修补个别书的
    页标/切块，避免整库重扫。未给定时保持原来的整库行为。
    """
    progress = _Progress(handle)
    docs = collection.db.list_docs()
    if doc_keys:
        wanted = {str(key).strip() for key in doc_keys if str(key).strip()}
        docs = [
            doc
            for doc in docs
            if doc.get("doc_id") in wanted or doc.get("slug") in wanted
        ]
        if not docs:
            raise bad_request("没有匹配的资料", {"docs": sorted(wanted)})
    total = len(docs)
    # 进度按「块」算：先拿旧块数当分母（切块是确定性的，新块数几乎一样）。
    before_counts = collection.db.chunk_counts()
    if doc_keys:
        selected = {doc.get("doc_id") for doc in docs}
        before_counts = {
            doc_id: count
            for doc_id, count in before_counts.items()
            if doc_id in selected
        }
    total_chunks = sum(before_counts.values())
    chunk_progress = _ChunkProgress(handle, total_chunks, "重建索引")
    if total_chunks > 0:
        chunk_progress.flush("开始重建索引（共 %d 块 / %d 篇）" % (total_chunks, total))
    else:
        progress.update(progress=0, total=total, message="开始重建索引")
    rebuilt = 0
    failed = 0
    vector_failed = 0
    for index, doc in enumerate(docs, start=1):
        label = "重建 %s（%d/%d 篇）" % (doc.get("slug"), index, total)
        if total_chunks > 0:
            chunk_progress.label(label).flush()
        else:
            progress.update(progress=index - 1, message=label)
        try:
            if doc.get("kind") == "note":
                if not include_notes:
                    continue
                rel_path = doc.get("rel_path") or ("notes/%s.md" % doc.get("slug"))
                path = util.safe_join(collection.path, rel_path)
                if not os.path.isfile(path):
                    _mark_doc_status(collection, doc["doc_id"], "failed")
                    failed += 1
                    continue
                meta, body, _raw, error = _read_note_text(path)
                from . import notes as notes_mod

                note_row = collection.db.note_row(doc["doc_id"]) or {}
                notes_mod._index_note(
                    collection,
                    doc["doc_id"],
                    doc["slug"],
                    meta.get("title") or doc["title"],
                    body if not error else "",
                    rel_path,
                    meta.get("line") if isinstance(meta.get("line"), str) else None,
                    meta.get("type") or doc.get("note_type"),
                    util.coerce_str_list(meta.get("tags")),
                    util.int_or(meta.get("rev"), note_row.get("rev") or 1),
                    meta.get("created") or doc.get("created_at"),
                    meta.get("updated") or doc.get("updated_at"),
                    status="error" if error else "ok",
                    sources=util.coerce_str_list(meta.get("sources")),
                    index_error=error,
                    provider=provider,
                    handle=handle,
                )
                rebuilt += 1
                if total_chunks > 0:
                    chunk_progress.add(len(collection.db.chunks_for_doc(doc["doc_id"])))
                continue

            text, page_count, has_text = _read_source_text(collection, doc)
            parsed = chunking.build_source_chunks(text)
            if not parsed["chunks"]:
                status = "needs_ocr" if doc.get("format") == "pdf" else "failed"
            else:
                status = "done"
            with collection.db.tx() as conn:
                conn.execute(
                    "UPDATE doc SET chars=?, pages=?, status=?, updated_at=?"
                    " WHERE doc_id=?",
                    (
                        parsed["chars"] if status == "done" else 0,
                        page_count or parsed["pages"],
                        status,
                        util.now_iso(),
                        doc["doc_id"],
                    ),
                )
                conn.execute("DELETE FROM chunk WHERE doc_id=?", (doc["doc_id"],))
                collection.db.insert_chunks(doc["doc_id"], parsed["chunks"], conn)
            if parsed["chunks"]:
                embedded = embed_chunks(
                    collection,
                    doc["doc_id"],
                    provider,
                    handle,
                    chunk_progress if total_chunks > 0 else None,
                )
                if not embedded and provider is not None and provider.has_key:
                    vector_failed += 1
            elif total_chunks > 0:
                # 这一篇切不出块（比如 PDF 没有文本层），分母相应减掉。
                chunk_progress.total = max(
                    chunk_progress.done, chunk_progress.total - before_counts.get(doc["doc_id"], 0)
                )
            rebuilt += 1
        except Exception:
            failed += 1
            _mark_doc_status(collection, doc["doc_id"], "failed")
    emb = collection.embedding or {}
    embedding_enabled = provider is not None and provider.has_key
    vector_status = collection.db.vector_stats(
        current_model=emb.get("model"), expected_dim=emb.get("dim")
    )
    vector_incomplete = bool(
        embedding_enabled
        and vector_status.get("chunk_total", 0) > 0
        and vector_status.get("status") != "ok"
    )
    if failed or vector_incomplete:
        _mark_stale(
            collection, "reindex_failed" if failed else "embedding_failed"
        )
    else:
        _set_index_meta(collection)
    result_status = (
        "error"
        if total and not rebuilt and (failed or vector_incomplete)
        else "partial"
        if failed or vector_incomplete
        else "ok"
    )
    if total_chunks > 0:
        chunk_progress.flush("索引重建完成（%d 块）" % chunk_progress.done)
    else:
        progress.update(progress=total, total=total, message="索引重建完成")
    collection.store.audit(
        {
            "tool": "admin.reindex",
            "collection": collection.collection_id,
            "rebuilt": rebuilt,
            "failed": failed,
            "vector_failed": vector_failed,
            "vector_status": vector_status.get("status"),
            "result": result_status,
        }
    )
    _prune_embed_cache(collection)
    return {
        "docs": total,
        "rebuilt": rebuilt,
        "failed": failed,
        "vector_failed": vector_failed,
        "status": result_status,
        "vector_status": vector_status.get("status"),
    }


def _prune_embed_cache(collection):
    """重建后顺手清理旧嵌入缓存；失败不影响重建结果（P2-10）。"""
    try:
        collection.db.embed_cache_prune()
    except Exception:  # noqa: BLE001 - 缓存清理失败不该让 reindex 失败
        pass


def _mark_doc_status(collection, doc_id, status):
    try:
        with collection.db.tx() as conn:
            conn.execute(
                "UPDATE doc SET status=?, updated_at=? WHERE doc_id=?",
                (status, util.now_iso(), doc_id),
            )
    except Exception:
        pass


def backfill_vectors(collection, provider=None, handle=None):
    """只补向量：不重新切块、不重读 PDF，给「有 chunk 但没有 vec」的 doc 算一遍。

    关键词模式建起来的库（当时没有密钥）就是这种状态；配好密钥后用它补算，
    比整库重建快一个数量级。没有密钥时不是错误，只标记 skipped。
    """
    progress = _Progress(handle)
    if provider is None or not provider.has_key:
        return {
            "mode": "vectors",
            "docs": 0,
            "embedded": 0,
            "failed": 0,
            "skipped": "no_embedding",
        }
    emb = collection.embedding or {}
    expected_dim = int(emb.get("dim") or 0) or None
    missing = collection.db.docs_missing_vec(expected_dim=expected_dim)
    total = len(missing)
    total_chunks = sum(int(n or 0) for _doc_id, n in missing)
    chunk_progress = _ChunkProgress(handle, total_chunks, "补算向量")
    if total_chunks > 0:
        chunk_progress.flush("准备补算向量（%d 块 / %d 篇）" % (total_chunks, total))
    else:
        progress.update(progress=0, total=total, message="准备补算向量")
    embedded = 0
    failed = 0
    for index, (doc_id, _count) in enumerate(missing, start=1):
        label = "补向量 %d/%d 篇" % (index, total)
        if total_chunks > 0:
            chunk_progress.label(label).flush()
        else:
            progress.update(progress=index - 1, total=total, message=label)
        try:
            if embed_chunks(
                collection,
                doc_id,
                provider,
                handle,
                chunk_progress if total_chunks > 0 else None,
            ):
                embedded += 1
            else:
                failed += 1
        except Exception:
            failed += 1
    remaining = collection.db.docs_missing_vec(expected_dim=expected_dim)
    if remaining and not failed:
        failed = len(remaining)
    vector_status = collection.db.vector_stats(
        current_model=emb.get("model"), expected_dim=emb.get("dim")
    )
    complete = not remaining and (
        vector_status.get("chunk_total", 0) == 0
        or vector_status.get("status") == "ok"
    )
    if complete:
        # 即使这次没有任何要补的向量（total==0），也要把可能的 stale 标记
        # 清掉：report 说 ok，索引就必须真的是 fresh。
        _set_index_meta(collection)
    else:
        _mark_stale(collection, "embedding_failed")
    result_status = "error" if failed and not embedded else "partial" if not complete else "ok"
    if total_chunks > 0:
        chunk_progress.flush("向量补算完成（%d 块）" % chunk_progress.done)
    else:
        progress.update(progress=total, total=total, message="向量补算完成")
    collection.store.audit(
        {
            "tool": "admin.reindex",
            "mode": "vectors",
            "collection": collection.collection_id,
            "embedded": embedded,
            "failed": failed,
            "remaining": len(remaining),
            "vector_status": vector_status.get("status"),
            "result": result_status,
        }
    )
    _prune_embed_cache(collection)
    return {
        "mode": "vectors",
        "docs": total,
        "embedded": embedded,
        "failed": failed,
        "remaining": len(remaining),
        "status": result_status,
        "vector_status": vector_status.get("status"),
    }
