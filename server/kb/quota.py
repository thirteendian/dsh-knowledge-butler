"""磁盘占用统计与清理（plan §3.4）。

`usage(store)` 按 CATEGORIES 统计仓库占用；`prune()` 只清可再生的中间产物：
先 trash（>14 天），再 OCR 页图与页中间产物。originals / sources / index
永远不删——这是仓库可重跑索引的底线。

catalogue 目录由 catalogue.py（另一路）生成，这里只统计，不动。
"""

import os
import time

# 相对 <store> 的类别路径；用于 GET /storage 的展示与文档。
CATEGORIES = {
    "originals": "originals",
    "sources": "sources",
    "notes": "notes",
    "progress": "progress",
    "catalogue": "catalogue",
    "index": "index.sqlite*",
    "ocr": ".kb-butler/ocr/",
    "trash": ".kb-butler/trash/",
}

# 回收站条目超过这个年龄才清（秒）。新版本删除是就地永久删除，不再产生
# 新条目；这一段只为清掉旧版本留下的 .kb-butler/trash/。
TRASH_MAX_AGE_S = 14 * 24 * 3600

# 这些目录/文件的路径段出现即拒绝删除（纵深防御，正常流程不会碰到）
_PROTECTED_SEGMENTS = ("originals", "sources")
_PROTECTED_NAMES = ("index.sqlite", "index.sqlite-wal", "index.sqlite-shm")


def _is_dir(path):
    return bool(path) and os.path.isdir(path)


def _walk_files(root):
    """遍历 root 下的普通文件，产出 (path, size)；不跟随符号链接目录。"""
    if not _is_dir(root):
        return
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        for name in filenames:
            full = os.path.join(dirpath, name)
            try:
                if not os.path.isfile(full):
                    continue
                yield full, os.path.getsize(full)
            except OSError:
                continue


def _tree_size(root):
    return sum(size for _path, size in _walk_files(root))


def _index_files(collection):
    """index.sqlite 本体 + -wal/-shm（SQLite 运行时写）。"""
    base = collection.index_path
    return [base + suffix for suffix in ("", "-wal", "-shm")]


def _ocr_roots(store):
    """OCR 产物可能落在仓库级或 collection 级 .kb-butler/ocr。"""
    roots = [os.path.join(store.butler_dir, "ocr")]
    for collection in store.collections():
        roots.append(os.path.join(collection.path, ".kb-butler", "ocr"))
    seen = set()
    out = []
    for root in roots:
        real = os.path.realpath(root)
        if real in seen:
            continue
        seen.add(real)
        out.append(root)
    return out


def usage(store):
    """返回各类别字节数，键永远齐全（不存在的目录记 0）。"""
    counts = {name: 0 for name in CATEGORIES}
    for collection in store.collections():
        counts["originals"] += _tree_size(os.path.join(collection.path, "originals"))
        counts["sources"] += _tree_size(collection.sources_dir)
        counts["notes"] += _tree_size(collection.notes_dir)
        counts["progress"] += _tree_size(collection.progress_dir)
        counts["catalogue"] += _tree_size(os.path.join(collection.path, "catalogue"))
        for path in _index_files(collection):
            try:
                if os.path.isfile(path):
                    counts["index"] += os.path.getsize(path)
            except OSError:
                continue
    counts["ocr"] = sum(_tree_size(root) for root in _ocr_roots(store))
    counts["trash"] = _tree_size(os.path.join(store.butler_dir, "trash"))
    counts["total"] = sum(
        value for name, value in counts.items()
        if name in CATEGORIES
    )
    return counts


# ---- prune ---------------------------------------------------------


def _delete_file(path, root, store_root, freed, dry_run=False, allow_protected=False):
    """删一个文件；只允许删 root 内、且不碰保护路径。

    ``allow_protected=True`` 只给回收站用：被删资料库的整目录进了 trash 之后，
    里面照样有 ``originals/`` 与 ``index.sqlite``，按保护规则会一个字节都清不掉，
    回收站就成了只进不出。live 目录仍然由这套保护兜住。
    """
    real_root = os.path.realpath(root)
    real = os.path.realpath(path)
    try:
        if os.path.commonpath([real_root, real]) != real_root:
            return 0
    except ValueError:
        return 0
    if real == real_root:
        return 0
    parts = os.path.relpath(real, os.path.realpath(store_root)).split(os.sep)
    if not allow_protected:
        if any(part in _PROTECTED_SEGMENTS for part in parts):
            return 0
        if os.path.basename(real) in _PROTECTED_NAMES:
            return 0
    if not os.path.isfile(real):
        return 0
    try:
        size = os.path.getsize(real)
        if not dry_run:
            os.unlink(real)
    except OSError:
        return 0
    freed[0] += size
    return size


def _trim_empty_dirs(root):
    """自底向上删空目录，不删 root 自身。"""
    if not _is_dir(root):
        return
    for dirpath, dirnames, filenames in os.walk(root, topdown=False):
        if os.path.realpath(dirpath) == os.path.realpath(root):
            continue
        try:
            if not os.listdir(dirpath):
                os.rmdir(dirpath)
        except OSError:
            continue


def _wanted(total, max_bytes):
    """按预算判断是否还要继续删。"""
    if max_bytes is None:
        return True
    return total > int(max_bytes)


def prune(store, keep_ocr=False, max_bytes=None, dry_run=False, empty_trash=False):
    """按固定顺序清理；返回 {freed_bytes, removed:[相对 store 的路径]}。

    顺序：旧回收站（>14 天）→ OCR 页图 images/ → OCR 页中间产物 pages/*.json.gz。
    keep_ocr=True 时只清 trash。max_bytes 给了就删到 total<=max_bytes 为止。
    empty_trash=True 时不再等 TTL，旧回收站里的条目当场清空（界面上要二次确认）。

    自 P24 起删除资料/资料库都是就地永久删除，不再往回收站里放东西；trash 这一
    类只为清理旧版本遗留目录而保留。
    绝不删除 originals / sources / index。
    """
    if os.path.realpath(store.path) == os.sep:
        raise ValueError("拒绝在根目录上执行清理")
    total = usage(store)["total"]
    freed = [0]
    removed = []
    if not _wanted(total, max_bytes):
        return {"freed_bytes": 0, "removed": [], "dry_run": bool(dry_run)}

    def _remove(path, root, allow_protected=False):
        size = _delete_file(
            path,
            root,
            store.path,
            freed,
            dry_run=dry_run,
            allow_protected=allow_protected,
        )
        if size:
            removed.append(os.path.relpath(path, store.path))
            return size
        return 0

    # 1) trash：只清超过 14 天的条目。顶层条目可能是单文件，也可能是整个被删
    #    的资料库目录；TTL 一律看顶层条目的 mtime（删除时由 service 写成删除
    #    时刻），不能看目录内部文件的旧 mtime，否则旧书一进回收站就被清掉。
    trash_root = os.path.join(store.butler_dir, "trash")
    if _is_dir(trash_root):
        deadline = time.time() - TRASH_MAX_AGE_S
        victims = []
        try:
            entries = [
                os.path.join(trash_root, name) for name in os.listdir(trash_root)
            ]
        except OSError:
            entries = []
        for path in entries:
            if empty_trash:
                # 手动「清空回收站」：跳过 TTL，删掉的资料不再可恢复。
                victims.append(path)
                continue
            try:
                if os.path.getmtime(path) < deadline:
                    victims.append(path)
            except OSError:
                continue
        victims.sort()
        for path in victims:
            if not _wanted(total, max_bytes):
                break
            if os.path.isdir(path) and not os.path.islink(path):
                for full, _size in _walk_files(path):
                    if not _wanted(total, max_bytes):
                        break
                    size = _delete_file(
                        full,
                        trash_root,
                        store.path,
                        freed,
                        dry_run=dry_run,
                        allow_protected=True,
                    )
                    if size:
                        total -= size
                        removed.append(os.path.relpath(full, store.path))
                if not dry_run:
                    _trim_empty_dirs(path)
                    try:
                        os.rmdir(path)
                    except OSError:
                        pass
            else:
                total -= _remove(path, trash_root, allow_protected=True)
        if not dry_run:
            _trim_empty_dirs(trash_root)

    # 2) 嵌入缓存：按年龄/行数上限清理（不动 vec，见 db.embed_cache_prune）
    for collection in store.collections():
        try:
            collection.db.embed_cache_prune(dry_run=dry_run)
        except Exception:  # noqa: BLE001 - 清缓存失败不该挡住空间回收
            continue

    # 3) OCR 页图、4) OCR 页中间产物
    if not keep_ocr:
        for root in _ocr_roots(store):
            # 先图片（大），后 pages/*.json.gz；md/json/manifest 留着
            images = []
            pages = []
            for path, size in _walk_files(root):
                rel = os.path.relpath(path, root)
                parts = rel.split(os.sep)
                if "images" in parts[:-1]:
                    images.append((-size, path))
                elif len(parts) >= 2 and parts[-2] == "pages" \
                        and parts[-1].endswith(".json.gz"):
                    pages.append((-size, path))
            for _neg, path in sorted(images) + sorted(pages):
                if not _wanted(total, max_bytes):
                    break
                total -= _remove(path, root)
            if not dry_run:
                _trim_empty_dirs(root)

    return {"freed_bytes": freed[0], "removed": removed, "dry_run": bool(dry_run)}
