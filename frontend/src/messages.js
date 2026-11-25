// Server error codes → operator-facing Korean text.
const MESSAGES = {
  network_unreachable: "운영 서버에 연결할 수 없습니다.",
  request_failed: "요청을 처리하지 못했습니다. 잠시 후 다시 시도하세요.",
  operator_login_required: "운영자 로그인이 필요합니다.",
  operator_origin_required: "같은 출처의 요청만 허용됩니다. 페이지를 새로고침한 뒤 다시 시도하세요.",
  google_login_unconfigured: "운영 서버에 Google 로그인이 아직 설정되지 않았습니다.",
  google_login_unavailable: "Google 로그인 서버에 연결하지 못했습니다. 잠시 후 다시 시도하세요.",
  google_login_rejected: "Google 로그인 응답을 확인하지 못했습니다. 다시 로그인하세요.",
  google_identity_unverified: "Google에서 인증된 이메일을 확인하지 못했습니다.",

  discord_storage_unconfigured: "서버에 웹훅 암호화 키를 설정해 주세요.",
  discord_webhook_url_invalid: "Discord의 웹훅 URL을 그대로 붙여넣어 주세요.",
  discord_webhook_input_too_large: "웹훅 URL이 너무 깁니다.",
  discord_webhook_http_404: "이 URL의 웹훅을 Discord에서 찾을 수 없습니다.",
  discord_webhook_not_incoming: "텍스트 채널의 수신 웹훅 URL을 사용해 주세요.",
  discord_webhook_not_registered: "먼저 웹훅을 등록해 주세요.",
  discord_storage_key_mismatch: "저장된 웹훅을 읽을 수 없습니다. 서버의 암호화 키를 확인해 주세요.",
  discord_stored_webhook_invalid: "저장된 웹훅 형식이 올바르지 않습니다. 다시 등록해 주세요.",
  discord_unavailable: "Discord에 연결하지 못했습니다. 잠시 후 다시 시도하세요.",
  discord_test_unconfirmed: "Discord 전송 결과를 확인하지 못했습니다. 다시 보내기 전에 채널을 확인해 주세요.",

  github_app_unconfigured: "서버에 GitHub App 클라이언트 ID와 비공개 키를 설정해 주세요.",
  github_issues_write_required: "GitHub App에 Issues 읽기 및 쓰기 권한을 부여해 주세요.",
  github_issues_read_required: "GitHub App의 이슈 조회 권한을 확인해 주세요.",
  github_issues_invalid_response: "GitHub 이슈 목록의 응답 형식을 확인할 수 없습니다.",
  github_installation_http_404: "PetAI 저장소에서 이 GitHub App을 찾을 수 없습니다.",
  github_app_key_unavailable: "서버에서 GitHub App 비공개 키를 읽을 수 없습니다.",
  github_issues_unavailable: "PetAI 저장소의 이슈 기능을 사용할 수 없습니다.",
  github_unavailable: "GitHub에 연결하지 못했습니다. 잠시 후 다시 시도하세요.",

  play_credentials_unavailable: "서버의 Play 수집용 서비스 계정 자격 증명을 확인해 주세요.",
  play_authentication_failed: "Google 인증에 실패했습니다. 서버의 수집용 자격 증명을 확인해 주세요.",
  play_http_401: "Play가 인증을 거부했습니다. 서버의 수집용 자격 증명을 확인해 주세요.",
  play_http_403: "Play에서 접근을 거부했습니다. 서비스 계정의 앱 읽기 권한과 Reporting API 활성화 상태를 확인해 주세요.",
  play_http_404: "Play에서 앱을 조회할 수 없습니다. 앱 패키지와 읽기 권한을 확인해 주세요.",
  play_http_429: "Play 조회 한도에 도달했습니다. 잠시 후 다시 시도하세요.",
  play_check_unavailable: "Play 조회에 실패했습니다. 잠시 후 다시 시도하세요.",

  agent_not_found: "등록된 에이전트를 찾을 수 없습니다.",
  agent_id_invalid: "등록 이름에는 영문 소문자, 숫자, 하이픈을 쓸 수 있습니다.",
  agent_configuration_invalid: "제공자와 모델 ID를 확인해 주세요.",
  agent_input_too_large: "입력값이 너무 깁니다.",
  agent_base_url_invalid: "Base URL 형식을 확인해 주세요.",
  agent_base_url_required: "Base URL을 입력해 주세요.",
  agent_base_url_unapproved: "서버에서 이 Base URL의 사용을 허용해야 합니다.",
  agent_provider_url_fixed: "이 제공자의 주소는 바꿀 수 없습니다.",
  agent_api_key_required: "이 제공자의 API 키를 입력해 주세요.",
  agent_api_key_https_required: "API 키를 쓰려면 HTTPS 주소가 필요합니다.",
  agent_key_storage_unconfigured: "서버에 API 키 암호화 설정이 필요합니다.",
  agent_key_storage_mismatch: "저장된 키를 읽을 수 없습니다. 서버 암호화 설정을 확인해 주세요.",
  agent_models_http_401: "등록된 API 키로 인증할 수 없습니다.",
  agent_models_http_403: "서버가 모델 목록 조회를 거부했습니다. 네트워크 권한을 확인해 주세요.",
  agent_models_unreachable: "모델 서버에 연결하지 못했습니다.",
  agent_models_response_invalid: "모델 목록 응답 형식을 확인할 수 없습니다.",
  agent_models_response_too_large: "모델 목록 응답이 너무 큽니다.",
  agent_qwen_not_registered: "qwen-oci 에이전트를 등록해 주세요.",
  agent_qwen_endpoint_unconfigured: "서버에 OCI 전용 Qwen 주소를 설정해 주세요.",
  agent_draft_unreachable: "Qwen에 연결하지 못했습니다.",
  agent_draft_response_invalid: "Qwen에서 유효한 초안을 받지 못했습니다.",
  agent_draft_response_too_large: "Qwen 초안 응답이 너무 큽니다.",

  run_not_found: "실행 기록을 찾을 수 없습니다.",
  publication_existing_candidate: "같은 장애일 수 있는 기존 GitHub 이슈가 있습니다.",
  publication_low_impact: "집계 구간의 영향 사용자 추정치가 설정한 최소 인원보다 적습니다.",
  publication_disabled: "이슈 정책에서 새 이슈 자동 등록이 꺼져 있습니다.",
  publication_daily_limit: "최근 24시간 등록 상한 또는 미확정 등록 한도에 도달했습니다.",
  publication_non_play: "Google Play에서 실제 수집된 장애가 필요합니다.",
  publication_not_crash: "현재 자동 등록 대상은 Play 크래시입니다.",
  publication_insufficient_evidence: "Play 원문 링크, 최신 관측 버전, 오류 위치를 확인해 주세요.",
  publication_invalid_window: "집계 구간 또는 마지막 관측 시각을 읽을 수 없습니다.",
  publication_stale_window: "최신 24시간 이내의 수집 구간을 기다리는 중입니다.",
  github_issue_unconfirmed: "GitHub에서 생성 여부를 확인 중입니다.",
  discord_issue_unconfirmed: "Discord가 메시지를 받았는지 확인할 수 없습니다.",
};

export function describe(error) {
  const code = typeof error === "string" ? error : error?.code;
  if (code && MESSAGES[code]) return MESSAGES[code];
  const draftHttp = /^agent_draft_http_(\d{3})$/.exec(code || "");
  if (draftHttp) return "Qwen 초안 요청이 실패했습니다 (HTTP " + draftHttp[1] + ").";
  const githubHttp = /^github_issues_http_(\d{3})$/.exec(code || "");
  if (githubHttp) return "GitHub 이슈 조회가 실패했습니다 (HTTP " + githubHttp[1] + ").";
  const sendHttp = /^(github|discord)_issue_http_(\d{3})$/.exec(code || "");
  if (sendHttp) return (sendHttp[1] === "github" ? "GitHub 등록" : "Discord 전송") + "에 실패했습니다 (HTTP " + sendHttp[2] + ").";
  if (typeof code === "string" && /^[A-Z]\w*(Error|Exception)$/.test(code)) {
    return "수집기 내부 오류 (" + code + ")";
  }
  return MESSAGES.request_failed;
}
