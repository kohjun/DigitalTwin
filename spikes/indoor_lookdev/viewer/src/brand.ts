/**
 * 화면에 보이는 공간 이름. 공개 저장소에는 실제 고객 공간 이름을 넣지 않습니다.
 * 데모 배포 때는 git에서 제외되는 `.env.local`에 `VITE_VIEWER_BRAND=공간 이름`을 넣어 바꿉니다.
 */
export const BRAND: string = (import.meta.env.VITE_VIEWER_BRAND as string | undefined)?.trim() || '샘플 공간'
