"""Install the pinned Apache-2.0 Small model locally. No inference-time downloads.

Original: https://github.com/DepthAnything/Depth-Anything-V2#license
Export: https://huggingface.co/onnx-community/depth-anything-v2-small
Keep the binary in ignored storage. Retain the upstream license if redistributing.
"""

import hashlib
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen

REVISION = "4472b7362082ad9968fee890ca0f1e5aca36b93d"
URL = f"https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/{REVISION}/onnx/model.onnx"
SHA256 = "afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c"
SIZE = 99_060_839
MODEL = Path(__file__).resolve().parents[1] / "var/models/depth-anything-v2-small.onnx"


def install() -> None:
    MODEL.parent.mkdir(parents=True, exist_ok=True)
    if MODEL.exists():
        with MODEL.open("rb") as existing:
            if hashlib.file_digest(existing, "sha256").hexdigest() == SHA256:
                return
        raise ValueError(f"Unexpected model checksum. Move the existing file before retrying: {MODEL}")
    with TemporaryDirectory(dir=MODEL.parent) as stage:
        tmp_path = Path(stage) / "model.onnx"
        with tmp_path.open("w+b") as tmp, urlopen(URL, timeout=120) as response:
            while chunk := response.read(1024 * 1024):
                if tmp.tell() + len(chunk) > SIZE:
                    raise ValueError("Download exceeds expected model size")
                tmp.write(chunk)
            tmp.seek(0)
            if hashlib.file_digest(tmp, "sha256").hexdigest() != SHA256:
                raise ValueError("Downloaded model checksum mismatch")
        tmp_path.replace(MODEL)


if __name__ == "__main__":
    install()
    print(f"Verified {MODEL} (SHA-256 {SHA256})")
