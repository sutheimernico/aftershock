"""Reader and writer for the DOM1 array container (see engine/src/pack.rs)."""

import struct
from pathlib import Path

import numpy as np

DTYPES = [np.dtype("u1"), np.dtype("<i2"), np.dtype("<i4"), np.dtype("<f4"), np.dtype("<u2")]


def dumps(arrays: dict[str, np.ndarray]) -> bytes:
    head = [b"DOM1", struct.pack("<I", len(arrays))]
    body = []
    for name, values in arrays.items():
        values = np.ascontiguousarray(values)
        code = DTYPES.index(values.dtype.newbyteorder("<"))
        raw = values.tobytes()
        head.append(struct.pack("<16sII", name.encode(), code, len(values)))
        body.append(raw + b"\0" * (-len(raw) % 4))
    return b"".join(head + body)


def loads(data: bytes) -> dict[str, np.ndarray]:
    if data[:4] != b"DOM1":
        raise ValueError("not a domino pack")
    (count,) = struct.unpack_from("<I", data, 4)
    at = 8 + 24 * count
    out = {}
    for i in range(count):
        name, code, length = struct.unpack_from("<16sII", data, 8 + 24 * i)
        dtype = DTYPES[code]
        out[name.rstrip(b"\0").decode()] = np.frombuffer(data, dtype, length, at)
        at += -(-length * dtype.itemsize // 4) * 4
    return out


def save(path: Path, arrays: dict[str, np.ndarray]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(dumps(arrays))


def load(path: Path) -> dict[str, np.ndarray]:
    return loads(path.read_bytes())
