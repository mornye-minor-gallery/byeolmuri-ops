# 별무리 운영 자동화

Play 장애를 조회해 SQLite에 저장하고, 새 장애와 집계 변경을 Redis Streams로 발행한다. FastAPI에서 수집 상태와 설정을 확인하고 수동 수집을 접수할 수 있다. 전체 목표와 이슈 게시 정책은 [설계 문서](architecture.md)에 있다.

[별무리 옵스](https://byeolmu.li/ops/)는 팀 인증 뒤 OCI의 FastAPI에서 서빙된다. 관리 설정은 Google 운영자 세션을 요구한다.

## 로컬 검증

Python 3.12와 uv로 서버를 실행한다. 옵스의 React·Tailwind 화면은 Node 22.12 이상에서 빌드한다.

```bash
npm --prefix frontend ci
npm --prefix frontend run build
```

Vite는 `site/ops/dashboard/`에 정적 번들을 생성하고 FastAPI가 같은 출처에서 제공한다. 배포에는 이 번들이 포함된다.
화면 배치는 oMLX v0.8.3의 [관리자 헤더](https://github.com/jundot/omlx/blob/v0.8.3/apps/omlx-web/omlx_web/templates/dashboard/_navbar.html)와 [상태 카드](https://github.com/jundot/omlx/blob/v0.8.3/apps/omlx-web/omlx_web/templates/dashboard/blocks/_serving_stats.html)를 기준으로 삼는다.

```bash
uv sync
uv run --locked python -m pytest -q
uv run --locked python -m byeolmuri_ops collect --schedule --fixture fixtures/play-568.json
uv run --locked python -m byeolmuri_ops incidents
uv run --locked python -m byeolmuri_ops link-issue apps/com.byeolmuri.app/synthetic-568 568
uv run --locked python -m byeolmuri_ops status
```

샘플은 #568을 바탕으로 만든 합성 데이터다. SQLite의 이슈 연결은 기존 GitHub 이슈 번호를 로컬에 기록한다. 실제 Play 장애 ID를 확인한 뒤 운영 DB에 그 ID를 연결한다.

`BYEOLMURI_OPS_DB`로 SQLite 경로를 지정할 수 있다. 기본 경로는 `.state/ops.sqlite3`다. Play 운영 데이터와 샘플에는 서로 다른 DB 경로를 사용한다. Redis가 준비되면 `BYEOLMURI_REDIS_URL`을 환경에 설정한 뒤 발행한다.

```bash
uv run --locked python -m byeolmuri_ops publish
```

기본 스트림은 `byeolmuri:incidents`다. 메시지에는 `event_id`, `kind`, JSON `payload`가 있다. DB에 남은 미발행 작업은 다음 실행에서 재시도한다. Redis가 메시지를 받은 직후 발행기가 종료되면 같은 이벤트가 재전달될 수 있으므로 소비자는 `event_id`로 중복을 처리하고 SQLite에서 현재 이슈 연결을 확인한다.

## 관리 API

Google Cloud에서 **Web application** 유형의 OAuth 클라이언트를 만든다. 루프백에서 테스트하는 구성의 **Authorized redirect URI**는 `http://127.0.0.1:8765/ops/auth/callback`이다. 서버를 팀 도메인에 연결할 때는 `https://byeolmu.li/ops/auth/callback`을 등록한다. [Google OAuth 웹 서버 설정](https://developers.google.com/identity/protocols/oauth2/web-server)

| 환경 변수 | 값 |
| --- | --- |
| `BYEOLMURI_GOOGLE_CLIENT_ID` | Google 웹 클라이언트 ID |
| `BYEOLMURI_GOOGLE_CLIENT_SECRET` | 같은 클라이언트의 비밀값 |
| `BYEOLMURI_GOOGLE_REDIRECT_URI` | Google Cloud에 등록한 콜백 주소 |
| `BYEOLMURI_SESSION_SECRET` | 세션 서명에 사용하는 별도 난수. `python3 -c 'import secrets; print(secrets.token_urlsafe(32))'`로 생성한다. |

비밀값은 실행 환경에서 관리한다. 설정이 없으면 운영자용 경로는 `503`을 반환한다. 일부 환경 변수만 설정하면 시작할 때 누락된 이름을 알려준다.

```bash
uv run --locked uvicorn byeolmuri_ops.api:app_from_env --factory --host 127.0.0.1 --port 8765 --no-access-log
```

OCI에서는 FastAPI를 루프백에 바인딩한다. Nginx는 팀 인증을 통과한 `/ops/` 요청을 FastAPI에 전달한다. 팀 인증을 통과한 사용자는 Google에서 이메일을 인증한 계정으로 운영자 세션을 발급받는다. 루트 관리 API와 `/docs`는 SSH 터널에서 사용할 수 있다. API와 CLI는 같은 DB 경로를 사용한다. `--no-access-log`를 적용해 OAuth 콜백의 쿼리 문자열이 접근 로그에 찍히지 않도록 한다.

브라우저에서 `http://127.0.0.1:8765/ops/`를 열어 Google 계정으로 로그인한다. 계정 선택 후 운영 개요로 돌아온다. 8시간 세션은 서명된 HttpOnly 쿠키에 저장하며 Google 토큰은 보관하지 않는다. 세션을 사용하는 쓰기 요청은 콜백과 같은 출처의 `Origin` 헤더를 보내야 한다. 로그인 주소에서 `localhost`와 `127.0.0.1`을 혼용하면 쿠키가 전달되지 않는다.

| 요청 | 동작 |
| --- | --- |
| `GET /health/live` | 로그인 없이 프로세스 응답 여부를 확인한다. |
| `GET /ops/auth/session` · `POST /ops/auth/logout` | 현재 로그인 계정을 확인하거나 이 브라우저의 세션 쿠키를 지운다. |
| `GET /health` | 실제 Play 조회가 마지막으로 성공한 시각, 최근 실행 결과, Redis 연결, SQLite 발행 대기를 확인한다. 활성 수집이 1시간 동안 성공하지 않거나, 발행 대기가 15분을 넘거나, Redis 또는 최근 발행에 오류가 있으면 `503`을 반환한다. |
| `GET /config` · `PATCH /config` | `collection_enabled`와 `lookback_hours`를 조회하거나 바꾼다. 변경 사항은 다음 수집 시작에 반영된다. |
| `POST /runs` | `Idempotency-Key` 헤더로 수집을 접수하고 `202`와 실행 ID를 반환한다. 지원 작업은 `collect`다. |
| `GET /runs/{id}` | 실행의 현재 상태와 수집 결과를 조회한다. |

대시보드의 `GET /ops/api/observations`는 마지막 성공한 실제 Play 실행과 그 실행의 크래시를 읽는다. 성공한 빈 집계는 빈 배열이며, 집계 이력이 없거나 이전 배포에서 수집한 실행만 있으면 크래시 목록은 `null`이다. 다음 실제 Play 수집에서 대시보드 집계가 기록된다. 빌드 입력의 최근 게시 버전은 같은 도메인의 보관함 카탈로그를 조회한다.

운영 브라우저는 Google 운영자 세션으로 `GET /ops/api/health`, `GET /ops/api/config`, `GET /ops/api/runs`, `GET /ops/api/incidents`를 호출한다. 최근 실행은 최신 20개를 반환한다. 대시보드의 상태 API는 Redis 연결 실패 같은 운영 상태도 본문에 표시할 수 있도록 HTTP 200으로 읽는다. 웹의 수집 설정 변경과 수동 실행은 준비 중이며, `?mock=healthy` 같은 미리보기 주소에서만 수집 조작을 체험할 수 있다.

수동 수집을 검증하려면 `/docs`에서 `POST /runs`에 `Idempotency-Key: local-check-568`을 넣어 접수한 뒤 `uv run --locked python -m byeolmuri_ops collect --fixture fixtures/play-568.json`을 실행한다.

수집 CLI는 실행 한 번마다 대기 요청 하나를 처리한다. `--schedule`은 15분 구간당 예약 요청을 한 번 등록하며 대기 중인 수동 요청이 있으면 그 요청을 사용한다. 실제 조회는 Play Console의 앱 조회 권한이 있는 Google Application Default Credentials 환경에서 `collect --schedule --play com.byeolmuri.app`로 실행한다.

## 서비스 연결

`/ops/`의 **Play 크래시 수집**에서 연결 대상과 마지막 실제 수집 성공 시각을 확인한다. OCI에서는 수집 워커가 Google 자격 증명을 사용한다. `POST /ops/api/integrations/play/check`는 관리 API에 Google 자격 증명을 설정한 환경에서 Play 오류 이슈를 한 페이지 조회한다. 이슈가 0건이어도 조회 권한은 확인되며, 확인 요청은 수집 이력이나 Redis 발행 대기를 만들지 않는다. 운영 화면은 워커의 마지막 성공 시각을 표시한다. 서비스 계정의 별무리 앱 읽기 권한은 Play Console 관리자가 부여한다.

| 환경 변수 | 용도 |
| --- | --- |
| `BYEOLMURI_GITHUB_APP_CLIENT_ID` | 조직에서 만들고 `PetAI`에 설치한 GitHub App의 클라이언트 ID |
| `BYEOLMURI_GITHUB_APP_PRIVATE_KEY_FILE` | 런타임에서 읽을 App 비공개 PEM 파일의 경로 |
| `BYEOLMURI_DISCORD_WEBHOOK_KEY` | Discord URL을 암호화하는 키. `uv run --locked python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'`로 생성한다. |

환경 변수를 배포 서비스에 주입한다. 로컬 `.env`를 쓸 때는 `uv run --locked --env-file .env uvicorn …` 형태로 로드한다. 웹훅 URL은 `/ops/`에서 등록한다. 서버는 Discord에서 유효한 수신 웹훅인지 확인한 뒤 암호화해 SQLite에 저장한다. 화면에는 이름만 표시한다. 알림 워커를 연결할 때도 같은 DB와 암호화 키를 사용한다.

GitHub App은 조직에 설치하고 저장소 선택에서 `PetAI`만 지정한다. `Issues: Read and write` 권한을 준다. 화면의 **권한 확인**은 해당 저장소로 범위를 제한한 설치 토큰을 발급하고 Issues가 켜져 있는지 조회한다. **테스트 알림 보내기**는 저장된 Discord 웹훅에 테스트 메시지 한 건을 전송한다. [GitHub App 설치 인증](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation)

## 분석 에이전트

운영자로 로그인하고 `/ops/`의 **분석 에이전트**에서 등록 이름, 제공자, 모델 ID를 입력한다. OpenAI와 Gemini는 각 제공자의 공식 주소를 사용한다. OpenAI 호환 서버는 OCI 설정에 허용된 Base URL을 입력한다. 세 옵션의 분석 연결 형식은 Chat Completions다. API 키는 암호화해 저장하며 화면과 API 응답에는 키 등록 여부만 표시한다. [OpenAI API](https://developers.openai.com/api/reference/resources/models/methods/list), [Gemini 호환 API](https://ai.google.dev/gemini-api/docs/openai)

| 환경 변수 | 용도 |
| --- | --- |
| `BYEOLMURI_QWEN_OCI_BASE_URL` | OCI에서만 접근하는 Qwen `/v1` Base URL. 설정하면 **OCI Qwen 불러오기**에 주소와 모델 ID가 채워진다. |
| `BYEOLMURI_AGENT_COMPATIBLE_BASE_URLS` | 추가 OpenAI 호환 Base URL의 허용 목록. 여러 주소는 쉼표로 구분한다. |
| `BYEOLMURI_AGENT_API_KEYS_KEY` | 모델별 API 키에 사용하는 Fernet 키. Discord 암호화 키와 별도로 생성한다. 키가 필요한 제공자는 HTTPS 주소를 사용한다. |

**모델 목록 확인**은 선택한 서버의 `GET /models`에서 등록 모델 ID를 대조한다. OCI 전용 경로는 OCI에서 확인한다. 저장과 확인 모두 추론을 실행하거나 다른 제공자로 자동 전환하지 않는다. `uv run --locked python -m byeolmuri_ops agents list`와 `… agents check <등록 이름>`으로 같은 설정을 확인할 수 있다. `agents register --help`에서 CLI 등록 인수를 확인한다.

## 장애 분석 소비자

`uv run --locked python -m byeolmuri_ops analyze`는 수집과 같은 SQLite와 Redis를 사용해 한 배치의 이벤트를 처리한다. 첫 실행은 스트림에 이미 들어온 이벤트부터 읽는다. GitHub App 읽기 토큰으로 PetAI의 열린·닫힌 이슈를 대조하고, 장애 ID나 구체적인 함수명이 일치하면 검토 후보를 저장한다. 후보가 없는 장애는 등록된 `qwen-oci`에서 이슈 초안을 작성한다.

크래시·이슈 화면의 장애 상세에서 기존 이슈 후보·초안·재시도 사유를 볼 수 있다. 결과가 저장된 이벤트는 Redis에 처리 완료를 표시하며, 실패한 이벤트는 다음 실행에서 재시도한다. 초안과 후보는 장애별로 하나씩 유지한다.

## 자동 이슈 등록과 알림

`uv run --locked python -m byeolmuri_ops publish-issues`는 SQLite의 분석 결과로 게시와 알림을 한 차례 처리한다. Play 장애 ID가 일치하면 기존 이슈에 연결한다. 유사 후보가 있는 건은 보류한다. 기본 정책은 영향 사용자 추정치 2명 이상인 최신 Play 크래시의 Qwen 초안을 최근 24시간 동안 최대 2건까지 등록한다. 상한에는 등록을 확인 중인 작업도 포함한다.

옵스에서 **설정 → 이슈 정책**을 열어 자동 등록 여부, 최소 영향 사용자 수, 24시간 상한을 바꾼다. 영향 미리보기는 현재 관측 데이터의 등록 후보와 남은 상한을 계산한다. 워커는 실행할 때 GitHub에서 중복을 다시 대조한다. 저장한 정책은 SQLite에 기록되며 다음 발행 워커 실행부터 적용된다. 자동 등록을 꺼도 이미 시작한 등록의 결과 확인과 기존 이슈의 Discord 알림은 계속 처리한다.

GitHub 생성 결과가 불확실하면 다음 실행에서 본문의 Play 장애 ID를 대조한다. 생성 번호를 SQLite에 저장한 뒤 Discord에 이슈 링크를 보낸다. 전송 거절은 다음 실행에서 재시도하며, 응답을 잃은 전송은 확인 대기로 남긴다. 크래시 상세에서 GitHub와 Discord의 처리 상태를 볼 수 있다.
