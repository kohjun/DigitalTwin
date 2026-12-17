# 여러 촬영 구간을 하나의 공간으로 복원하기

## 촬영과 목록 저장

1. `/design/new?method=photo&guide=1`에서 영상 점검을 마치고 **여러 구간 연결**을 펼친다. 첫 영상의 종료 지점과 다음 영상의 시작 지점에서 같은 문틀이나 기둥, 바닥 무늬가 충분히 보이도록 실제로 이동하며 촬영한다. 사람과 민감한 화면은 피한다.
2. 재생 위치로 시작과 끝을 지정하거나 시간을 직접 입력하고 **구간 담기**를 누른다. 구간은 2~8개, 각 0.8~30초다. 같은 파일의 시간 범위는 중복할 수 없다. 서로 다른 파일은 각기 다른 이름으로 한 폴더에 모은다.
3. **복원 목록 저장**으로 파일명과 시각만 담긴 `capture-plan.json`을 받는다. 목록과 원본, 결과물 모두 로컬에서 관리한다. 이 단계는 자동 학습 요청을 보내지 않는다.

## 로컬에서 경로 검증

프로젝트 루트의 PowerShell에서 실행한다. Python 3.13 환경에 NumPy와 pycolmap 4.2.1이 필요하며 FFmpeg를 PATH에서 찾을 수 있어야 한다. 아래 예시는 기존 조인어스 자료와 설치된 도구 경로를 사용한다. 새 공간은 목록과 원본 폴더를 교체하고 새 작업 경로를 지정한다.

```powershell
$env:PYTHONUTF8 = '1'
$python = 'var/gs11/venv/Scripts/python.exe'
$brush = 'var/gs11/brush/brush_app.exe'
$plan = 'var/gs13/manifest.json'
$videos = 'spikes/indoor_lookdev/input'
$work = 'var/gs13/rebuild'
& $python tools/multi_capture_sfm.py $plan $videos "$work/dataset"
if ($LASTEXITCODE) { throw 'Check the reconstruction report before continuing.' }
& $python tools/pack_reconstruction.py "$work/dataset" "$work/survey.gmap"
```

`/examples/capture/reconstruction`에서 **복원 파일 열기**로 survey.gmap을 선택한다. 각 구간의 촬영 경로를 회전해 보고, 구간마다 연결된 사진 수와 공통 지점 수를 확인한다. 실선은 관측된 카메라 경로를 따라 표시한다. 점선은 선택한 구간과의 공통 지점이 확인된 연결을 뜻한다. 빈 영역이 통행 가능한지는 판단할 수 없다.

- 구간당 최대 16장을 추출하고 완전히 같은 프레임을 제거한다. 카메라 설정은 같은 원본 파일 안에서 공유하고 파일 사이에는 별도로 추정한다.
- 한 구간에 등록된 사진이 4장 이상이어야 한다. 두 구간 각각 최소 3개의 화면에 걸쳐 공통 3D 지점이 24개 이상 필요하다. 지점은 두 구간을 합쳐 최소 3장의 관측을 가지며 오차가 3픽셀 이하여야 한다. 이는 이 프로젝트의 초기 선별 기준이다.
- 여러 묶음이 독립적으로 나뉘면 가장 많은 구간을 포함한 묶음을 사용한다. 동률일 때는 등록 사진 수와 복원 지점 수로 판단한다. 나머지는 report.json 및 뷰어에서 연결 보류로 나타난다. 연결 자체가 불가능하면 보고서만 남기고 종료한다. 공통 지점을 더 담아 재촬영한 뒤 새 폴더에서 시도한다.
- 거리와 크기는 실측값으로 보정하기 전까지 상대 좌표다. 재투영 오차는 화면에 투영된 특징점의 오차이고 실제 길이의 정확도를 보증하지 않는다.

## 하나의 3DGS 모델 학습과 열기

검수한 데이터셋을 Brush 0.3.0으로 한 번 학습한다. 모바일 이동용으로 500회, 정지용으로 3,000회 결과를 사용한다.

```powershell
& $brush "$work/dataset" --total-steps 3000 --max-resolution 1024 --max-splats 200000 --refine-every 40 --growth-select-fraction 0.15 --growth-stop-iter 2200 --sh-degree 0 --export-every 500 --export-path "$work/trained" --export-name 'export_{iter}.ply'
if ($LASTEXITCODE) { throw 'Brush training failed.' }
& $python tools/pack_reconstruction.py "$work/dataset" "$work/scene.gmap" --ply "$work/trained/export_3000.ply" --preview "$work/trained/export_0500.ply"
```

같은 데이터셋으로 학습한 두 PLY를 사용한다. **복원 파일 열기**로 scene.gmap을 열고 사진을 왼쪽으로 밀거나 슬라이더와 이전·다음 버튼으로 촬영 위치를 고른다. **실제 촬영**은 렌즈 왜곡을 보정한 등록 사진을 보여 준다. **3D 복원**에서는 이동 중 같은 사진을 표시하고 멈추면 해당 위치와 방향에서 전체 가우시안 모델을 깊이 순으로 다시 정렬해 기준 사진과 합성한다. 촬영 경로 밖으로 자유 이동할 수는 없다.

기본 패키지는 등록 사진과 카메라 회전을 경로 순서로 보관한다. 기존 파일이나 `--reference-only`로 만든 파일은 구간별 대표 위치에서만 비교할 수 있다. 모델 한도는 96 MiB다. 파일에는 촬영 이미지와 위치가 포함되므로 고객 원본과 동일하게 취급한다.

개발 서버의 `/examples/capture/reconstruction?scene=joinus` 예제는 Git 제외 경로 `var/gs13/joinus-path.gmap`을 먼저 읽고 파일이 없으면 `var/gs13/joinus.gmap`을 읽는다. 검수한 예제는 1~3구간 32곳을 연결하고 촬영 공백 뒤의 4구간 10곳을 분리한다. 전체 경로에는 흔들린 사진 6장의 위치도 남아 있다. 직접 연 파일은 구간 사이의 연속성을 가정하지 않는다.
