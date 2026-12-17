# 실촬영 공간 체험

조인어스 통로에서 찍은 세로 영상의 한 구간을 재구성한 로컬 예제다. 카메라의 실제 이동 방향과 촬영 당시 화각을 사용한다. 길이 단위는 SfM 상대 좌표다. 도면 실측, 가구 충돌 검사, 행사 수용 인원 계산에는 사용할 수 없다.

## 새 영상 촬영과 점검

1. `/design/new?method=photo&guide=1`에서 통로, 방 안, 야외 중 하나를 고른다. 숫자 순서로 이동하면서 녹색 부채꼴 방향을 촬영한다. 다른 사람이 보이지 않는 시간대를 선택하고 이동할 길을 먼저 살핀다.
2. **영상 촬영**은 기기의 후면 카메라를 요청한다. 기기에서 파일 선택 창이 열리면 기본 카메라 앱에서 촬영한 영상을 **영상 선택**으로 연다. 1배 렌즈와 일정한 높이를 유지하고, 한 구간에 10~20초를 권장한다.
3. 브라우저는 한 번에 최대 30초를 0.5초 간격으로 점검한다. 밝기와 윤곽, 화면 변화의 연속성을 비교해 2~5초 길이의 후보 구간을 제안한다. 이 수치는 현재 제품의 경험적 기준이다. 회전과 실제 평행 이동, 움직이는 물체를 정확히 구별하거나 카메라 위치를 검증할 수 없다.
4. 세 장면을 눌러 공통 바닥 지점과 가림, 개인정보를 직접 확인한다. **점검 기록 저장**은 기록과 추천 시각만 JSON으로 저장한다. 원본 영상은 사용자가 따로 보관해야 한다. 편집 권한이 있으면 **세 장면으로 공간 초안 만들기**로 이동한다. 다음 화면에서 **담은 3장면 분석**을 누를 때 선택된 이미지가 서버로 전달된다.
5. 편집용 공간 초안과 3DGS 학습은 별도 경로다. 아래 오프라인 복원을 진행할 때 점검 기록의 `segment.start`를 시작 초로, `segment.end - segment.start`를 길이로 참고한다. 영상이 바뀌면 등록 결과를 확인하고 기준 프레임도 새로 고른다.

## 로컬 실행

개발 서버에서 `/cases/joinus`의 **실촬영 공간 체험**을 연다. 화면을 좌우로 밀거나 슬라이더에 초점을 두고 방향키를 누른다. **기준 위치**는 가운데로 돌아간다. **촬영 원본**은 같은 기준 카메라로 렌즈 왜곡을 보정한 영상 프레임이다. 입체 보기로 돌아가면 직전 위치를 유지한다.

다른 기기에서 사용하려면 `/examples/capture`의 **파일 열기**에서 직접 만든 .gscene 파일을 선택한다. 브라우저가 로컬에서 읽는다. 이 파일에는 실제 사진과 공간 데이터가 모두 들어 있으므로 촬영본과 같은 기준으로 취급한다. 배포 빌드에서는 조인어스 모델을 자동으로 제공하지 않는다.

## 재현

Python 3.13, numpy, pycolmap 4.2.1, FFmpeg, Brush v0.3.0 Windows CLI로 확인했다. 아래는 프로젝트 루트 PowerShell 기준이다. 영상은 한 장면이 끊기지 않고 카메라가 실제로 이동한 구간을 선택한다. 새 작업 폴더를 사용한다. 이미 존재하는 데이터셋과 출력 파일은 덮어쓰지 않는다.

```powershell
$env:PYTHONUTF8='1'
$work = 'var/gs11/rebuild'
$python = 'var/gs11/venv/Scripts/python.exe'
$brush = 'var/gs11/brush/brush_app.exe'
$video = 'spikes/indoor_lookdev/input/KakaoTalk_20261123_162108192.mp4'
& $python tools/joinus_sfm.py $video "$work/dataset" --start 6.6 --duration 2.8 --fps 10
if ($LASTEXITCODE) { throw 'SfM failed' }
& $brush "$work/dataset" --total-steps 5000 --max-resolution 1024 --max-splats 450000 --refine-every 40 --growth-select-fraction 0.15 --growth-stop-iter 3600 --sh-degree 0 --export-path "$work/trained" --export-every 500 --export-name 'export_{iter}.ply'
if ($LASTEXITCODE) { throw 'Brush failed' }
& $python tools/pack_gaussian_scene.py "$work/dataset" "$work/trained/export_5000.ply" "$work/joinus.gscene" --frame 00013.jpg --span 2 --travel 0.60 --preview "$work/trained/export_0500.ply"
```

생성물을 파일 열기로 검토한다. 로컬 조인어스 링크는 `var/gs11/joinus.gscene`을 읽는다. 원본과 결과물은 모두 Git에서 제외한다. 다른 영상이면 등록된 이미지 이름과 이동 폭을 다시 선정한다. 화면 전환, 빠른 회전, 움직이는 사람, 프로젝터 영상이나 거울은 잔상을 만들 수 있다.

## 표현 방식

- Brush의 0차 구면조화 색상, 불투명도, 위치와 회전 및 축별 크기를 읽는다. 기준 카메라 좌표계로 옮긴 3차원 공분산과 위치, RGBA를 가우시안당 40바이트로 묶는다. GSC1 헤더 뒤에 little-endian uint32 메타데이터 길이, UTF-8 JSON, 깊이 내림차순 정지용 레코드, 선택적인 이동용 레코드, 기준 JPEG가 이어진다.
- 방향이 고정된 카메라 평행 이동에서는 깊이 정렬 순서가 바뀌지 않는다. 카메라 중심은 기준 프레임과 앞뒤 두 프레임의 위치 사이를 각각 60%만 이동한다. 중간 깊이에서 시선을 안정화하고 각 타원의 깊이에서 기준 사진을 재투영해 디테일을 보강한다. 가려졌다가 드러나는 영역과 움직이는 물체에서는 오차가 남는다.
- WebGL 2에서 한 번의 인스턴스 드로우로 그린다. 이동 중에는 같은 학습의 500단계 결과를 사용하고, 멈추면 5,000단계 결과를 한 번 그린 뒤 연속 렌더링하지 않는다. 이 사진 기반 전용 뷰어는 기존 수채화 GLB 편집 및 시뮬레이션과 분리되어 있다.
