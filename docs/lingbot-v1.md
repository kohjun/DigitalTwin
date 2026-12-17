# 조인어스 원본 영상으로 LingBot-Map V1 검증하기

원본 영상에서 카메라 위치·방향, 상대 깊이와 색상 점군을 구하는 로컬 실험이다. 기본 웹 뷰어, COLMAP 데이터셋과 3DGS 모델을 변경하지 않는다. 실측 길이와 통행 가능 영역은 따로 검증해야 한다. 전체 영상에 사람이 포함될 수 있으므로 결과는 로컬에만 보관한다.

## 재현 환경

- Windows, Python 3.13, NVIDIA CUDA BF16 지원 GPU, FFmpeg. 프로젝트 루트 PowerShell에서 실행한다.
- [V1 소스](https://github.com/Robbyant/lingbot-map/tree/d35a78c3c90c80fee3bbbdb2935911d48a9fe480)를 `var/lingbot-v1/source`에 둔다.
- [기본 체크포인트](https://huggingface.co/robbyant/lingbot-map/blob/832df2c9083d335a0b0eb02859a35ae577ad37ed/lingbot-map.pt)를 `var/lingbot-v1/lingbot-map.pt`에 둔다. 추론 전에 SHA-256을 검사한다.
- `uv venv --python 3.13 var/lingbot-v1/venv`로 새 환경을 만들고 아래 패키지를 한 번 설치한다.

```powershell
$env:PYTHONUTF8 = '1'
$py = 'var/lingbot-v1/venv/Scripts/python.exe'
uv pip install --python $py torch==2.8.0+cu128 torchvision==0.23.0+cu128 --index https://download.pytorch.org/whl/cu128
uv pip install --python $py einops scipy opencv-python tqdm huggingface_hub safetensors
```

## 추론 및 검수

```powershell
$env:PYTHONUTF8 = '1'
$py = 'var/lingbot-v1/venv/Scripts/python.exe'
$video = 'spikes/indoor_lookdev/input/KakaoTalk_20261123_162108192.mp4'
$out = 'var/lingbot-v1/padded'
& $py tools/test_lingbot_capture.py
if ($LASTEXITCODE) { throw 'Depth test failed' }
& $py tools/lingbot_capture.py $video $out --scale 8 --keyframe 1 --square --side 392
if ($LASTEXITCODE) { throw 'Inference failed' }
& $py tools/review_lingbot.py $out --video
if ($LASTEXITCODE) { throw 'Review failed' }
& var/gs11/venv/Scripts/python.exe tools/check_capture_poses.py var/gs13/dataset "$out/poses.json"
```

- 새 추론마다 다른 출력 폴더를 사용한다. 기본값은 3프레임 간격으로 최대 320장이다. 조인어스 30fps 영상은 22초 전체에서 220장을 읽는다. 선택한 설정은 224×392 화면 양옆에 84픽셀씩 흰 여백을 두고, 추론 후 여백을 제거하고 주점을 보정한다.
- 이 환경에서는 FlashInfer 없이 PyTorch SDPA를 사용한다. V1이 초기화 중 별도 DINOv2 경로가 비어 있다는 경고를 낼 수 있다. 이후 전체 체크포인트를 `strict=True`로 읽으므로 누락되거나 일치하지 않는 가중치가 있으면 추론을 중단한다.
- `poses.json`은 원본 시각, OpenCV 기준 카메라→세계 변환과 내부 파라미터를 담는다. `rgbd.npz`는 BGR, 깊이, 신뢰도를 담은 검수용 중간 파일이다. 이 파일을 제거하면 다시 검수하려면 추론부터 실행해야 한다.
- `preview.mp4`와 `depth.png`는 원본과 상대 깊이를 비교한다. 밝은 곳이 가깝다. 영상 전체에 같은 색 범위를 적용한다.
- `cloud.ply`는 4픽셀 간격으로 샘플링하고 신뢰도 하위 30%와 깊이 경계를 제외한다. 앞뒤 3개 샘플만큼 떨어진 두 화면 중 하나 이상에서 깊이 차이가 5% 이내인 점을 남긴다. `quality.json`의 support는 상대 화면 안에 투영된 후보 중 이 조건을 만족한 비율이다. 같은 모델의 내부 일관성 지표이므로 실제 거리 정확도로 해석할 수 없다.
- `map.png`와 `oblique.png`는 첫 카메라 축을 기준으로 위쪽과 사선에서 본 점군이다. 노란 선은 카메라 경로, 연두색은 시작, 주황색은 종료 지점이다. 바닥 수평과 축척은 미보정이다.
- COLMAP 비교는 기존 4개 구간의 등록 시각만 사용한다. 시간 보간 후 위치는 한 번의 유사 변환으로 정렬하고, 회전은 같은 구간 내 인접한 두 시점의 변화량을 비교한다. 어느 방법도 실측 정답이 아니다.

## 2026-12-05 조인어스 원본 비교

모든 실행은 초기 8장과 16장 윈도우를 사용했다. 위치 차이는 COLMAP에 등록된 48개 위치의 최대 간격으로 정규화한 RMSE다. 회전은 구간 내 44쌍의 상대 회전 차이 중앙값이다. 패딩 실험은 유효 해상도도 달라지므로 여백만의 효과로 해석할 수 없다.

| 입력 설정 | 깊이 일치율 중앙값 | 위치 차이 | 회전 차이 | 추론 시간 |
|---|---:|---:|---:|---:|
| 294×518 세로 | 71.6% | 18.43% | 2.06° | 77.6초 |
| 294×518, 기준 프레임 간격 2 | 69.9% | 18.19% | 1.96° | 79.9초 |
| 392×392 여백 포함 | 77.4% | 18.21% | 1.93° | 89.2초 |
| 518×294 회전 후 복구 | 32.5% | 11.45% | 3.83° | 90.6초 |

여백 포함 결과를 검수용으로 선택했다. 회전 실험에서는 위치 수치가 작아졌지만 전체 경로가 뒤엉켰다. 여백 방식도 12초와 16초 부근에 깊이 불일치가 크고 점군에 빈 곳이 있으므로 실측 설계, 통행 판정, 자유 이동용 모델에 직접 적용하지 않는다. 원본과 선정한 결과를 보관하고 나머지 실험은 비교 자료만 남겼다.
