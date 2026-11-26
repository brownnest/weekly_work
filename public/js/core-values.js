// 공통 핵심가치·회사 표기 — 이 파일 한 곳에서만 관리한다.
// 핵심가치 '자유 · 소통 · 행복'은 회사 공식 핵심가치다(2026-11-24 사용자 결정). 표시 순서 = items 배열 순서.
// 화면에는 핵심가치를 배너 이미지 안에서만 한 번 표시한다(별도 텍스트 띠·앱 바 로고/제목 없음, 2026-11-24 배치 개선).
// 배너: /img/banner-wide.jpg(2560×160, @2x 5120×320, 문구 패널 + 창밖 배경 띠), /img/banner-scene.jpg(556×160, @2x, 인물 장면).
// 모두 /img/banner.jpg(원본 banner.png의 기둥 회사 표지를 지우고 나무 벽으로 메운 편집본, 2026-11-26 원익 로고 사인 제거)에서 Pillow로 합성했다.
// 이 파일의 CORE_VALUES는 배너 대체 텍스트(bannerAlt)에, BRAND·APP_TITLE은 브라우저 탭 제목에 쓴다.
export const CORE_VALUES = {
  title: '핵심가치',
  items: ['자유', '소통', '행복'],
  subtitle: '자유, 소통, 행복이 넘치는 우리들의 업무 공간',
};

// 회사 표기와 로고. 로고(logo*)는 현재 화면에 그리지 않는다(앱 바 제거). 다시 쓸 때를 위해 설정만 남겨 둔다.
export const BRAND = {
  companyName: '원익피앤이',
  appName: '경영관리본부 주간업무·일정관리',
  // 원익그룹 공식 CI(wonik.com /assets/images/common/logo-new.svg), 126×28
  logoSrc: '/img/wonik-logo.svg',
  logoAlt: 'WONIK 원익 로고',
  logoWidth: 126,
  logoHeight: 28,
};

export const APP_TITLE = `${BRAND.companyName} ${BRAND.appName}`;

// 배너 대체 텍스트(이미지에 들어 있는 문구와 장면을 옮긴다)
export function bannerAlt(values = CORE_VALUES, brand = BRAND) {
  return `핵심가치 ${values.items.join(' ')} — ${values.subtitle}. ${brand.companyName} 직원들이 원익 로고가 걸린 사무실에서 함께 웃으며 업무를 논의하는 모습`;
}
