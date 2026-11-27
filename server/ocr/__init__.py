"""OCR 核心包（daemon 侧）。

- :class:`Run`：单本书的 prepare/sample/batch/assemble/qa/resume 流水线
- :mod:`engines`：text_layer / tesseract / vision 三种取字引擎
- :mod:`profile`：P0 书型清点
- :mod:`page_cache`：每页 JSON.gz 缓存 + manifest
- :mod:`qa`：P7 六项复核

只依赖标准库 + PyMuPDF；引擎子进程错误统一为 ``EngineError``。
"""

from .engines import (  # noqa: F401
    EngineError,
    EngineFailed,
    EngineUnavailable,
    PageOutOfRange,
    PageTimeout,
    engine_available,
    engine_status,
    extract_page,
    cancel_active,
)
from .page_cache import PageCache, params_hash, sha256_file  # noqa: F401
from .run import OcrError, Run  # noqa: F401

__version__ = "1.0.0"

__all__ = [
    "Run",
    "OcrError",
    "EngineError",
    "EngineUnavailable",
    "EngineFailed",
    "PageTimeout",
    "PageOutOfRange",
    "PageCache",
    "params_hash",
    "sha256_file",
    "engine_status",
    "engine_available",
    "extract_page",
    "cancel_active",
]
