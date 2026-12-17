"""Prepare the shared release catalog and optionally initialize a new install's DB secrets."""

import argparse
import hashlib
import io
import json
import os
import secrets
import struct
import tarfile
import tempfile
from pathlib import Path, PureWindowsPath

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "apps/web/public/assets/props"
ARCHIVE = ROOT / "var/release/prop-catalog.tar"


def package(source: Path, output: Path, backup_files: dict | None = None) -> int:
    config = (source / "catalog.json").read_bytes()
    if backup_files is not None:
        if config != (SOURCE / "catalog.json").read_bytes():
            raise ValueError("백업 카탈로그와 같은 버전의 소스 코드를 선택하세요.")
        if hashlib.sha256(config).hexdigest() != backup_files["catalog/catalog.json"]["sha256"]:
            raise ValueError("백업 카탈로그의 체크섬이 다릅니다.")
    entries = json.loads(config)["entries"]
    names = sorted({entry["glb"] for entry in entries if entry.get("enabled", True)})
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=output.parent, delete=False) as tmp:
        pending = Path(tmp.name)
    try:
        with tarfile.open(pending, "w") as archive:
            manifest = tarfile.TarInfo("catalog.json")
            manifest.size = len(config)
            archive.addfile(manifest, io.BytesIO(config))
            for name in names:
                path = source / name
                if (PureWindowsPath(name).name != name or ":" in name or path.suffix.lower() != ".glb"
                        or path.is_symlink() or path.resolve().parent != source.resolve()):
                    raise ValueError(f"카탈로그의 로컬 GLB 이름을 확인하세요: {name}")
                with path.open("rb") as model:
                    size = os.fstat(model.fileno()).st_size
                    if size < 20 or model.read(12) != struct.pack("<4sII", b"glTF", 2, size):
                        raise ValueError(f"glTF 2.0 바이너리 헤더 또는 파일 크기를 확인하세요: {name}")
                    model.seek(0)
                    if backup_files is not None:
                        expected = backup_files["catalog/" + name]
                        if size != expected["size"] or hashlib.file_digest(model, "sha256").hexdigest() != expected["sha256"]:
                            raise ValueError(f"백업 GLB의 체크섬 또는 크기가 다릅니다: {name}")
                        model.seek(0)
                    member = tarfile.TarInfo(name)
                    member.size = size
                    archive.addfile(member, model)
        pending.replace(output)
    finally:
        pending.unlink(missing_ok=True)
    return len(names)


def init_secrets() -> Path:
    folder = Path(__file__).parent / os.environ.get("GROUNDPLAN_SECRETS_DIR", "../var/release/secrets")
    folder = folder.resolve()
    folder.mkdir(mode=0o700, parents=True, exist_ok=False)
    for filename in ("app-password", "db-admin-password"):
        path = folder / filename
        with path.open("x", encoding="ascii") as out:
            out.write(secrets.token_urlsafe(36))
        # Compose bind-mounts these files for two different container UIDs.
        # On the host their containing directory is private to the operator.
        path.chmod(0o444)
    return folder


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--init", action="store_true", help="새 설치용 DB 암호 두 개를 새 디렉터리에 생성")
    parser.add_argument("--from-backup", type=Path, help="지정한 통합 백업에서 배포용 공개 소품만 준비")
    args = parser.parse_args()
    source, records = SOURCE, None
    if args.from_backup:
        manifest = json.loads((args.from_backup / "manifest.json").read_bytes())
        if manifest["format"] != 1:
            parser.error("지원하는 DreyfussLab 통합 백업이 아닙니다.")
        source, records = args.from_backup / "catalog", manifest["files"]
    print(f"{package(source, ARCHIVE, records)} public GLBs -> {ARCHIVE}")
    if args.init:
        print(f"Initialized DB secrets in {init_secrets()}")
