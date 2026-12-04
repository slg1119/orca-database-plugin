# DB Explorer for Orca — 설계 (v1)

- 날짜: 2026-12-04
- 상태: 승인됨 (브레인스토밍에서 사용자가 결정한 내용 반영)
- 대상: Orca 데스크톱 앱 1.4.288 (로컬 설치본), Orca 플러그인 manifest format 2

## 1. 목표와 범위

DataGrip처럼 PostgreSQL, MySQL, Oracle 데이터베이스에 접속해 스키마를 탐색하고 SQL을 실행하는
Orca 플러그인을 만든다. Orca 공식 카탈로그에는 파일 기반 읽기 전용 SQLite Browser뿐이고, 서버 DB에
접속하는 플러그인은 없다.

### 결정 사항 (브레인스토밍)

| 질문 | 결정 |
| --- | --- |
| v1 DB | PostgreSQL + MySQL + Oracle (Oracle은 node-oracledb Thin 모드) |
| UI 구조 | `.orcadb` 파일 하나를 여는 **단일 탭** custom editor 안에 트리·콘솔 탭·결과 그리드 |
| 연결 정의 저장 | `.orcadb` 파일(공유, git 커밋 가능) + 개인 값은 플러그인 storage + 비밀번호는 OS 키체인 |
| 쓰기 문장 | 허용(auto-commit). 연결별 `readOnly` 플래그 |
| 네트워크 | 직접 TCP, TLS/SSL, SSH 터널(bastion) 모두 v1 |
| 결과 처리 | 워커 메모리 버퍼 + 페이지 전달(접근법 A). 테이블 뷰는 서버 쪽 페이징 |
| DataGrip에서 가져온 기능 | 공유/개인 설정 분리, 연결 색상, 위험 쿼리 확인, 커서 위치 문장 실행, 스키마 필터, 긴 쿼리 알림, 쿼리 히스토리, 레코드 뷰, 선택 셀 집계, 값 패널, Export(CSV/JSON/SQL INSERT/Markdown), 현재 스키마 전환 |

### 단계 (로드맵)

1. **v1 (이 문서)**: 연결 관리, 스키마 탐색, SQL 콘솔, 결과 그리드, 위 표의 기능 전부
2. **v1.1**: 셀 편집(변경분 SQL 미리보기 후 일괄 반영), CSV/JSON 가져오기, FK 따라 참조 행 이동
3. **v1.2**: 파라미터 바인딩 프롬프트, Explain plan 시각화, 결과 차트, ERD, 스키마 비교/DDL,
   Oracle `DBMS_OUTPUT`, 클라우드 탐색기
4. **v1.3**: Orca 에이전트용 MCP 서버(`contributes.mcpServers`, Orca ≥ 1.4.276)

v1.1 이후는 각자 별도 spec으로 다룬다.

### 비목표 (v1)

- 그리드 셀 직접 편집, 데이터 import, ERD, 스키마 비교, AI 기능
- MariaDB/MSSQL/SQLite 등 다른 DB (드라이버 인터페이스는 추가를 막지 않는다)
- 브라우저 클라이언트(`orca serve`) 지원: 워커와 isolated frame이 필요하므로 데스크톱 전용

### 지원 서버 버전

- PostgreSQL 12 이상
- MySQL 8.0 이상 (5.7과 MariaDB는 best-effort, 테스트하지 않음)
- Oracle Database 12.1 이상 (node-oracledb Thin 모드의 최소 요구 버전, `OFFSET … FETCH` 문법)

## 2. Orca 플랫폼 제약 (설계의 전제)

공식 문서(`stablyai/orca` `docs/reference/plugin-*.md`)와 타입(`resources/plugins/types/*.d.ts`)에서 확인했다.

- **네트워크는 `trusted-worker`의 Node 워커(`main`)만 연다.** 패널·에디터 프레임은 네트워크가
  완전히 막혀 있다(`orca-plugin-frame://`, 플러그인 폴더 밖 요청 거부).
- **custom editor는 파일에 묶인다.** 문서 내용만 받고 파일 경로는 모른다. 패널은 오른쪽 사이드바뿐이다.
- **프레임↔워커**: `orca.plugin.request(name, input, { timeoutMs })` ↔ `orca.panels.handle(name, handler)`.
  입력 64 KiB, 응답 1 MiB, 타임아웃 기본 30 s·최대 120 s. 워커→프레임 `orca.panels.post(event, payload, { panel })`는
  256 KiB, 10초에 200회. 요청 handler의 `context.panel.id`로 보낸 프레임에만 post할 수 있다.
- **저장소**: `storage:own`(JSON KV, 워커·프레임 공유), `secrets:own`(OS 키체인으로 암호화, `secrets.protection`이
  `unavailable`이면 `set` 실패), `notifications:show`.
- **워커 환경**: `PATH`, `HOME`, `SSH_AUTH_SOCK`, TLS 신뢰 변수(`NODE_EXTRA_CA_CERTS` 등)는 전달된다. 토큰류 환경 변수는 빠진다.
- **문서 세션**: `orca.document.session({ decode, encode, merge, debounceMs })` → `value`, `change(next)`,
  `onReplace(handler)`, `flush()`. 로드할 때 edit를 보내면 안 되고, 사용자가 바꿀 때만 보낸다.
- **크기 한도**: 플러그인 폴더 50 MiB·2,000파일, 에디터 entry 10 MiB, Orca가 트랜스파일하는 `.ts`는 파일당 1 MiB.
  우리는 미리 번들한 `.mjs`/`.js`를 커밋하므로 트랜스파일 한도는 걸리지 않는다.
- **리뷰/정책**: 네이티브 모듈 금지, 번들 산출물은 소스가 레포에 있으면 허용, `orca-` id 접두사와 `stablyai` 발행자 금지.

### 드라이버 번들링 검증 (2026-12-04 spike, 폐기된 코드)

`oracledb` 26.1, `pg` 8.23, `mysql2` 3.26, `ssh2` 1.17을 esbuild로 ESM 한 파일에 번들하고 `node_modules`와 `.node`가
없는 폴더에서 실행했다. 네 개 모두 로드됐고, Oracle은 `thin: true`를 유지한 채 Thin 네트워크 에러(`NJS-503`)를
냈다(Thick 클라이언트 에러 `DPI-1047` 아님). 필요한 설정:

- external: `pg-native`, `cpu-features`, `*.node` (모두 try/catch로 감싼 선택적 require)
- ESM banner: `createRequire(import.meta.url)`로 만든 `require`, `__filename`, `__dirname`
- 크기: oracledb 1.3 MB, ssh2 0.6 MB, mysql2 0.6 MB(+iconv-lite 0.5 MB), pg 0.1 MB → 드라이버별 lazy chunk로 분리

## 3. 패키지 구조

레포는 Orca 카탈로그의 `source.path`로 플러그인 여러 개를 담을 수 있으므로 `plugins/db-explorer/`에 둔다.
id는 `db-explorer`, 표시 이름은 "DB Explorer"다("DB Browser"는 기존 제품명 "DB Browser for SQLite"와 겹쳐 피한다).

```
plugins/db-explorer/
  orca-plugin.json          manifest (§4)
  LICENSE, README.md
  package.json, package-lock.json, tsconfig.json, build.mjs, .gitignore
  templates/new.orcadb      새 파일 템플릿
  src/
    shared/                 프레임과 워커가 함께 쓰는 순수 모듈 (DOM·Node API 없음)
      protocol.ts           요청/이벤트 타입, 에러 코드 (§6)
      model.ts              ConnectionConfig, LocalOverrides, Cell, Column 등
      orcadb.ts             .orcadb 파싱/직렬화/3-way merge
      sql/                  토크나이저, 문장 분리, 문장 분류, 식별자 quote (§7)
      filters.ts            컬럼 필터 문법 파싱 (=x, !=x, >x, null, 포함 검색)
      format.ts             셀 표시 문자열, export 포맷터
    worker/                 Node 워커 → dist/worker.mjs
      index.ts              activate(orca): handler 등록
      handlers/             요청별 handler (conn, meta, console, query, result, table, export)
      sessions.ts           메타데이터 풀, 콘솔 전용 세션, idle 정리
      tunnel.ts             SSH 로컬 포트 포워딩
      credentials.ts        storage/secrets 읽기·쓰기
      jobs.ts               쿼리 job 실행, 취소, 진행 post
      results.ts            결과 버퍼, 정렬·필터·페이징, LRU 해제
      exports.ts            export 생성과 청크 전달
      drivers/
        driver.ts           Driver/Session 인터페이스 (§8)
        postgres.ts, mysql.ts, oracle.ts   각각 lazy chunk
    editor/                 에디터 프레임 → editor/
      main.tsx              문서 세션 시작, <App> 렌더
      rpc.ts                plugin.request/on 래퍼 (타입, 에러 매핑, 이벤트 구독)
      store/                @preact/signals 기반 상태
      components/           Explorer, Tabs, ConsoleTab, SqlEditor, TableTab, Grid/*, ConnectionForm,
                            Dialogs, OutputLog, HistoryPanel, ExportMenu, SchemaFilter
      styles.css            --orca-* 변수 기반
      dev/                  Orca 없이 브라우저에서 띄우는 mock orca + 가짜 워커 (개발·스크린샷용)
  test/
    unit/                   node --test (DB 불필요)
    integration/            DB_IT=1일 때만 실행, docker compose로 PG·MySQL·Oracle·SSH
  vendor/orca-testing/      `orca plugin types`로 받은 orca/testing 런타임 (mockEditorHost, mountWorker)
  dist/                     워커 번들 (생성물, 커밋)
  editor/                   프레임 번들 (생성물, 커밋)
```

- 설치할 때 빌드가 돌지 않으므로 `dist/`와 `editor/`를 커밋한다. 직접 수정하지 않는다.
- `node_modules/`는 커밋하지 않는다(Orca 개발 폴더는 무시하지만 카탈로그 설치는 해시에 포함하기 때문).
- 빌드는 결정적이어야 한다: 같은 lockfile → 같은 바이트.

## 4. Manifest

```json
{
  "$schema": "https://raw.githubusercontent.com/stablyai/orca/main/docs/schemas/plugins/orca-plugin.v2.schema.json",
  "manifestVersion": 2,
  "id": "db-explorer",
  "name": "DB Explorer",
  "version": "0.1.0",
  "execution": "trusted-worker",
  "description": "Browse and query PostgreSQL, MySQL and Oracle databases in an Orca tab: schema tree, SQL consoles, result grid, TLS and SSH tunnels.",
  "license": "MIT",
  "engines": { "orca": ">=1.4.248" },
  "pluginApi": 1,
  "main": "dist/worker.mjs",
  "contributes": {
    "customEditors": [{
      "id": "orcadb", "title": "Database", "extensions": [".orcadb"],
      "entry": "editor/index.html", "priority": "default", "contentKind": "text", "frame": "isolated"
    }],
    "newFiles": [{
      "id": "workspace", "title": "New database workspace", "extension": ".orcadb",
      "template": "templates/new.orcadb"
    }]
  },
  "capabilities": [
    { "kind": "secrets:own" },
    { "kind": "storage:own" },
    { "kind": "notifications:show" }
  ]
}
```

`engines.orca`는 `orca plugin validate`가 요구하는 최소값으로 맞춘다(사용하는 필드 중 가장 새로운 `Since`).

## 5. 연결 설정: 공유 / 개인 / 비밀

DataGrip의 `dataSources.xml`(공유) / `dataSources.local.xml`(개인) 분리를 따른다.

### 5.1 `.orcadb` (공유, git 커밋 가능)

```json
{
  "format": 1,
  "connections": [
    {
      "id": "c-2f9b1c7e",
      "name": "prod-pg",
      "driver": "postgres",
      "host": "db.internal",
      "port": 5432,
      "database": "app",
      "color": "red",
      "readOnly": true,
      "tls": { "mode": "verify-full" },
      "ssh": { "host": "bastion.example.com", "port": 22 },
      "schemas": ["public", "billing"]
    }
  ]
}
```

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `id` | string | `c-` + 8자리 hex. 사용자가 연결을 추가할 때 생성. 개인 설정·비밀·콘솔의 키 |
| `name` | string | 표시 이름 |
| `driver` | `postgres` \| `mysql` \| `oracle` | |
| `host`, `port` | string, integer | port 기본값: 5432 / 3306 / 1521 |
| `database` | string? | PG: DB 이름(필수, 기본 `postgres`). MySQL: 기본 DB(없으면 전체 DB를 스키마로 나열). Oracle: service name |
| `oracle.sid` | boolean? | true면 `database`를 SID로 해석 |
| `connectString` | string? | Oracle 전용. EZConnect/TNS 문자열로 host/port/database를 대체 |
| `color` | `red`\|`orange`\|`yellow`\|`green`\|`blue`\|`purple`\|null | 연결 색상 |
| `readOnly` | boolean | §9.3 |
| `tls.mode` | `disable`\|`require`\|`verify-ca`\|`verify-full` | 기본 `disable`. §9.4 |
| `ssh` | `{ host, port }`? | 있으면 SSH 터널 사용. 계정·인증은 개인 설정 |
| `schemas` | string[]? | 트리에 보일 스키마. 없으면 시스템 스키마를 뺀 전부 |

규칙:

- 비밀번호와 사용자명은 **절대** 이 파일에 쓰지 않는다.
- 알 수 없는 필드는 보존한다(최상위와 연결 객체 모두). 다른 도구나 미래 버전과 공존하기 위해서다.
- 직렬화는 2칸 들여쓰기, 정해진 키 순서(위 표 순서 → 알 수 없는 키는 원래 순서로 뒤에), 끝에 개행.
  git diff를 작게 유지한다.
- 파싱 실패 시 에디터는 에러 화면("Source로 열어 고치세요")을 보여주고 문서를 고치지 않는다.
- `merge(base, outside, mine)`: 연결 `id` 단위 3-way merge. 같은 연결을 양쪽이 바꿨으면 `mine` 우선,
  한쪽이 삭제하고 다른 쪽이 수정했으면 수정 쪽을 남긴다. 에이전트가 파일을 고치는 동안 사용자가 편집해도 둘 다 살린다.
- 템플릿 `templates/new.orcadb`: `{"format":1,"connections":[]}`.

### 5.2 개인 설정 (storage `conn:<id>:local`)

```json
{ "user": "alice",
  "tls": { "caFile": "/Users/alice/certs/rds-ca.pem", "walletDir": null },
  "ssh": { "user": "alice", "auth": "agent", "keyFile": null } }
```

- `ssh.auth`: `agent`(SSH_AUTH_SOCK) \| `key`(`keyFile`, `~` 확장) \| `password`
- 파일 경로는 워커가 읽는다(워커는 데스크톱에서 돈다).

### 5.3 비밀 (secrets)

| 키 | 값 |
| --- | --- |
| `conn:<id>:password` | DB 비밀번호 |
| `conn:<id>:ssh-password` | SSH 비밀번호 (`auth: password`) |
| `conn:<id>:ssh-passphrase` | SSH 키 passphrase |

- 프레임은 비밀을 읽지 않는다. 쓰기와 존재 여부 확인은 워커 요청(`conn.saveLocal`, `conn.getLocal`)으로만 한다.
- `secrets.protection`이 `unavailable`이면 비밀번호를 워커 메모리에만 두고(워커 재시작 시 사라짐) UI에 알린다.
- 저장된 비밀번호가 없거나 인증이 실패하면 워커가 `needs_password` 에러를 내고, 프레임이 입력 다이얼로그를
  띄운다("키체인에 저장" 체크박스, 기본 켜짐).
- 연결을 `.orcadb`에서 지우면 프레임이 `conn.forget`을 호출해 개인 설정·비밀·콘솔·히스토리를 지운다.

## 6. 프레임 ↔ 워커 프로토콜

`src/shared/protocol.ts`에 `declare module 'orca' { interface PluginRequests {…}; interface PluginPanelEvents {…} }`로
선언해 양쪽이 같은 타입으로 검사한다. 워커는 파일 경로를 모르는 에디터에게서 **연결 설정(`ConnectionConfig`)을 매 요청에
받는다**. 워커는 설정 해시가 바뀌면 그 연결의 세션을 닫고 다시 연다.

### 6.1 공통 타입 (`src/shared/model.ts`)

```ts
type DriverId = 'postgres' | 'mysql' | 'oracle'
type ConnectionConfig = { id; name; driver; host; port; database?; connectString?; oracle?: { sid?: boolean };
  color?; readOnly?; tls?: { mode }; ssh?: { host; port }; schemas?: string[] }
type LocalOverrides = { user?; tls?: { caFile?; walletDir? }; ssh?: { user?; auth?; keyFile? } }
type Column = { name: string; type: string; nullable?: boolean; isPrimaryKey?: boolean }
// 셀: JSON으로 옮길 수 있는 표현. 큰 값은 잘라서 보내고 cell.get으로 전체를 받는다.
type Cell = null | string | number | boolean
  | { t: 'trunc'; text: string; length: number }      // 1,000자 넘는 텍스트
  | { t: 'bin'; size: number; hex: string }           // 바이너리: 앞 64바이트 hex
type SortSpec = { column: number; dir: 'asc' | 'desc' }[]
type FilterSpec = { columns: Record<number, string>; search?: string; where?: string }
```

숫자 정밀도: 64비트 정수·decimal·Oracle NUMBER는 문자열로 받는다(PG 기본, mysql2 `bigNumberStrings`,
oracledb `fetchAsString`). 날짜/시간도 서버 표현 그대로 문자열로 받아 시간대 변환을 피한다
(mysql2 `dateStrings: true`, PG 타입 파서로 timestamp/date를 문자열 유지, Oracle `NLS_*_FORMAT` 세션 설정 + 문자열 fetch).

### 6.2 요청

| 이름 | 입력 → 출력 | 설명 |
| --- | --- | --- |
| `conn.test` | `{ conn }` → `{ serverVersion, latencyMs }` | 새 세션으로 접속해 버전 조회 후 닫음 |
| `conn.getLocal` | `{ connId }` → `{ local, hasPassword, hasSshPassword, hasSshPassphrase, secretsProtection }` | |
| `conn.saveLocal` | `{ connId, local, secrets: { password?, sshPassword?, sshPassphrase? } }` → `null` | 비밀 값: string=저장, null=삭제, 생략=유지 |
| `conn.setSessionPassword` | `{ connId, password, save }` → `null` | 비밀번호 다이얼로그. `save=false`면 메모리에만 |
| `conn.forget` | `{ connId }` → `null` | 개인 설정·비밀·세션 정리 |
| `conn.disconnect` | `{ connId }` → `null` | 그 연결의 모든 세션 종료 |
| `meta.schemas` | `{ conn }` → `{ schemas: { name, isSystem }[], current }` | |
| `meta.objects` | `{ conn, schema }` → `{ tables, views, matviews }` (각 `{ name, comment? }[]`) | matviews는 PG·Oracle |
| `meta.columns` | `{ conn, schema, table }` → `{ columns: ColumnInfo[], indexes, foreignKeys }` | `ColumnInfo = Column + default, comment, ordinal` |
| `meta.ddl` | `{ conn, schema, name, kind }` → `{ ddl }` | MySQL `SHOW CREATE`, Oracle `DBMS_METADATA.GET_DDL`, PG는 카탈로그로 재구성(뷰는 `pg_get_viewdef`) |
| `meta.completion` | `{ conn }` → `{ schemas: Record<schema, Record<table, string[]>> }` | CodeMirror 자동완성. 필터된 스키마만, 테이블 5,000개 상한 |
| `console.open` | `{ conn, consoleId }` → `{ currentSchema }` | 콘솔 전용 세션 확보(지연 접속) |
| `console.setSchema` | `{ conn, consoleId, schema }` → `{ currentSchema }` | PG `SET search_path`, MySQL `USE`, Oracle `ALTER SESSION SET CURRENT_SCHEMA` |
| `console.close` | `{ consoleId }` → `null` | |
| `query.start` | `{ conn, consoleId, sql, maxRows, confirmed }` → `{ jobId }` | 즉시 반환. 실행은 비동기, 진행은 이벤트 |
| `query.status` | `{ jobId }` → `JobState` | post가 유실됐을 때 대비(프레임이 5초마다) |
| `query.cancel` | `{ jobId }` → `null` | §9.2 |
| `result.page` | `{ resultId, offset, limit, sort?, filter? }` → `{ rows: Cell[][], totalRows, filteredRows }` | 응답 900 KiB 예산 안에서 limit을 줄일 수 있다 |
| `result.cell` | `{ resultId, row, col, sort?, filter? }` → `{ value: string \| null, kind: 'text' \| 'hex' }` | 값 패널. 최대 1 MiB 미만으로 자름 |
| `result.release` | `{ resultId }` → `null` | 탭 닫힘 |
| `table.page` | `{ conn, schema, table, offset, limit, sort?, filter? }` → `{ columns, rows, hasMore }` | 서버 쪽 페이징(메타데이터 풀) |
| `table.count` | `{ conn, schema, table, filter? }` → `{ count, exact }` | 정확한 COUNT 5초 제한, 넘으면 통계 추정치 |
| `table.cell` | `{ conn, schema, table, key, col }` → `{ value, kind }` | PK가 있으면 PK로, 없으면 offset으로 다시 조회 |
| `export.start` | `{ source: { resultId } \| { conn, schema, table }, sort?, filter?, format, tableName? }` → `{ exportId, bytes, chunks }` | 최대 64 MiB / 10만 행 |
| `export.chunk` | `{ exportId, index }` → `{ data: string }` | 청크당 ≤ 900 KiB (base64 아님, UTF-8 문자열) |

### 6.3 이벤트 (워커 → 프레임, `panels.post(…, { panel })`)

- `query.update`: `JobState` — `{ jobId, consoleId, state: 'running'|'done'|'error'|'cancelled', currentIndex, statements: StatementResult[] }`
- `StatementResult`: `{ index, sql(앞 200자), range: [start, end], elapsedMs, outcome }`
  - `outcome`: `{ kind: 'rows', resultId, columns, rowCount, truncated }` \| `{ kind: 'update', affected }` \|
    `{ kind: 'ok' }` \| `{ kind: 'error', code, message, position? }` \| `{ kind: 'skipped' }`
- `conn.state`: `{ connId, state: 'connecting'|'connected'|'idle'|'error', message? }`

### 6.4 에러

handler는 `Object.assign(new Error(message), { code })`를 던진다. 호스트 코드(`invalid_params`, `conflict`,
`timeout` 등)가 아닌 코드는 Orca가 `action_failed`로 바꾸므로, 앱 에러는 메시지 앞에 태그를 붙인다:
`[needs_password] …`, `[auth_failed] …`, `[network] …`, `[tls] …`, `[ssh] …`, `[read_only] …`,
`[confirm_required] …`, `[stale] …`(워커 재시작으로 resultId/jobId를 모름), `[too_large] …`, `[driver] …`.
`src/editor/rpc.ts`가 태그를 파싱해 `{ code, message }`로 돌려준다.

## 7. SQL 처리 (`src/shared/sql/`, 프레임·워커 공용)

### 7.1 문장 분리

방언 옵션을 가진 토크나이저 하나로 처리한다. 결과: `{ text, start, end }[]` (원문 offset, 커서 위치 문장 찾기와
에러 위치 매핑에 사용).

| | 처리 |
| --- | --- |
| 공통 | `'…'`, `"…"`, `-- ` 줄 주석, `/* */` 블록 주석 안의 `;`는 무시. 빈 문장 제거 |
| PostgreSQL | `$$…$$`, `$tag$…$tag$` dollar quote, `E'…'` 백슬래시 이스케이프, 중첩 블록 주석 |
| MySQL | 백틱 식별자, 문자열의 백슬래시 이스케이프, `#` 주석, `-- `는 공백 필수, `DELIMITER xx` 줄로 구분자 변경(문장에 포함하지 않음) |
| Oracle | `q'[…]'` 류 q-quote, PL/SQL 블록(`DECLARE`/`BEGIN`/`CREATE [OR REPLACE] PROCEDURE·FUNCTION·PACKAGE [BODY]·TRIGGER·TYPE [BODY]`)은 단독 `/` 줄까지 한 문장. 일반 SQL은 끝의 `;` 제거(oracledb가 거부), PL/SQL은 `END;` 유지 |

### 7.2 문장 분류

`classify(text, dialect)` → `'read' | 'session' | 'transaction' | 'write' | 'ddl' | 'unknown'`

- read: `SELECT`, `WITH`(CTE 안에 `INSERT`/`UPDATE`/`DELETE`/`MERGE`가 없을 때), `SHOW`, `DESCRIBE`/`DESC`,
  `EXPLAIN`(단 `EXPLAIN ANALYZE` + 쓰기 문장은 write), `VALUES`, `TABLE`
- session: `SET`, `USE`, `ALTER SESSION`, `RESET`
- transaction: `BEGIN`(PG, 단 Oracle `BEGIN`은 PL/SQL → unknown), `START TRANSACTION`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`, `RELEASE`
- write: `INSERT`, `UPDATE`, `DELETE`, `MERGE`, `REPLACE`, `CALL`, `EXEC`, `DO`, `COPY`, `LOAD`
- ddl: `CREATE`, `ALTER`(SESSION 제외), `DROP`, `TRUNCATE`, `RENAME`, `GRANT`, `REVOKE`, `COMMENT`
- 나머지와 PL/SQL 블록: unknown(쓰기로 취급)

`isDangerous(text, dialect)` → 이유 문자열 또는 null: `DROP …`, `TRUNCATE …`, 최상위 `WHERE` 없는
`UPDATE`/`DELETE`, `ALTER TABLE … DROP …`.

### 7.3 커서 위치 문장

⌘↵(Ctrl+Enter): 선택 영역이 있으면 선택 텍스트(안의 문장들을 순서대로), 없으면 커서가 들어 있는 문장
(커서가 문장 사이 공백이면 바로 앞 문장). ⇧⌘↵: 편집기 전체를 스크립트로 실행.

## 8. 드라이버 인터페이스 (`src/worker/drivers/driver.ts`)

```ts
interface Driver {
  id: DriverId
  defaultPort: number
  dialect: SqlDialect                                     // shared/sql의 방언 id
  open(target: ResolvedTarget): Promise<Session>         // ResolvedTarget: 터널 적용 후 host/port, user, password, tls, database…
  quoteIdent(name: string): string
  introspect: Introspector                                // schemas/objects/columns/ddl/completion/estimatedCount
  pageSql(q: TablePageQuery): { sql: string; params: unknown[] }
  countSql(q: TableCountQuery): { sql: string; params: unknown[] }
  setSchemaSql(schema: string): string
  currentSchemaSql: string
}
interface Session {
  readonly serverVersion: string
  execute(sql: string, opts: { maxRows: number; params?: unknown[] }): Promise<ExecOutcome>
  cancel(): Promise<void>        // 실행 중인 문장을 끊음
  close(): Promise<void>
  readonly closed: boolean
}
type ExecOutcome =
  | { kind: 'rows'; columns: Column[]; rows: RawValue[][]; truncated: boolean }   // maxRows까지만 읽고 커서를 닫음
  | { kind: 'update'; affected: number }
  | { kind: 'ok' }
type RawValue = null | string | number | boolean | Uint8Array
```

- 각 드라이버 모듈은 `await import('./drivers/postgres.js')`로 lazy 로드한다(esbuild splitting → `dist/chunks/`).
- `execute`는 `maxRows`를 넘으면 더 읽지 않고 커서를 닫는다: PG는 extended query의 portal `maxRows`(또는 `pg-cursor`),
  mysql2는 `query().stream()` 후 `destroy`, oracledb는 `resultSet: true` + `getRows(maxRows)` 후 `close()`.
- 드라이버는 원본 값(`RawValue`, 텍스트는 자르지 않음, 바이너리는 `Uint8Array`)을 돌려준다. `Cell`로 자르는 일은 결과
  버퍼가 한다(값 패널에 전체 값을 줘야 하므로).
- PG는 multi-statement를 막기 위해 항상 extended protocol(params 배열, 비어 있어도)로 실행한다.
  mysql2는 `multipleStatements: false`(기본). 문장 분리는 §7이 담당한다.

### 8.1 방언별 메모

| | PostgreSQL | MySQL | Oracle |
| --- | --- | --- | --- |
| 스키마 | `pg_namespace` (`pg_*`, `information_schema` = 시스템) | DB 목록 (`mysql`, `sys`, `performance_schema`, `information_schema` = 시스템) | `ALL_USERS` (`ORACLE_MAINTAINED='Y'` = 시스템) |
| 객체 | `pg_class` relkind r/p, v, m | `information_schema.TABLES` | `ALL_TABLES`, `ALL_VIEWS`, `ALL_MVIEWS` |
| 컬럼 | `pg_attribute` + `format_type` + `pg_description` | `information_schema.COLUMNS` | `ALL_TAB_COLUMNS` + `ALL_COL_COMMENTS` |
| 인덱스/FK | `pg_index`, `pg_constraint` | `STATISTICS`, `KEY_COLUMN_USAGE` | `ALL_INDEXES`/`ALL_IND_COLUMNS`, `ALL_CONSTRAINTS`/`ALL_CONS_COLUMNS` |
| 페이징 | `LIMIT $n OFFSET $m` | `LIMIT ? OFFSET ?` | `OFFSET :m ROWS FETCH NEXT :n ROWS ONLY` |
| 포함 검색 | `col::text ILIKE $p` | `CAST(col AS CHAR) LIKE ?` | `UPPER(TO_CHAR(col)) LIKE UPPER(:p)` (LOB 컬럼은 `DBMS_LOB.INSTR`) |
| 통계 추정치 | `pg_class.reltuples` | `TABLES.TABLE_ROWS` | `ALL_TABLES.NUM_ROWS` |
| 버전 | `SHOW server_version` | `SELECT VERSION()` | `connection.oracleServerVersionString` |

## 9. 워커 동작

### 9.1 세션

- **메타데이터 풀**: 연결당 최대 2개, 지연 생성, 10분 idle 후 종료. 트리, DDL, 테이블 페이징, 카운트에 사용.
  메타 쿼리는 statement timeout 30초(PG `statement_timeout`, MySQL `max_execution_time`(SELECT만), Oracle은 `callTimeout`).
- **콘솔 세션**: 콘솔당 전용 1개. 세션 상태(`search_path`, `USE`, 임시 테이블, 수동 트랜잭션)가 유지된다.
  30분 idle 후 종료하고, 다음 실행 때 다시 접속하면서 "세션이 새로 열렸습니다(세션 상태 초기화)"를 Output에 남긴다.
- 설정 해시(§6) 변경, `conn.disconnect`, `conn.forget` 시 해당 세션을 모두 닫는다.
- 접속 타임아웃 10초, SSH 핸드셰이크 10초.
- 콘솔당 동시에 하나의 job만 실행한다(실행 중에는 Run 비활성, `query.start`는 `conflict`).

### 9.2 쿼리 job

1. `query.start`: 문장을 분리하고, readOnly 검사(§9.3)와 위험 문장 검사를 한다. 위험 문장이 있고
   `confirmed=false`면 `[confirm_required] <이유>` 에러로 거절 → 프레임이 확인 다이얼로그 후 `confirmed=true`로 재요청.
2. 문장을 순서대로 실행하고 매 문장 뒤 `query.update`를 post한다. 첫 에러에서 멈추고 나머지는 `skipped`.
3. rows 결과는 결과 버퍼에 넣고 `resultId`를 준다(스크립트당 최대 10개, 넘으면 오래된 것부터 해제).
4. 취소: PG는 별도 연결에서 `pg_cancel_backend(pid)`, MySQL은 별도 연결에서 `KILL QUERY <threadId>`,
   Oracle은 `connection.breakExecution()`. 취소된 문장은 `error`(code `cancelled`), job은 `cancelled`.
5. 10초 넘게 걸린 job이 끝났을 때 프레임이 숨겨져 있으면(`document.hidden`) 프레임이
   `notifications.show`로 알린다.

### 9.3 readOnly

두 겹으로 막는다.

1. **클라이언트 검사(주 방어)**: `classify`가 `read`/`session`/`transaction`이 아니면 실행 전에
   `[read_only]`로 거절. session 중 읽기 전용을 해제하는 문장(`SET default_transaction_read_only`,
   `SET [SESSION] TRANSACTION READ WRITE`, `SET SESSION CHARACTERISTICS … READ WRITE`)도 거절.
2. **서버 설정(보조)**: PG는 접속 시 `SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY`,
   MySQL은 `SET SESSION TRANSACTION READ ONLY`(DDL은 막지 못함). Oracle은 세션 단위 읽기 전용이 없어 클라이언트 검사만.

UI와 README에 "readOnly는 실수 방지용이며 진짜 권한 통제는 DB 계정 권한으로 하라"를 명시한다
(`SELECT write_function()` 같은 경우는 클라이언트 검사로 막지 못한다).

### 9.4 TLS

| mode | PG (`ssl`) | MySQL (`ssl`) | Oracle (Thin) |
| --- | --- | --- | --- |
| disable | `false` | 없음 | `tcp` |
| require | `{ rejectUnauthorized: false }` | `{ rejectUnauthorized: false }` | `tcps`, `sslServerDNMatch: false` |
| verify-ca | `{ ca, checkServerIdentity: () => undefined }` | `{ ca, rejectUnauthorized: true, checkServerIdentity: () => undefined }` | `tcps`, `sslServerDNMatch: false`, wallet/CA |
| verify-full | `{ ca, rejectUnauthorized: true, servername }` | `{ ca, rejectUnauthorized: true }` | `tcps`, `sslServerDNMatch: true` |

- `ca`는 개인 설정 `tls.caFile`(PEM). 없으면 Node 기본 CA + `NODE_EXTRA_CA_CERTS`.
- Oracle 사용자 CA는 `tls.walletDir`(PEM wallet `ewallet.pem`)로 `walletLocation`에 전달.
- SSH 터널과 함께 쓰면 접속 대상이 `127.0.0.1:<로컬포트>`가 되므로, 인증서 검증용 이름은 원래 `host`로
  지정한다(PG/MySQL `servername`, Oracle `sslServerCertDN` 또는 `sslServerDNMatch` + 원래 host로 connect descriptor 구성).

### 9.5 SSH 터널 (`tunnel.ts`)

- `ssh2`로 bastion에 접속(인증: agent=`SSH_AUTH_SOCK`, key=파일+passphrase, password).
- 세 드라이버 모두 같은 방식: `127.0.0.1:0`에 로컬 TCP 서버를 열고 들어오는 소켓을 `forwardOut(dbHost, dbPort)`로
  파이프한다(oracledb Thin은 사용자 스트림 주입을 지원하지 않기 때문에 로컬 포트 방식으로 통일).
- 터널은 연결 id당 하나를 공유하고, 그 연결의 세션이 모두 닫히면 같이 닫는다.
- 호스트 키: 첫 접속 때 지문을 storage(`ssh-known:<host>:<port>`)에 저장하고, 이후 바뀌면 `[ssh] host key changed` 에러.
  첫 접속 지문은 Output에 보여준다. `~/.ssh/known_hosts`에 있으면 그것과 대조한다.

### 9.6 결과 버퍼 (`results.ts`)

- 원본 값(`RawValue`)을 행 배열로 보관한다. 페이지 응답 시 `Cell`로 변환(긴 텍스트 1,000자, 바이너리 64바이트 hex).
- 정렬·필터는 버퍼에서 수행하고, 같은 `(sort, filter)` 조합의 인덱스 배열을 캐시한다.
- 상한: 결과당 `maxRows`(콘솔 선택: 100/500/1,000/5,000, 기본 500). "전체 가져오기"는 읽기 문장일 때만
  최대 100,000행으로 다시 실행한다(쓰기 문장을 다시 실행하지 않기 위해).
- 전체 버퍼 추정 512 MiB 또는 결과 20개를 넘으면 LRU로 해제. 해제된 결과 요청은 `[stale]`.
- 응답 크기: `JSON.stringify` 길이를 재며 900 KiB를 넘기 전에 행을 끊는다(최소 1행).

### 9.7 Export

- 포맷: CSV(RFC 4180, 헤더 행), JSON(객체 배열), SQL INSERT(방언 quote, `tableName` 기본값은 원본 테이블 또는 `result`),
  Markdown 표.
- 결과 버퍼는 현재 정렬·필터 순서로, 테이블은 서버에서 현재 필터·정렬로 페이지를 돌며 생성. 64 MiB 또는 10만 행에서 멈추고
  잘렸다고 알린다.
- 프레임은 청크를 모아 `orca.files.saveAs`로 저장한다. saveAs는 클릭 후 몇 초 안에만 동작하므로, 생성이 오래 걸리면
  "저장…" 버튼을 다시 눌러 달라고 한다(SQLite Browser와 같은 방식).

## 10. 에디터 UI

Preact + `@preact/signals` + TypeScript, SQL 편집기는 CodeMirror 6(`@codemirror/lang-sql`의 PostgreSQL/MySQL/PLSQL 방언,
`schema` 옵션으로 자동완성). 색은 `--orca-*` 변수만 쓰고 테마 변경 이벤트를 따른다. 프레임 CSP 때문에 `eval`/`Function` 금지.

### 10.1 레이아웃

```
┌────────────────┬─────────────────────────────────────────────┐
│ [+] [⟳] filter │ [console: prod-pg] [users] [DDL: orders] [+] │
│ ● prod-pg  🔒  │ ┌ ▶ Run  ⏵⏵ Script  ■ Cancel  schema▾  500▾ ┐ │
│  ▾ public      │ │ SELECT * FROM users WHERE …                │ │
│   ▾ Tables     │ │                                            │ │
│     ▸ users    │ ├────────────────────────────────────────────┤ │
│     ▸ orders   │ │ [Output] [Result 1] [Result 2]            │ │
│   ▸ Views      │ │ id │ email      │ created_at   ┆ value     │ │
│ ● stg-mysql    │ │  1 │ a@x.com    │ 2026-12-03   ┆ panel     │ │
│ ● erp-ora      │ │ Σ count 2 · sum … · avg …   ⇅ record view  │ │
└────────────────┴─────────────────────────────────────────────┘
```

- 왼쪽 탐색기(폭 조절 가능): 연결(색상 점, 드라이버, 🔒 readOnly, 상태) → 스키마(필터 적용) → Tables/Views/Materialized views
  → 테이블 → Columns/Indexes/Foreign keys. 지연 로드, 노드별 새로고침.
- 탐색기 컨텍스트 메뉴: 테이블 열기, 새 콘솔, DDL 보기, 이름 복사, 새로고침, 연결 편집, 스키마 필터, 연결 끊기, 연결 삭제.
- 오른쪽 탭: 콘솔, 테이블, DDL, 연결 편집. 열린 탭과 콘솔 SQL은 storage에 저장해 다시 열 때 복원
  (`consoles:<connId>` = `{ id, title, sql, schema }[]`, `tabs:<connIds 정렬 해시>` = 탭 순서).
- 콘솔: 연결 색상으로 상단 테두리, readOnly 배지, 현재 스키마 드롭다운, 행 상한 드롭다운, 히스토리 버튼.
  결과 영역은 Output 로그(문장, 시간, 영향 행 수, 에러) + rows 결과 탭.
- 에러 위치(`position`)가 있으면 편집기에서 해당 위치를 표시한다.

### 10.2 그리드

- 자체 가상 그리드(고정 행 높이, 화면 행만 DOM). 페이지 200행, 최근 40페이지 캐시.
- 헤더 클릭 정렬(오름→내림→해제), 컬럼 아래 필터 입력(`=x`, `!=x`, `>x`, `>=x`, `<x`, `<=x`, `null`, `!null`, 그 외 포함 검색),
  전체 검색, 테이블 탭은 자유 WHERE 입력란.
- 선택: 셀 클릭, 드래그/Shift-클릭 범위, 행 번호 클릭으로 행 선택. ⌘C는 TSV, 컨텍스트 메뉴 "컬럼명 포함 복사", "행 복사".
  클립보드는 `copy` 이벤트로 처리(프레임에서 `navigator.clipboard` 거부).
- 선택 셀 집계 바: 개수, 그리고 숫자일 때 합계·평균·최소·최대.
- 값 패널: 선택 셀의 전체 값(`result.cell`/`table.cell`), 긴 텍스트 줄바꿈, 바이너리는 hex, JSON이면 보기 좋게.
- 레코드 뷰: 현재 행을 세로(컬럼명 | 값)로 전치해서 보기, 이전/다음 행 이동.
- Export 메뉴: CSV / JSON / SQL INSERT / Markdown.

### 10.3 연결 편집

이름, 드라이버, host, port, database/service(Oracle은 SID 체크박스, connectString 고급 옵션), 사용자명(개인),
비밀번호(키체인, "저장됨" 표시와 지우기), 색상, readOnly, TLS 모드 + CA 파일 경로(개인), SSH(host·port는 공유,
사용자·인증 방식·키 파일·passphrase/password는 개인). "연결 테스트" 버튼은 `conn.test` 결과(버전, 지연)를 보여준다.
스키마 필터는 접속 후 `meta.schemas` 체크리스트로 고른다.

### 10.4 히스토리와 알림

- 히스토리: `history:<connId>`에 최근 200개 `{ sql, at, elapsedMs, ok }`. 콘솔의 히스토리 패널에서 검색·삽입.
- 알림: §9.2-5.

### 10.5 개발용 mock

`src/editor/dev/`에 `window.orca`를 흉내 내는 mock(문서 세션, storage, plugin.request를 가짜 워커로 응답)을 두고
`editor/dev.html`(`--dev` 빌드에서만 생성, 커밋하지 않음)로 Orca 없이 브라우저에서 UI를 띄운다. Playwright 스크린샷 확인에 쓴다.

## 11. 에러 처리 요약

| 상황 | 동작 |
| --- | --- |
| `.orcadb` 파싱 실패 | 에러 화면, 문서 수정 안 함 |
| 비밀번호 없음 / 인증 실패 | `needs_password` / `auth_failed` → 비밀번호 다이얼로그 |
| 네트워크(ECONNREFUSED, ETIMEDOUT, ENOTFOUND) | `[network]` + host:port와 원인 |
| TLS 실패 | `[tls]` + 인증서 원인(자체 서명, 이름 불일치) |
| SSH 실패 | `[ssh]` + 단계(접속, 인증, 포워딩, 호스트 키) |
| readOnly 위반 | `[read_only]` + 문장 종류 |
| 워커 재시작 | `[stale]` → "다시 실행하세요" |
| 요청 타임아웃 | 메타 요청은 재시도 버튼, 쿼리는 job이라 해당 없음 |
| SQL 입력 64 KiB 초과 | 프레임에서 미리 막고 "스크립트가 너무 큽니다(64 KiB)" |
| `secrets.protection = unavailable` | 비밀번호를 메모리에만 두고 경고 |

## 12. 테스트

- **단위(`test/unit`, DB 불필요, `node --test`)**: SQL 분리·분류·위험 감지(방언별 표 기반 테스트), 커서 위치 문장,
  필터 파싱, `.orcadb` 파싱·직렬화·merge, 결과 버퍼 페이징·정렬·필터·응답 예산·LRU, export 포맷터, 셀 변환,
  페이징 SQL 생성(방언별), 설정 해시, 에러 태그 매핑.
- **워커(`mountWorker`, `orca/testing`)**: 가짜 드라이버로 handler·job·취소·readOnly·confirm 흐름.
- **통합(`test/integration`, `DB_IT=1`)**: `docker compose`로 `postgres:16`, `mysql:8.4`, `gvenzl/oracle-free:23-slim`,
  `linuxserver/openssh-server`를 고정 포트(55432, 53306, 51521, 52222)로 띄우고 실제 드라이버로 접속·인트로스펙션·실행·취소·
  readOnly·TLS(require)·SSH 터널을 검증한다. 기존 컨테이너와 겹치지 않게 compose 프로젝트 이름 `dbx-it`을 쓴다.
- **프레임**: `mockEditorHost`로 문서 동기화(로드 시 edit 없음, 에이전트 변경 merge), 순수 로직(선택, 집계) 단위 테스트,
  `orca plugin check`, dev mock 페이지 Playwright 스모크.
- **Orca 실기**: `orca plugin validate`, `orca plugin dev load`, `orca plugin open`/`shot`으로 실제 Orca에서 확인.

## 13. 빌드와 배포

- `build.mjs`(esbuild): 워커 `src/worker/index.ts` → `dist/worker.mjs` + `dist/chunks/*.mjs`(ESM, splitting, node20,
  banner shim, externals). 에디터 `src/editor/main.tsx` → `editor/assets/editor-<hash>.js`, `editor/index.html`(CSS 인라인).
  `editor/dev.html`과 dev mock은 `--dev` 빌드에서만 만든다.
- 빌드 후 검사: 생성 파일에 `eval`/`new Function` 없음(에디터), 에디터 entry 10 MiB 미만, 결정적 출력.
- `npm test` = 단위 + 워커 테스트. `npm run test:it` = 통합.
- 배포: 사용자 소유 GitHub 레포에 `orca-plugin` 토픽 + `vX.Y.Z` 태그 → Orca 커뮤니티 카탈로그. 레포가 여러 플러그인을
  담으므로 카탈로그 `source.path = plugins/db-explorer`.
- 라이선스: MIT(번들 의존성 라이선스는 `THIRD_PARTY_NOTICES.txt`로 생성).
