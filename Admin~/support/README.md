# 고객센터 웹

플레이어가 보는 고객센터·계정 삭제·약관 페이지. Cloudflare Pages `truebase-support`(https://truebase-support.pages.dev)에 콘솔과 함께 배포된다(`.github/workflows/admin-deploy.yml`).

- 주소의 `?p=<프로젝트 ref>` 로 어느 게임인지 정한다. `?p=` 없이 들어오면 게임 목록이 나오고, 고르면 그 게임의 고객센터로 간다.
- 가짜 데이터로 띄우기: 미리보기 설정 `support-mock` → http://localhost:4175/?mock=1 (게임 목록은 `?mock=1&games=1`).

## app-ads.txt

`public/app-ads.txt` 가 사이트 맨 위(`/app-ads.txt`)에 그대로 나간다. 애드몹이 스토어의 개발자 웹사이트 주소에서 이 파일을 읽어 광고 계정을 확인한다.

- 한 줄에 광고 계정 하나. 다른 게임이 다른 애드몹 계정을 쓰면 줄을 더한다 — 같은 계정이면 더할 것이 없다.
- BOM(파일 맨 앞 보이지 않는 글자) 없는 UTF-8 로 둔다.
- 글자 파일(`text/plain`)로 나가게 `public/_headers` 에 적어 두었다. 파일이 빠지면 그 주소에 앱 화면(HTML)이 나가 애드몹이 못 읽는다.

배포 뒤 확인 — 브라우저로 `https://<주소>/app-ads.txt` 를 열면 줄이 그대로 보여야 하고, PowerShell 에서는:

```powershell
(Invoke-WebRequest "https://truebase-support.pages.dev/app-ads.txt").Headers["Content-Type"]
```

`text/plain; charset=utf-8` 이 나오면 된다(`text/html` 이면 파일이 빠진 것). 애드몹 반영은 최대 24시간 걸린다 — 애드몹의 app-ads.txt 화면에서 「업데이트 확인」(Check for updates)을 누르면 다시 읽는다.

## 내 도메인 연결

스토어에 적을 주소를 `pages.dev` 대신 내 도메인으로 쓰려면 Cloudflare Pages 에 사용자 지정 도메인을 붙인다.

**하위 도메인(예: `support.내도메인.com`)으로 붙인다.** 카페24 에서 레코드 하나만 더하면 된다. 맨 앞 도메인(`내도메인.com`)을 붙이려면 도메인의 네임서버를 Cloudflare 로 옮겨야 해서, 그 도메인에 걸린 메일·다른 사이트 설정까지 Cloudflare 로 옮겨야 한다. 애드몹은 하위 도메인을 먼저 보고 없으면 맨 앞 도메인을 보므로 하위 도메인으로 충분하다(애드몹 도움말 「Set up an app-ads.txt file for your app」).

### 할 일

1. **Cloudflare 에 도메인 등록 — 반드시 먼저.** 대시보드 「Workers & Pages」 → `truebase-support` → 「Custom domains」 → 「Set up a custom domain」 → `support.내도메인.com` 입력 → 「Continue」. 이것보다 2번을 먼저 하면 접속 오류(522)가 난다.
2. **카페24 DNS 에 CNAME 레코드 추가.** 카페24 도메인 관리의 DNS 설정에서 CNAME 을 하나 더한다.

   | 항목 | 값 |
   |------|-----|
   | 종류 | CNAME |
   | 호스트(이름) | `support` |
   | 값(대상) | `truebase-support.pages.dev` |

3. Cloudflare 「Custom domains」에서 상태가 Active 가 될 때까지 기다린다.
4. 위 「배포 뒤 확인」을 새 주소로 한 번 더 한다.
5. **웹 로그인 주소 등록.** 브라우저로 연 고객센터·계정 삭제 화면의 로그인은 사이트 주소에 묶여 있어, 새 주소에서 쓰려면 둘 다 등록한다. 안 하면 그 주소에서 로그인 단추가 실패한다.
   - 구글: Google Cloud Console → 사용자 인증 정보 → 콘솔 「서비스 연결 › Google 로그인」에 넣은 웹 클라이언트 → 「승인된 자바스크립트 원본」에 `https://support.내도메인.com` 추가
   - 애플: Apple Developer → Identifiers → 콘솔 「서비스 연결 › Sign in with Apple」의 Services ID → 「Configure」 → Domains and Subdomains 에 `support.내도메인.com`, Return URLs 에 `https://support.내도메인.com/` 추가
6. 스토어의 개발자 웹사이트 칸에 `https://support.내도메인.com` 을 적는다.

게임 안에서 여는 고객센터 주소(SDK 설정 `customerCenterUrl`)는 그대로 둬도 된다 — 두 주소 모두 같은 사이트다.
