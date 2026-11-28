#!/usr/bin/env python3
"""知识管家常驻进程（butlerd）入口。

职责：参数解析、单实例锁、绑定 127.0.0.1、写 runtime.json、日志滚动、
启动 HTTP 服务、SIGTERM/SIGINT 优雅退出并清理 runtime.json。

运行方式（插件会这样调用）：
    python3 server/butlerd.py --runtime-dir <dir> --port 0 --token <token>
"""

import argparse
import errno
import fcntl
import json
import logging
import logging.handlers
import os
import secrets
import signal
import socket
import sys
import threading
import time

# 允许 `python3 server/butlerd.py` 直接运行：把 server/ 放上 sys.path，
# 这样 `kb` 作为包导入，kb 内部的相对导入才成立。
_SERVER_DIR = os.path.dirname(os.path.abspath(__file__))
if _SERVER_DIR not in sys.path:
    sys.path.insert(0, _SERVER_DIR)

from kb import httpd, util  # noqa: E402

APP_NAME = "knowledge-butler"
DEFAULT_PORT = 8765
LOCK_NAME = "butlerd.lock"
RUNTIME_NAME = "runtime.json"
LOG_NAME = "butlerd.log"
PLUGIN_ROOT = os.path.dirname(_SERVER_DIR)

log = logging.getLogger("kb.butlerd")


def parse_args(argv):
    parser = argparse.ArgumentParser(
        prog="butlerd",
        description="知识管家常驻进程（仅监听 127.0.0.1）",
    )
    parser.add_argument(
        "--runtime-dir",
        default=os.path.expanduser("~/.knowledge-butler/run"),
        help="运行目录（runtime.json / registry.json / logs / 单实例锁）",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=DEFAULT_PORT,
        help="监听端口；0 表示由系统分配（默认 %d）" % DEFAULT_PORT,
    )
    parser.add_argument(
        "--token",
        default=None,
        help="Bearer token；缺省时随机生成并写入 runtime.json",
    )
    parser.add_argument(
        "--plugin-root",
        default=PLUGIN_ROOT,
        help="插件根目录，写入 runtime.json 供前端定位",
    )
    parser.add_argument(
        "--takeover",
        action="store_true",
        help="若同 runtime-dir 已有实例在运行，先请求其退出再接管",
    )
    parser.add_argument(
        "--log-level",
        default="INFO",
        choices=["DEBUG", "INFO", "WARNING", "ERROR"],
        help="日志级别（默认 INFO）",
    )
    args = parser.parse_args(argv)
    # Host（批次 C）通过环境变量传 token：env 优先，--token 保留兼容。
    env_token = (os.environ.get("KB_TOKEN") or "").strip()
    if env_token:
        args.token = env_token
    if not 0 <= args.port <= 65535:
        parser.error("--port 必须在 0..65535 之间")
    return args


def _setup_logging(runtime_dir, level):
    logs_dir = os.path.join(runtime_dir, "logs")
    util.ensure_dir(logs_dir, 0o700)
    path = os.path.join(logs_dir, LOG_NAME)
    root = logging.getLogger()
    root.setLevel(getattr(logging, level))
    # 清理可能存在的旧 handler（重复初始化时）
    for handler in list(root.handlers):
        root.removeHandler(handler)

    try:
        file_handler = logging.handlers.RotatingFileHandler(
            path,
            maxBytes=1024 * 1024,
            backupCount=5,
            encoding="utf-8",
        )
        file_handler.setFormatter(
            logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s")
        )
        root.addHandler(file_handler)
        util.chmod_file(path, 0o600)
    except OSError as exc:
        print("无法写入日志文件 %s：%s" % (path, exc), file=sys.stderr)

    stream = logging.StreamHandler(sys.stderr)
    stream.setLevel(logging.WARNING)
    stream.setFormatter(logging.Formatter("%(levelname)s %(message)s"))
    root.addHandler(stream)


def _read_json(path):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def _pid_alive(pid):
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except OSError as exc:
        return exc.errno == errno.EPERM
    return True


class InstanceLock(object):
    """runtime_dir 级 flock 单实例锁。"""

    def __init__(self, runtime_dir):
        self.path = os.path.join(runtime_dir, LOCK_NAME)
        self.fd = None

    def acquire(self):
        util.ensure_dir(os.path.dirname(self.path), 0o700)
        fd = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600)
        util.chmod_file(self.path, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(fd)
            return False
        os.ftruncate(fd, 0)
        os.write(fd, ("%d\n" % os.getpid()).encode("ascii"))
        os.fsync(fd)
        self.fd = fd
        return True

    def release(self):
        if self.fd is None:
            return
        try:
            fcntl.flock(self.fd, fcntl.LOCK_UN)
        except OSError:
            pass
        try:
            os.close(self.fd)
        except OSError:
            pass
        self.fd = None


def _takeover_existing(runtime_dir, wait_s=8.0):
    """向已有实例发 SIGTERM，等待其释放锁。返回是否成功接管。"""
    data = _read_json(os.path.join(runtime_dir, RUNTIME_NAME)) or {}
    pid = data.get("pid")
    if not _pid_alive(pid):
        return False
    log.warning("检测到运行中的实例 pid=%s，发送 SIGTERM 请求接管", pid)
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError as exc:
        log.warning("向 pid=%s 发送 SIGTERM 失败：%s", pid, exc)
        return False
    deadline = time.time() + wait_s
    while time.time() < deadline:
        if not _pid_alive(pid):
            return True
        time.sleep(0.1)
    return False


def _remove_runtime_if_ours(runtime_dir):
    path = os.path.join(runtime_dir, RUNTIME_NAME)
    data = _read_json(path)
    if not isinstance(data, dict) or data.get("pid") != os.getpid():
        return
    try:
        os.unlink(path)
    except FileNotFoundError:
        return
    except OSError as exc:
        log.warning("清理 runtime.json 失败：%s", exc)
        return
    try:
        util._fsync_dir(runtime_dir)
    except Exception:  # noqa: BLE001
        pass


def main(argv=None):
    os.umask(0o077)
    args = parse_args(argv)
    runtime_dir = os.path.abspath(os.path.expanduser(args.runtime_dir))
    util.ensure_dir(runtime_dir, 0o700)
    _setup_logging(runtime_dir, args.log_level)

    from kb.service import Service

    lock = InstanceLock(runtime_dir)
    if not lock.acquire():
        if args.takeover and _takeover_existing(runtime_dir):
            deadline = time.time() + 5.0
            while time.time() < deadline and not lock.acquire():
                time.sleep(0.1)
        if lock.fd is None:
            print(
                "已经有 butlerd 在运行（runtime-dir=%s），如需接管请加 --takeover"
                % runtime_dir,
                file=sys.stderr,
            )
            return 3

    token = args.token or secrets.token_urlsafe(24)
    runtime_path = os.path.join(runtime_dir, RUNTIME_NAME)
    started_at = util.now_iso()
    service = None
    server = None
    stop_event = threading.Event()

    def _handle_signal(signum, _frame):
        log.info("收到信号 %s，准备退出", signum)
        stop_event.set()
        if server is not None:
            server.request_shutdown()

    try:
        try:
            service = Service(runtime_dir, plugin_root=args.plugin_root)
        except Exception as exc:  # noqa: BLE001
            log.exception("初始化服务失败：%s", exc)
            print("butlerd 启动失败：%s" % exc, file=sys.stderr)
            return 2

        try:
            server = httpd.KBServer(
                ("127.0.0.1", args.port),
                httpd.Handler,
                service,
                token,
            )
        except OSError as exc:
            log.exception("绑定 127.0.0.1:%s 失败：%s", args.port, exc)
            print(
                "butlerd 无法监听 127.0.0.1:%s：%s" % (args.port, exc),
                file=sys.stderr,
            )
            return 2

        port = server.server_address[1]
        util.atomic_write_json(
            runtime_path,
            {
                "version": util.APP_VERSION,
                "build_id": service.build_id,
                "pid": os.getpid(),
                "port": port,
                "token": token,
                "started_at": started_at,
                "plugin_root": args.plugin_root,
            },
            mode=0o600,
            backup=False,
        )
        util.chmod_file(runtime_path, 0o600)

        signal.signal(signal.SIGTERM, _handle_signal)
        signal.signal(signal.SIGINT, _handle_signal)

        log.info(
            "%s %s 已启动：http://127.0.0.1:%d（runtime-dir=%s，pid=%d）",
            APP_NAME,
            util.APP_VERSION,
            port,
            runtime_dir,
            os.getpid(),
        )
        server.serve_forever(poll_interval=0.2)
        log.info("HTTP 服务已停止")
    finally:
        if server is not None:
            try:
                server.server_close()
            except Exception:  # noqa: BLE001
                pass
        if service is not None:
            try:
                service.close()
            except Exception:  # noqa: BLE001
                log.exception("关闭服务时出错")
        _remove_runtime_if_ours(runtime_dir)
        lock.release()
        log.info("butlerd 已退出，端口已释放")
        # 给日志 handler 一点时间落盘
        logging.shutdown()

    return 0


if __name__ == "__main__":
    sys.exit(main())
