"""硅基流动 Embedding / Rerank 客户端（仅标准库 urllib）。

约束：
- 没有 key 时所有调用都抛 missing_credentials，检索自动降级为纯关键词。
- 连接/读取都带超时；429/5xx 指数退避，最多 5 次，退避期间可被 daemon 退出打断。
- 日志与磁盘只记录模型名、耗时、错误码，绝不记录 key。
"""

import json
import struct
import threading
import time
import urllib.error
import urllib.request
from collections import OrderedDict

from .errors import missing_credentials, provider_error

DEFAULT_BASE_URL = "https://api.siliconflow.cn/v1"
DEFAULT_EMBED_MODEL = "BAAI/bge-m3"
DEFAULT_EMBED_DIM = 1024
DEFAULT_RERANK_MODEL = "BAAI/bge-reranker-v2-m3"
BATCH_SIZE = 16
MAX_RETRIES = 5
TIMEOUT_S = 60


def normalize_base_url(value):
    """校验并规范化 API base_url（知识库可按 collection 覆盖）。"""
    text = str(value or "").strip().rstrip("/")
    if not text:
        raise provider_error("embedding.base_url 不能为空")
    if not text.lower().startswith(("http://", "https://")):
        raise provider_error(
            "embedding.base_url 必须是 http(s) 地址", {"base_url": text}
        )
    return text
MODELS_TIMEOUT_S = 20
CACHE_TTL_S = 600
CACHE_MAX = 128
MODELS_TTL_S = 600


def _classify_model(model_id, sub_type):
    """把 provider 返回的模型 id 归到 embedding / rerank / other。"""
    sub = (sub_type or "").strip().lower()
    if sub in ("embedding", "embed"):
        return "embedding"
    if sub in ("rerank", "reranker"):
        return "rerank"
    name = model_id.lower()
    if "rerank" in name:
        return "rerank"
    if (
        "embed" in name
        or "bge-m3" in name
        or "bce-embedding" in name
        or "bge-large" in name
        or "bge-small" in name
        or "text-embedding" in name
    ):
        return "embedding"
    return "other"


def pack_vector(vector):
    """float32 小端 BLOB。"""
    return struct.pack("<%df" % len(vector), *vector)


def unpack_vector(blob, dim=None):
    if not blob:
        return []
    count = len(blob) // 4
    if dim is not None and count != dim:
        count = min(count, dim)
    return list(struct.unpack("<%df" % count, blob[: count * 4]))


def normalize(vector):
    """L2 归一化（0 向量原样返回）。"""
    norm = 0.0
    for value in vector:
        norm += float(value) * float(value)
    norm = norm ** 0.5
    if norm <= 1e-12:
        return [float(v) for v in vector]
    return [float(v) / norm for v in vector]


class Provider:
    def __init__(self, api_key=None, base_url=DEFAULT_BASE_URL, stop_event=None):
        self._lock = threading.RLock()
        self._key = (api_key or "").strip() or None
        self.base_url = (base_url or DEFAULT_BASE_URL).rstrip("/")
        self._stop = stop_event or threading.Event()
        self._cache = OrderedDict()  # (model, text_hash) -> (ts, vector)
        self._models_cache = None  # (ts, payload)

    # ---- key --------------------------------------------------------

    @property
    def has_key(self):
        with self._lock:
            return bool(self._key)

    def set_key(self, key):
        key = (key or "").strip()
        with self._lock:
            self._key = key or None
            self._cache.clear()
            self._models_cache = None

    def clear_key(self):
        with self._lock:
            self._key = None
            self._cache.clear()
            self._models_cache = None

    def _require_key(self):
        with self._lock:
            key = self._key
        if not key:
            raise missing_credentials(
                "未配置 SILICONFLOW_API_KEY，已降级为关键词检索",
                {"env": "SILICONFLOW_API_KEY"},
            )
        return key

    # ---- HTTP -------------------------------------------------------

    def _post(self, path, payload, base_url=None):
        key = self._require_key()
        url = "%s%s" % (normalize_base_url(base_url or self.base_url), path)
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        attempt = 0
        while True:
            if self._stop.is_set():
                raise provider_error("daemon 正在退出，请求已取消")
            attempt += 1
            request = urllib.request.Request(
                url,
                data=body,
                method="POST",
                headers={
                    "Authorization": "Bearer %s" % key,
                    "Content-Type": "application/json; charset=utf-8",
                    "Accept": "application/json",
                    "User-Agent": "knowledge-butler/0.1",
                },
            )
            try:
                with urllib.request.urlopen(request, timeout=TIMEOUT_S) as resp:
                    raw = resp.read()
                try:
                    return json.loads(raw.decode("utf-8", "replace"))
                except ValueError:
                    raise provider_error(
                        "模型服务返回了非 JSON 内容",
                        {"url": url, "status": "invalid_json"},
                    )
            except urllib.error.HTTPError as exc:
                status = exc.code
                retryable = status == 429 or 500 <= status < 600
                if not retryable or attempt >= MAX_RETRIES:
                    raise provider_error(
                        "模型服务返回错误",
                        {"url": url, "status": status, "attempts": attempt},
                    )
                self._sleep(0.5 * (2 ** (attempt - 1)))
            except urllib.error.URLError as exc:
                if attempt >= MAX_RETRIES:
                    raise provider_error(
                        "无法连接模型服务",
                        {"url": url, "reason": str(exc.reason)},
                    )
                self._sleep(0.5 * (2 ** (attempt - 1)))
            except TimeoutError:
                if attempt >= MAX_RETRIES:
                    raise provider_error("模型服务请求超时", {"url": url})
                self._sleep(0.5 * (2 ** (attempt - 1)))

    def _sleep(self, seconds):
        """可打断的退避等待。"""
        deadline = time.time() + min(seconds, 8.0)
        while time.time() < deadline:
            if self._stop.is_set():
                raise provider_error("daemon 正在退出，请求已取消")
            time.sleep(0.05)

    def _get(self, path):
        """GET 请求（模型列表用），失败同样走退避。"""
        key = self._require_key()
        url = "%s%s" % (self.base_url, path)
        attempt = 0
        while True:
            if self._stop.is_set():
                raise provider_error("daemon 正在退出，请求已取消")
            attempt += 1
            request = urllib.request.Request(
                url,
                method="GET",
                headers={
                    "Authorization": "Bearer %s" % key,
                    "Accept": "application/json",
                    "User-Agent": "knowledge-butler/0.1",
                },
            )
            try:
                with urllib.request.urlopen(request, timeout=MODELS_TIMEOUT_S) as resp:
                    raw = resp.read()
                try:
                    return json.loads(raw.decode("utf-8", "replace"))
                except ValueError:
                    raise provider_error(
                        "模型服务返回了非 JSON 内容",
                        {"url": url, "status": "invalid_json"},
                    )
            except urllib.error.HTTPError as exc:
                status = exc.code
                retryable = status == 429 or 500 <= status < 600
                if not retryable or attempt >= 3:
                    raise provider_error(
                        "模型服务返回错误",
                        {"url": url, "status": status, "attempts": attempt},
                    )
                self._sleep(0.5 * (2 ** (attempt - 1)))
            except urllib.error.URLError as exc:
                if attempt >= 3:
                    raise provider_error(
                        "无法连接模型服务",
                        {"url": url, "reason": str(exc.reason)},
                    )
                self._sleep(0.5 * (2 ** (attempt - 1)))
            except TimeoutError:
                if attempt >= 3:
                    raise provider_error("模型服务请求超时", {"url": url})
                self._sleep(0.5 * (2 ** (attempt - 1)))

    # ---- embedding --------------------------------------------------

    def embed(
        self,
        texts,
        model=DEFAULT_EMBED_MODEL,
        dim=None,
        on_batch=None,
        base_url=None,
    ):
        """返回与 texts 等长的向量列表（已 L2 归一化）。

        on_batch(n) 每成功一批回调一次，用于把任务进度做到「按块」而不是
        「按文件」；回调抛错不影响向量计算。
        """
        texts = [t if isinstance(t, str) else str(t or "") for t in (texts or [])]
        if not texts:
            return []
        vectors = [None] * len(texts)
        for offset in range(0, len(texts), BATCH_SIZE):
            batch = texts[offset : offset + BATCH_SIZE]
            data = self._post(
                "/embeddings",
                {
                    "model": model,
                    "input": batch,
                    "encoding_format": "float",
                },
                base_url=base_url,
            )
            items = data.get("data") if isinstance(data, dict) else None
            if not isinstance(items, list) or len(items) != len(batch):
                raise provider_error(
                    "模型服务返回的向量数量不符",
                    {
                        "expected": len(batch),
                        "got": len(items) if isinstance(items, list) else None,
                    },
                )
            for item in items:
                index = item.get("index")
                if not isinstance(index, int) or not 0 <= index < len(batch):
                    raise provider_error("模型服务返回的向量索引非法")
                vector = item.get("embedding")
                if not isinstance(vector, list) or not vector:
                    raise provider_error("模型服务返回了空向量")
                vectors[offset + index] = normalize(vector)
            if on_batch is not None:
                try:
                    on_batch(len(batch))
                except Exception:
                    pass
        for vector in vectors:
            if vector is None:
                raise provider_error("模型服务返回的向量不完整")
        return vectors

    def embed_query(self, text, model=DEFAULT_EMBED_MODEL, base_url=None):
        """查询向量：进程内 LRU（10 分钟）。"""
        from . import util

        key = (model, normalize_base_url(base_url or self.base_url), util.sha256_text(text or ""))
        now = time.time()
        with self._lock:
            cached = self._cache.get(key)
            if cached is not None and now - cached[0] <= CACHE_TTL_S:
                self._cache.move_to_end(key)
                return list(cached[1])
        vector = self.embed([text], model=model, base_url=base_url)[0]
        with self._lock:
            self._cache[key] = (now, vector)
            self._cache.move_to_end(key)
            while len(self._cache) > CACHE_MAX:
                self._cache.popitem(last=False)
        return vector

    # ---- rerank -----------------------------------------------------

    def rerank(
        self,
        query,
        documents,
        model=DEFAULT_RERANK_MODEL,
        top_n=None,
        base_url=None,
    ):
        """返回 [(原下标, 分数)]，按分数从高到低。"""
        documents = [d if isinstance(d, str) else str(d or "") for d in documents]
        if not documents:
            return []
        if top_n is None:
            top_n = min(8, len(documents))
        top_n = max(1, min(int(top_n), len(documents)))
        data = self._post(
            "/rerank",
            {
                "model": model,
                "query": query,
                "documents": documents,
                "top_n": top_n,
                "return_documents": False,
            },
            base_url=base_url,
        )
        items = data.get("results") if isinstance(data, dict) else None
        if not isinstance(items, list):
            raise provider_error("模型服务返回的 rerank 结果格式非法")
        out = []
        for item in items:
            index = item.get("index")
            score = item.get("relevance_score", item.get("score"))
            if not isinstance(index, int) or not 0 <= index < len(documents):
                continue
            try:
                score = float(score)
            except (TypeError, ValueError):
                continue
            out.append((index, score))
        out.sort(key=lambda pair: pair[1], reverse=True)
        return out[:top_n]

    # ---- 健康检查 ---------------------------------------------------

    def models(self, force=False):
        """列出 provider 提供的模型，按 embedding / rerank 分组。

        - 缓存 10 分钟（force=True 强制刷新）。
        - 网络或鉴权失败不抛错：退回内置默认值并标 degraded，面板仍可用。
        """
        from . import util

        key = self._require_key()
        del key  # 只为在无密钥时尽早抛 missing_credentials
        now = time.time()
        with self._lock:
            cached = self._models_cache
        if not force and cached is not None and now - cached[0] <= MODELS_TTL_S:
            return dict(cached[1])

        payload = {
            "source": "default",
            "degraded": [],
            "fetched_at": util.now_iso(),
            "embedding": [DEFAULT_EMBED_MODEL],
            "rerank": [DEFAULT_RERANK_MODEL],
            "all": [DEFAULT_EMBED_MODEL, DEFAULT_RERANK_MODEL],
        }
        try:
            data = self._get("/models")
            items = data.get("data") if isinstance(data, dict) else None
            if not isinstance(items, list):
                raise provider_error("模型服务返回的模型列表格式非法")
            embedding, rerank, every = [], [], []
            for item in items:
                if isinstance(item, str):
                    model_id, sub_type = item, ""
                elif isinstance(item, dict):
                    model_id = item.get("id") or item.get("model")
                    sub_type = item.get("sub_type") or item.get("type")
                else:
                    continue
                if not isinstance(model_id, str) or not model_id.strip():
                    continue
                model_id = model_id.strip()
                every.append(model_id)
                kind = _classify_model(model_id, sub_type if isinstance(sub_type, str) else "")
                if kind == "embedding" and model_id not in embedding:
                    embedding.append(model_id)
                elif kind == "rerank" and model_id not in rerank:
                    rerank.append(model_id)
            if not embedding:
                embedding = [DEFAULT_EMBED_MODEL]
                payload["degraded"].append("no_embedding_model")
            if not rerank:
                rerank = [DEFAULT_RERANK_MODEL]
                payload["degraded"].append("no_rerank_model")
            # 常用的排前面，方便选择
            for prefix in (DEFAULT_EMBED_MODEL,):
                if prefix in embedding:
                    embedding.remove(prefix)
                    embedding.insert(0, prefix)
            for prefix in (DEFAULT_RERANK_MODEL,):
                if prefix in rerank:
                    rerank.remove(prefix)
                    rerank.insert(0, prefix)
            payload.update(
                {
                    "source": "provider",
                    "embedding": embedding,
                    "rerank": rerank,
                    "all": sorted(set(every)) or embedding + rerank,
                }
            )
        except Exception as exc:  # noqa: BLE001 - 面板要能降级显示
            payload["degraded"].append("provider_error")
            payload["error"] = str(exc)[:300]
            code = getattr(exc, "code", None)
            if code:
                payload["error_code"] = code

        with self._lock:
            self._models_cache = (now, dict(payload))
        return payload

    def dim_for(self, model):
        """探测某个 embedding 模型真实的向量维度（一次极短请求）。"""
        vectors = self.embed(["knowledge-butler dim probe"], model=model)
        if not vectors or not vectors[0]:
            raise provider_error("模型服务返回了空向量", {"model": model})
        return len(vectors[0])

    def probe(self, embedding_model=None, rerank_model=None):
        """供设置页「测一下」：各打一次最短请求，报告维度与耗时。"""
        started = time.time()
        embed_model = (embedding_model or DEFAULT_EMBED_MODEL).strip()
        vectors = self.embed(["知识管家连接测试"], model=embed_model)
        embed_ms = int((time.time() - started) * 1000)
        result = {
            "embedding": {
                "model": embed_model,
                "dim": len(vectors[0]) if vectors and vectors[0] else 0,
                "ms": embed_ms,
            },
            "rerank": None,
        }
        if rerank_model:
            rerank_model = rerank_model.strip()
            docs = ["半终止与延留准备", "partimento 与低音线", "完全终止式"]
            started = time.time()
            ranked = self.rerank("终止式", docs, model=rerank_model, top_n=min(3, len(docs)))
            result["rerank"] = {
                "model": rerank_model,
                "ok": True,
                "ms": int((time.time() - started) * 1000),
                "top_score": round(ranked[0][1], 6) if ranked else None,
            }
        return result

    def test(self):
        started = time.time()
        vectors = self.embed(["知识管家连接测试"], model=DEFAULT_EMBED_MODEL)
        embed_ms = int((time.time() - started) * 1000)
        result = {
            "embedding": {
                "model": DEFAULT_EMBED_MODEL,
                "dim": len(vectors[0]),
                "ms": embed_ms,
            },
            "rerank": None,
        }
        docs = ["半终止与延留准备", "partimento 与低音线", "完全终止式"]
        started = time.time()
        ranked = self.rerank("终止式", docs, top_n=min(3, len(docs)))
        rerank_ms = int((time.time() - started) * 1000)
        result["rerank"] = {
            "model": DEFAULT_RERANK_MODEL,
            "ms": rerank_ms,
            "top_score": round(ranked[0][1], 6) if ranked else None,
        }
        result["ok"] = True
        return result
