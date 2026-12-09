// OAuth 메타데이터 — 보호 리소스(RFC 9728)와 인증 서버(RFC 8414). Claude 가 401 의 resource_metadata 를 따라와 읽는다.
import { resourceOf, SCOPES } from './oauth'

/** resource 는 사용자가 넣은 주소와 경로까지 같아야 한다(https://…/mcp). 인증 서버는 같은 주소의 첫 항목만 쓴다. */
export const protectedResource = (origin: string) => ({
  resource: resourceOf(origin),
  authorization_servers: [origin],
  scopes_supported: SCOPES,
  bearer_methods_supported: ['header'],
  resource_name: '트루베이스 운영 콘솔',
})

// CIMD(client_id_metadata_document_supported)는 알리지 않는다 — 등록은 DCR 로만 받는다.
export const authorizationServer = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: `${origin}/oauth/authorize`,
  token_endpoint: `${origin}/oauth/token`,
  registration_endpoint: `${origin}/oauth/register`,
  revocation_endpoint: `${origin}/oauth/revoke`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  revocation_endpoint_auth_methods_supported: ['none'],
  scopes_supported: SCOPES,
})
