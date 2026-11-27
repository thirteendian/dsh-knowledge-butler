"""全局注册表 registry.json（运行目录下，600）。

结构见 plan §3.5：
{version, default_store, stores: [{store_id, name, path, last_opened}]}
只存路径，不存 key、不存笔记内容。
"""

import os
import threading

from . import util

REGISTRY_VERSION = 1


class Registry:
    def __init__(self, runtime_dir):
        self.runtime_dir = runtime_dir
        self.path = os.path.join(runtime_dir, "registry.json")
        self._lock = threading.RLock()
        self.data = {"version": REGISTRY_VERSION, "default_store": None, "stores": []}
        self.load()

    # ---- 读写 -------------------------------------------------------

    def load(self):
        with self._lock:
            raw = util.read_json(self.path, default=None)
            if raw is None:
                self.data = {
                    "version": REGISTRY_VERSION,
                    "default_store": None,
                    "stores": [],
                }
                return self.data
            if not isinstance(raw, dict) or raw.get("version") != REGISTRY_VERSION:
                # 版本更高/格式不明：不改写，仅记录空视图供上层拒绝并提示
                self.data = {
                    "version": REGISTRY_VERSION,
                    "default_store": None,
                    "stores": [],
                    "invalid": True,
                }
                return self.data
            stores = []
            for item in raw.get("stores") or []:
                if not isinstance(item, dict):
                    continue
                store_id = item.get("store_id")
                path = item.get("path")
                if not isinstance(store_id, str) or not isinstance(path, str):
                    continue
                stores.append(
                    {
                        "store_id": store_id,
                        "name": item.get("name") or store_id,
                        "path": path,
                        "last_opened": item.get("last_opened"),
                    }
                )
            default_store = raw.get("default_store")
            if default_store is not None and not any(
                s["store_id"] == default_store for s in stores
            ):
                default_store = None
            self.data = {
                "version": REGISTRY_VERSION,
                "default_store": default_store,
                "stores": stores,
            }
            return self.data

    def save(self):
        with self._lock:
            payload = {
                "version": REGISTRY_VERSION,
                "default_store": self.data.get("default_store"),
                "stores": [
                    {
                        "store_id": s["store_id"],
                        "name": s.get("name") or s["store_id"],
                        "path": s["path"],
                        "last_opened": s.get("last_opened"),
                    }
                    for s in self.data.get("stores", [])
                ],
            }
            util.atomic_write_json(self.path, payload, mode=0o600, backup=True)

    # ---- 查询 -------------------------------------------------------

    @property
    def default_store(self):
        with self._lock:
            return self.data.get("default_store")

    def stores(self):
        with self._lock:
            return [dict(s) for s in self.data.get("stores", [])]

    def find(self, store_id):
        with self._lock:
            for item in self.data.get("stores", []):
                if item["store_id"] == store_id:
                    return dict(item)
            return None

    def find_by_path(self, path):
        target = os.path.realpath(path)
        with self._lock:
            for item in self.data.get("stores", []):
                if os.path.realpath(item["path"]) == target:
                    return dict(item)
            return None

    # ---- 修改 -------------------------------------------------------

    def register(self, store_id, name, path, touch=False):
        with self._lock:
            existing = None
            for item in self.data.get("stores", []):
                if item["store_id"] == store_id:
                    existing = item
                    break
            if existing is None:
                self.data.setdefault("stores", []).append(
                    {
                        "store_id": store_id,
                        "name": name,
                        "path": path,
                        "last_opened": util.now_iso() if touch else None,
                    }
                )
            else:
                existing["name"] = name
                existing["path"] = path
                if touch:
                    existing["last_opened"] = util.now_iso()
            if not self.data.get("default_store"):
                self.data["default_store"] = store_id
            self.save()
            return self.find(store_id)

    def remove(self, store_id):
        with self._lock:
            stores = self.data.get("stores", [])
            kept = [s for s in stores if s["store_id"] != store_id]
            removed = len(kept) != len(stores)
            self.data["stores"] = kept
            if self.data.get("default_store") == store_id:
                self.data["default_store"] = kept[0]["store_id"] if kept else None
            if removed:
                self.save()
            return removed

    def set_default(self, store_id):
        with self._lock:
            if not any(
                s["store_id"] == store_id for s in self.data.get("stores", [])
            ):
                return False
            self.data["default_store"] = store_id
            self.save()
            return True

    def relocate(self, store_id, path):
        with self._lock:
            for item in self.data.get("stores", []):
                if item["store_id"] == store_id:
                    item["path"] = path
                    self.save()
                    return dict(item)
            return None

    def touch(self, store_id):
        with self._lock:
            for item in self.data.get("stores", []):
                if item["store_id"] == store_id:
                    item["last_opened"] = util.now_iso()
                    self.save()
                    return True
            return False
