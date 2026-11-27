"""每页结果缓存 + manifest（断点续跑的基础）。

目录布局（run_dir 由 Host 指定）::

    run_dir/
      pages/0001.json.gz      # 每页完整记录（text + lines）
      images/0001.png         # 仅抽页/失败页保留，成功页删除
      manifest.jsonl          # 追加式 (page, sha256, engine, params_hash, ...)

缓存键 = ``(pdf_sha256, page, plan_engine, params_hash)``。同一 plan 重跑时
逐页命中；PDF、引擎或参数变化都不会误命中（见 :meth:`PageCache.get`）。

写入用「临时文件 + fsync + os.replace」原子替换，避免进程中断留下半页 JSON。
"""

from __future__ import annotations

import gzip
import hashlib
import json
import os
import re
import tempfile
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Optional

PAGE_FILE_RE = re.compile(r"^(\d{4,6})\.json\.gz$")


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def sha256_file(path: str, chunk_size: int = 1024 * 1024) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(chunk_size)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def params_hash(params: Dict[str, Any]) -> str:
    """对参数字典做规范 JSON 后取 sha256 前 16 位。"""
    raw = json.dumps(params, sort_keys=True, ensure_ascii=False,
                     separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:16]


def atomic_write_bytes(path: str, data: bytes) -> None:
    directory = os.path.dirname(os.path.abspath(path))
    os.makedirs(directory, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".tmp-", dir=directory)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def atomic_write_text(path: str, text: str) -> None:
    atomic_write_bytes(path, text.encode("utf-8"))


def atomic_write_json(path: str, obj: Any, indent: int = 2) -> None:
    atomic_write_text(path, json.dumps(obj, ensure_ascii=False, indent=indent) + "\n")


def read_json(path: str, default: Any = None) -> Any:
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


class PageCache:
    """run_dir 下的每页缓存；无状态，可多次实例化。"""

    def __init__(self, run_dir: str):
        self.run_dir = os.path.abspath(run_dir)
        self.pages_dir = os.path.join(self.run_dir, "pages")
        self.images_dir = os.path.join(self.run_dir, "images")
        self.manifest_path = os.path.join(self.run_dir, "manifest.jsonl")
        os.makedirs(self.pages_dir, exist_ok=True)
        os.makedirs(self.images_dir, exist_ok=True)

    # -- 路径 ---------------------------------------------------------------
    def page_path(self, page: int) -> str:
        return os.path.join(self.pages_dir, f"{int(page):04d}.json.gz")

    def image_path(self, page: int, ext: str = "png") -> str:
        return os.path.join(self.images_dir, f"{int(page):04d}.{ext.lstrip('.')}")

    # -- 读写 ---------------------------------------------------------------
    def get(self, page: int, engine: Optional[str] = None,
            params_hash: Optional[str] = None,
            pdf_sha256: Optional[str] = None) -> Optional[Dict[str, Any]]:
        """命中返回记录；文件缺失/损坏/键不匹配返回 None。

        ``engine`` 对应计划里的引擎选择（含 ``mixed``），记录中存为
        ``plan_engine``；实际执行引擎在 ``engine`` 字段。
        """
        path = self.page_path(page)
        if not os.path.isfile(path):
            return None
        try:
            with gzip.open(path, "rt", encoding="utf-8") as f:
                rec = json.load(f)
        except (OSError, ValueError, EOFError):
            return None
        if not isinstance(rec, dict):
            return None
        if int(rec.get("page", -1)) != int(page):
            return None
        if pdf_sha256 is not None and rec.get("pdf_sha256") != pdf_sha256:
            return None
        if engine is not None:
            recorded_engine = rec.get("plan_engine")
            if recorded_engine is None:
                recorded_engine = rec.get("engine")
            if recorded_engine != engine:
                return None
        if params_hash is not None and rec.get("params_hash") != params_hash:
            return None
        return rec

    def put(self, record: Dict[str, Any], append_manifest: bool = True) -> str:
        page = int(record["page"])
        payload = dict(record)
        payload.setdefault("cached_at", utc_now())
        raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        # mtime=0 让同一内容压缩结果可复现
        data = gzip.compress(raw, mtime=0)
        path = self.page_path(page)
        atomic_write_bytes(path, data)
        if append_manifest:
            self.append_manifest(payload)
        return path

    def append_manifest(self, record: Dict[str, Any]) -> None:
        entry = {
            "page": int(record.get("page", 0)),
            "pdf_sha256": record.get("pdf_sha256"),
            "plan_engine": record.get("plan_engine"),
            "engine": record.get("engine"),
            "params_hash": record.get("params_hash"),
            "chars": len(record.get("text") or ""),
            "confidence": record.get("confidence"),
            "ms": record.get("ms"),
            "ts": utc_now(),
            "file": os.path.basename(self.page_path(int(record.get("page", 0)))),
        }
        line = json.dumps(entry, ensure_ascii=False, sort_keys=True) + "\n"
        with open(self.manifest_path, "a", encoding="utf-8") as f:
            f.write(line)
            f.flush()
            os.fsync(f.fileno())

    # -- 枚举 / 统计 --------------------------------------------------------
    def pages(self) -> List[int]:
        out: List[int] = []
        try:
            names = os.listdir(self.pages_dir)
        except OSError:
            return out
        for name in names:
            m = PAGE_FILE_RE.match(name)
            if m:
                out.append(int(m.group(1)))
        return sorted(out)

    def image_pages(self) -> List[int]:
        out: List[int] = []
        try:
            names = os.listdir(self.images_dir)
        except OSError:
            return out
        for name in names:
            stem, _, ext = name.rpartition(".")
            if stem.isdigit():
                out.append(int(stem))
        return sorted(set(out))

    def read_all(self, pdf_sha256: Optional[str] = None,
                 engine: Optional[str] = None,
                 params_hash: Optional[str] = None) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        for page in self.pages():
            rec = self.get(page, engine=engine, params_hash=params_hash,
                           pdf_sha256=pdf_sha256)
            if rec is not None:
                out.append(rec)
        return out

    def manifest_entries(self, limit: Optional[int] = None) -> List[Dict[str, Any]]:
        if not os.path.isfile(self.manifest_path):
            return []
        out: List[Dict[str, Any]] = []
        try:
            with open(self.manifest_path, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        obj = json.loads(line)
                    except ValueError:
                        continue
                    if isinstance(obj, dict):
                        out.append(obj)
        except OSError:
            return []
        if limit is not None:
            return out[-limit:]
        return out

    def stats(self) -> Dict[str, Any]:
        pages = self.pages()
        total_bytes = 0
        for p in pages:
            try:
                total_bytes += os.path.getsize(self.page_path(p))
            except OSError:
                pass
        return {
            "run_dir": self.run_dir,
            "pages": len(pages),
            "bytes": total_bytes,
            "first_page": pages[0] if pages else None,
            "last_page": pages[-1] if pages else None,
            "images": self.image_pages(),
            "manifest_lines": len(self.manifest_entries()),
        }

    def clear_page(self, page: int) -> None:
        for path in (self.page_path(page), self.image_path(page)):
            try:
                os.unlink(path)
            except OSError:
                pass
