"""后台任务表：内存 job 表 + 后台线程 + 落盘/续跑。

plan §3.5：任务状态 queued → running → done / failed / interrupted；
前端轮询 GET /jobs。任务按 200ms 去抖写到 ``<state_dir>/<job_id>.json``，
daemon 重启时 ``load_pending()`` 把 running|queued 标成 interrupted 并给出
``resumable`` / ``resume_from``，界面据此显示「已中断·继续」。

没有 state_dir 时保持旧行为：只存内存，重启即丢（测试/嵌入场景可用）。
"""

import logging
import os
import threading
import time

from . import util
from .errors import KBError, internal

log = logging.getLogger("kb.jobs")

# 内存/磁盘各保留最近多少条任务
DEFAULT_MAX_JOBS = 200
# create/update 的落盘去抖窗口
FLUSH_DEBOUNCE_S = 0.2

# 运行中（或等运行）的状态；load_pending 会把它们标成 interrupted
_PENDING_STATES = ("queued", "running")
# 终态（不再变化）
_TERMINAL_STATES = ("done", "failed", "interrupted")
# 这些任务被中断后可以续跑（其它任务只能重做）
_RESUMABLE_KINDS = ("ocr", "reindex", "backfill", "import")


class JobHandle:
    """传给任务函数的句柄，用于上报进度。"""

    def __init__(self, manager, job_id):
        self._manager = manager
        self.job_id = job_id

    def update(self, progress=None, total=None, message=None):
        self._manager.update(self.job_id, progress, total, message)

    def add(self, step=1, message=None):
        self._manager.add(self.job_id, step, message)


class JobManager:
    def __init__(self, state_dir=None, ttl_s=3600, max_jobs=DEFAULT_MAX_JOBS):
        self._ttl = ttl_s
        self._max = int(max_jobs or DEFAULT_MAX_JOBS)
        self._lock = threading.RLock()
        self._jobs = {}
        self._threads = set()
        self._closed = False
        self._state_dir = None
        self._dirty = set()
        self._timer = None
        if state_dir:
            path = os.path.abspath(os.path.expanduser(str(state_dir)))
            util.ensure_dir(path, 0o700)
            self._state_dir = path

    # ---- 落盘 -------------------------------------------------------

    @property
    def state_dir(self):
        return self._state_dir

    def _job_path(self, job_id):
        return os.path.join(self._state_dir, "%s.json" % job_id)

    def _schedule_write(self, job_id):
        """把一个任务标脏，200ms 内合并写盘。"""
        if not self._state_dir:
            return
        with self._lock:
            self._dirty.add(job_id)
            if self._timer is not None:
                return
            timer = threading.Timer(FLUSH_DEBOUNCE_S, self._flush_dirty)
            timer.daemon = True
            self._timer = timer
            timer.start()

    def _flush_dirty(self):
        """把当前脏任务同步写盘（去抖定时器 / 显式 flush 都走这里）。"""
        with self._lock:
            timer, self._timer = self._timer, None
            if timer is not None:
                timer.cancel()
            dirty, self._dirty = self._dirty, set()
        if not self._state_dir:
            return 0
        written = 0
        for job_id in dirty:
            if self._write_job(job_id):
                written += 1
        if dirty:
            self._prune_disk()
        return written

    def _write_job(self, job_id):
        if not self._state_dir:
            return False
        with self._lock:
            job = self._jobs.get(job_id)
            payload = dict(job) if job is not None else None
        path = self._job_path(job_id)
        if payload is None:
            # 任务已被内存淘汰：清掉残留文件，避免下次启动又“复活”。
            try:
                os.unlink(path)
            except OSError:
                pass
            return False
        try:
            util.atomic_write_json(path, payload, mode=0o600, backup=False)
            return True
        except (OSError, TypeError, ValueError) as exc:
            # 落盘失败不能拖垮任务线程；下次 update 还会再写。
            log.warning("任务落盘失败 %s：%s", job_id, exc)
            return False

    def _prune_disk(self):
        """磁盘只留最近 max_jobs 个任务文件；运行中的任务不删。"""
        if not self._state_dir:
            return
        try:
            names = [
                name
                for name in os.listdir(self._state_dir)
                if name.endswith(".json")
            ]
        except OSError:
            return
        if len(names) <= self._max:
            return
        entries = []
        for name in names:
            path = os.path.join(self._state_dir, name)
            try:
                entries.append((os.stat(path).st_mtime, name))
            except OSError:
                continue
        entries.sort()
        with self._lock:
            protected = {
                job_id
                for job_id, job in self._jobs.items()
                if job.get("state") in _PENDING_STATES
            }
        remaining = len(entries)
        for _mtime, name in entries:
            if remaining <= self._max:
                break
            job_id = name[:-5]
            if job_id in protected:
                continue
            try:
                os.unlink(os.path.join(self._state_dir, name))
                remaining -= 1
            except OSError:
                pass

    def flush(self):
        """立即把脏任务写盘（daemon 退出/测试用）。返回写入条数。"""
        return self._flush_dirty()

    def load_pending(self):
        """启动时恢复任务表；把 running|queued 标成 interrupted。

        返回被标记为中断的任务数。幂等：已是 interrupted/done/failed 的任务
        原样加载，不会重复标记。必须由服务启动处调用（见 service.py）。
        """
        if not self._state_dir:
            return 0
        try:
            names = sorted(
                name
                for name in os.listdir(self._state_dir)
                if name.endswith(".json")
            )
        except OSError:
            return 0
        loaded = []
        for name in names:
            path = os.path.join(self._state_dir, name)
            raw = util.read_json(path, default=None)
            if not isinstance(raw, dict):
                continue
            job_id = raw.get("job_id") or name[:-5]
            if not isinstance(job_id, str) or not job_id:
                continue
            raw["job_id"] = job_id
            try:
                created = float(raw.get("_created") or 0)
            except (TypeError, ValueError):
                created = 0.0
            if created <= 0:
                try:
                    created = os.stat(path).st_mtime
                except OSError:
                    created = time.time()
            raw["_created"] = created
            raw.setdefault("kind", "unknown")
            raw.setdefault("state", "failed")
            raw.setdefault("progress", 0)
            raw.setdefault("total", 0)
            raw.setdefault("message", "")
            raw.setdefault("error", None)
            raw.setdefault("started_at", None)
            raw.setdefault("finished_at", None)
            raw.setdefault("result", None)
            raw.setdefault("meta", {})
            if not isinstance(raw.get("meta"), dict):
                raw["meta"] = {}
            raw.setdefault("resumable", False)
            raw.setdefault("resume_from", None)
            loaded.append(raw)

        interrupted = 0
        with self._lock:
            for job in loaded:
                pending = job.get("state") in _PENDING_STATES or _was_interrupted(job)
                if pending:
                    resumable, resume_from = self._resume_info(job)
                    job["state"] = "interrupted"
                    job["resumable"] = resumable
                    job["resume_from"] = resume_from
                    job["finished_at"] = util.now_iso()
                    job["message"] = (
                        "已中断，可继续" if resumable else "已中断"
                    )
                    job["error"] = {
                        "code": "interrupted",
                        "message": job["message"],
                        "detail": None,
                    }
                    interrupted += 1
                    self._schedule_write(job["job_id"])
                self._jobs[job["job_id"]] = job
        self._gc()
        # 启动时任务不多，直接把「已中断」状态落回去，下次再启动不会丢。
        self.flush()
        return interrupted

    def _resume_info(self, job):
        """推断任务能否续跑、从哪续。判断不了 resume_from 就是 None。"""
        meta = job.get("meta") if isinstance(job.get("meta"), dict) else {}
        resumable = meta.get("resumable")
        if not isinstance(resumable, bool):
            resumable = job.get("kind") in _RESUMABLE_KINDS
        if not resumable:
            return False, None
        resume_from = meta.get("resume_from")
        if not isinstance(resume_from, dict):
            resume_from = None
        if resume_from is None:
            kind = job.get("kind")
            if kind == "ocr":
                page = util.int_or(job.get("progress"), 0)
                if page > 0:
                    resume_from = {"page": page}
            elif kind in ("reindex", "backfill", "import"):
                doc_id = meta.get("last_doc_id") or meta.get("doc_id")
                if isinstance(doc_id, str) and doc_id:
                    resume_from = {"doc_id": doc_id}
        return True, resume_from

    # ---- 写入 -------------------------------------------------------

    def create(self, kind, total=0, message="排队中", meta=None):
        self._gc()
        job_id = util.new_id("job", 8)
        now = time.time()
        meta = dict(meta) if isinstance(meta, dict) else {}
        resumable = meta.get("resumable")
        if not isinstance(resumable, bool):
            resumable = kind in _RESUMABLE_KINDS
        resume_from = meta.get("resume_from")
        with self._lock:
            self._jobs[job_id] = {
                "job_id": job_id,
                "kind": kind,
                "state": "queued",
                "progress": 0,
                "total": int(total or 0),
                "message": message or "",
                "error": None,
                "started_at": None,
                "finished_at": None,
                "result": None,
                "meta": meta,
                "resumable": resumable if isinstance(resumable, bool) else False,
                "resume_from": resume_from if isinstance(resume_from, dict) else None,
                "_created": now,
            }
        self._schedule_write(job_id)
        return job_id

    def submit(self, kind, fn, total=0, message="排队中", meta=None):
        """fn(handle) 在后台线程执行；返回 job_id。"""
        with self._lock:
            if self._closed:
                raise internal("daemon 正在退出，无法接受新任务")
        job_id = self.create(kind, total=total, message=message, meta=meta)
        handle = JobHandle(self, job_id)
        thread = threading.Thread(
            target=self._run,
            args=(job_id, fn, handle),
            name="kb-job-%s" % job_id,
            daemon=True,
        )
        with self._lock:
            if self._closed:
                raise internal("daemon 正在退出，无法接受新任务")
            self._threads.add(thread)
        thread.start()
        return job_id

    def _run(self, job_id, fn, handle):
        self._mark_running(job_id)
        try:
            result = fn(handle)
        except KBError as exc:
            self.fail(job_id, exc.code, exc.message, exc.detail)
        except Exception as exc:  # noqa: BLE001 - 后台任务必须兜底
            # traceback 只进日志；job.error 会暴露给前端，不夹带内部栈。
            log.error("任务 %s 执行失败", job_id, exc_info=True)
            self.fail(
                job_id,
                "internal",
                "任务执行失败：%s" % exc,
                {"error": type(exc).__name__},
            )
        else:
            payload = result if isinstance(result, dict) else None
            if payload and payload.get("needs_review"):
                self.needs_review(job_id, payload)
            else:
                self.finish(job_id, payload)
        finally:
            with self._lock:
                self._threads.discard(threading.current_thread())

    def _mark_running(self, job_id):
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                return
            job["state"] = "running"
            job["started_at"] = util.now_iso()
            if not job.get("message"):
                job["message"] = "执行中"
        self._schedule_write(job_id)

    def start(self, job_id):
        """同步任务：手动把状态置为 running。"""
        self._mark_running(job_id)

    def update(self, job_id, progress=None, total=None, message=None):
        changed = False
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                return
            if progress is not None and job.get("progress") != int(progress):
                job["progress"] = int(progress)
                changed = True
            if total is not None and job.get("total") != int(total):
                job["total"] = int(total)
                changed = True
            if message is not None and job.get("message") != str(message):
                job["message"] = str(message)
                changed = True
        if changed:
            self._schedule_write(job_id)

    def add(self, job_id, step=1, message=None):
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                return
            job["progress"] = int(job.get("progress") or 0) + int(step)
            if message is not None:
                job["message"] = str(message)
        self._schedule_write(job_id)

    def finish(self, job_id, result=None):
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                return
            job["state"] = "done"
            job["progress"] = job.get("total") or job.get("progress") or 0
            job["message"] = "完成"
            job["finished_at"] = util.now_iso()
            if result is not None:
                job["result"] = result
        self._schedule_write(job_id)

    def needs_review(self, job_id, result=None):
        """任务跑完但结果未通过质量闸门：保留产物供复核，不标 done。"""
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                return
            job["state"] = "needs_review"
            job["progress"] = job.get("total") or job.get("progress") or 0
            job["message"] = "待人工复核（OCR 质量未达标）"
            job["finished_at"] = util.now_iso()
            if result is not None:
                job["result"] = result
        self._schedule_write(job_id)

    def fail(self, job_id, code, message, detail=None):
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                return
            job["state"] = "failed"
            job["message"] = message or "任务失败"
            job["error"] = {
                "code": code if code in _KNOWN_CODES else "internal",
                "message": message or "任务失败",
                "detail": detail,
            }
            job["finished_at"] = util.now_iso()
        self._schedule_write(job_id)

    def cancel_all(self):
        """daemon 退出时调用：标记中断并立即落盘（线程为 daemon 不阻塞进程）。

        这里保持旧的 state=failed + error.code=interrupted 语义；
        ``load_pending`` 会把这类任务也认成可续跑的「已中断」。
        """
        with self._lock:
            self._closed = True
            for job in self._jobs.values():
                if job["state"] in _PENDING_STATES:
                    resumable, resume_from = self._resume_info(job)
                    job["state"] = "failed"
                    job["message"] = "daemon 退出，任务已中断"
                    job["error"] = {
                        "code": "interrupted",
                        "message": "daemon 退出，任务已中断",
                        "detail": None,
                    }
                    job["resumable"] = resumable
                    job["resume_from"] = resume_from
                    job["finished_at"] = util.now_iso()
                    self._schedule_write(job["job_id"])
        self.flush()

    # ---- 读取 -------------------------------------------------------

    def get(self, job_id):
        self._gc()
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                return None
            return {k: v for k, v in job.items() if not k.startswith("_")}

    def list_kind(self, kind):
        with self._lock:
            return [
                job["job_id"]
                for job in self._jobs.values()
                if job.get("kind") == kind
            ]

    def list(self, state=None, kind=None, resumable=None):
        """按状态/类型/可续跑筛任务，新的在前。

        面板切走再回来时用它把「还在跑的任务」捡回来：
        任务本身跑在 daemon 线程里，面板只是订阅者。
        """
        self._gc()
        wanted = None
        if state not in (None, "", "all"):
            wanted = set(
                part.strip() for part in str(state).split(",") if part.strip()
            )
        if resumable is not None and not isinstance(resumable, bool):
            resumable = util.boolish(resumable)
        with self._lock:
            picked = []
            for job in self._jobs.values():
                if kind and job.get("kind") != kind:
                    continue
                if wanted is not None and job.get("state") not in wanted:
                    continue
                if resumable is not None and bool(job.get("resumable")) != resumable:
                    continue
                picked.append(job)
            picked.sort(key=lambda item: item.get("_created") or 0, reverse=True)
            return [
                {k: v for k, v in job.items() if not k.startswith("_")}
                for job in picked
            ]

    def _gc(self):
        now = time.time()
        with self._lock:
            expired = [
                job_id
                for job_id, job in self._jobs.items()
                if job.get("finished_at")
                and job.get("state") in _TERMINAL_STATES
                and now - (job.get("_created") or now) > self._ttl
            ]
            for job_id in expired:
                self._jobs.pop(job_id, None)
            if len(self._jobs) > self._max:
                finished = sorted(
                    (
                        (job.get("_created") or 0, job_id)
                        for job_id, job in self._jobs.items()
                        if job.get("state") in _TERMINAL_STATES
                    )
                )
                for _, job_id in finished[: len(self._jobs) - self._max]:
                    self._jobs.pop(job_id, None)


def _was_interrupted(job):
    """优雅停机（cancel_all）留下的 failed/interrupted 也要能续跑。"""
    error = job.get("error")
    return (
        job.get("state") == "failed"
        and isinstance(error, dict)
        and error.get("code") == "interrupted"
    )


_KNOWN_CODES = {
    "missing_credentials",
    "provider_error",
    "stale_index",
    "no_match",
    "not_found",
    "conflict",
    "too_large",
    "unsupported_type",
    "unsupported_filter",
    "invalid_store",
    "invalid_collection",
    "path_escape",
    "db_busy",
    "interrupted",
    "bad_request",
    "internal",
}
