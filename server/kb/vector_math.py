"""向量批量打分：numpy 矩阵点积（numpy 不可用时由 search.py 退回旧实现）。

search.py 只经由 ``top_hits()`` 使用本模块：

- 一次取出全部 BLOB，``b"".join`` 后 ``np.frombuffer`` 成 (N, dim) 的
  float32 矩阵（零拷贝视图，矩阵本身持有 bytes 引用）；
- 矩阵按 ``(collection.path, dim, index.sqlite 与 -wal 的 mtime/大小)``
  做模块级 LRU 缓存，索引被别的进程重写（WAL mtime 变化）时自动失效；
- 查询向量 L2 归一化后 ``mat @ q``，用 ``np.argpartition`` 取 top limit，
  只对选中的 limit 行做最终排序，避免全量 argsort；
- 平局按 chunk_id 从大到小，和旧的纯 Python 实现保持一致。

任何异常（没有 numpy、维度不符、SQLite 出错）都原样向上抛，由
search.py 捕获后退回旧的逐行点积，绝不让一次检索 500。
"""

import os
import threading
import time
from collections import OrderedDict

try:  # numpy 是可选的：缺了也必须能检索
    import numpy as np
except Exception:  # noqa: BLE001 - ImportError / 平台问题都走降级
    np = None

_CACHE_MAX_ENTRIES = 6
_CACHE_MAX_BYTES = 256 * 1024 * 1024
_CACHE = OrderedDict()  # key -> (matrix, tuple(chunk_id))
_CACHE_BYTES = 0
_LOCK = threading.Lock()


def available():
    """numpy 是否可用（search.py 据此决定是否尝试加速路径）。"""
    return np is not None


def _index_path(collection):
    path = getattr(collection, "index_path", None)
    if not path:
        base = getattr(collection, "path", "") or ""
        path = os.path.join(base, "index.sqlite")
    return path


def _signature(collection, dim):
    """缓存键：库路径 + 维度 + 主库与 WAL 的 mtime/大小。

    SQLite 是 WAL 模式，新写入先落 -wal，重写/重建会改主库 mtime；
    两者一起看，补算向量之后下一次检索就能看到新矩阵。
    """
    path = _index_path(collection)
    key = [str(getattr(collection, "path", "") or path), path, int(dim)]
    for suffix in ("", "-wal"):
        try:
            stat = os.stat(path + suffix)
            key.append((stat.st_mtime_ns, stat.st_size))
        except OSError:
            key.append(None)
    return tuple(key)


def _load_matrix(collection, dim):
    """读全表 BLOB 拼成 (N, dim) float32 矩阵；没有可用行返回 (None, ())。"""
    rows = collection.db.vec_rows(dim=dim)
    width = dim * 4
    blobs = []
    chunk_ids = []
    for row in rows:
        chunk_id, blob = row[0], row[1]
        if not blob or len(blob) != width:
            # 长度对不上（旧库/损坏行）就跳过，不让整次检索失败
            continue
        blobs.append(blob)
        chunk_ids.append(int(chunk_id))
    if not chunk_ids:
        return None, ()
    data = b"".join(blobs)
    matrix = np.frombuffer(data, dtype="<f4")
    if matrix.size != len(chunk_ids) * dim:
        return None, ()
    return matrix.reshape(len(chunk_ids), dim), tuple(chunk_ids)


def _get_matrix(collection, dim, stats=None):
    key = _signature(collection, dim)
    with _LOCK:
        cached = _CACHE.get(key)
        if cached is not None:
            _CACHE.move_to_end(key)
            if stats is not None:
                stats["cache"] = "hit"
            return cached
    built = _load_matrix(collection, dim)
    with _LOCK:
        cached = _CACHE.get(key)
        if cached is not None:  # 另一个线程刚好建好了
            if stats is not None:
                stats["cache"] = "hit"
            return cached
        if built[0] is None:
            if stats is not None:
                stats["cache"] = "miss"
            return built
        global _CACHE_BYTES
        _CACHE[key] = built
        _CACHE_BYTES += built[0].nbytes
        while len(_CACHE) > _CACHE_MAX_ENTRIES or (
            _CACHE_BYTES > _CACHE_MAX_BYTES and len(_CACHE) > 1
        ):
            _old_key, old = _CACHE.popitem(last=False)
            _CACHE_BYTES -= old[0].nbytes
        if stats is not None:
            stats["cache"] = "miss"
        return built


def top_hits(
    collection,
    query_vector,
    dim,
    limit,
    stats=None,
    allowed_ids=None,
    with_scores=False,
):
    """返回 [(chunk_id, rank)]（rank 从 1 开始），按点积分数降序。

    ``allowed_ids``：只在给定 chunk_id 集合里取 Top-N。掩码在打分后、取
    Top-N 之前应用，所以不属于当前 scope 的高分行不会挤掉真正的候选；
    这正是「target / 学习线 / 笔记生命周期」过滤需要的语义。
    ``with_scores=True`` 时返回 ``[(chunk_id, rank, dot)]``，让调用方用原始
    相似度做阈值过滤，不必再回表重读 BLOB。
    """
    if np is None:
        raise RuntimeError("numpy 不可用")
    dim = int(dim)
    limit = max(1, int(limit))
    if dim <= 0 or len(query_vector) != dim:
        raise ValueError("查询向量与索引维度不一致")
    allowed = None
    if allowed_ids is not None:
        allowed = {int(chunk_id) for chunk_id in allowed_ids}
        if not allowed:
            if stats is not None:
                stats["rows"] = 0
            return []
    started = time.perf_counter()
    matrix, chunk_ids = _get_matrix(collection, dim, stats=stats)
    if matrix is None:
        if stats is not None:
            stats["rows"] = 0
        return []
    query = np.asarray(query_vector, dtype="<f4")
    norm = float(np.sqrt(np.dot(query, query)))
    if norm > 1e-12:
        query = query / norm
    scores = matrix @ query
    # 极端数据把 NaN/Inf 压到最差，argpartition 才有确定结果
    np.nan_to_num(scores, copy=False, nan=-np.inf, posinf=-np.inf, neginf=-np.inf)
    total = len(chunk_ids)
    if allowed is not None:
        positions = [
            position
            for position, chunk_id in enumerate(chunk_ids)
            if chunk_id in allowed
        ]
        if not positions:
            if stats is not None:
                stats["rows"] = 0
            return []
        if len(positions) != total:
            scores = scores[np.asarray(positions, dtype=np.intp)]
            chunk_ids = tuple(chunk_ids[position] for position in positions)
            total = len(chunk_ids)
    if total > limit:
        picked = np.argpartition(-scores, limit - 1)[:limit]
    else:
        picked = np.arange(total)
    order = sorted(
        picked.tolist(),
        key=lambda position: (-float(scores[position]), -chunk_ids[position]),
    )
    if stats is not None:
        stats["rows"] = total
        stats["dot_ms"] = round((time.perf_counter() - started) * 1000, 1)
    if with_scores:
        return [
            (chunk_ids[position], rank + 1, float(scores[position]))
            for rank, position in enumerate(order)
        ]
    return [(chunk_ids[position], rank + 1) for rank, position in enumerate(order)]
