mod common;

use std::time::Duration;

use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};

use common::{NOW, Options, at, request};

const TOKEN: &str = "s3cret-token";

async fn app_with_token() -> axum::Router {
    common::test_app_with(
        "http://127.0.0.1:9/",
        at(NOW),
        Duration::from_secs(1),
        Options {
            api_token: Some(TOKEN),
            ..Default::default()
        },
    )
    .await
    .router
}

fn get(uri: &str, authorization: Option<&str>) -> Request<Body> {
    let mut builder = Request::get(uri);
    if let Some(value) = authorization {
        builder = builder.header(header::AUTHORIZATION, value);
    }
    builder.body(Body::empty()).unwrap()
}

#[tokio::test]
async fn api_requires_the_token_when_configured() {
    let app = app_with_token().await;

    for authorization in [
        None,
        Some("Bearer wrong"),
        Some("Bearer s3cret-toke"),
        Some("Basic s3cret-token"),
        Some("s3cret-token"),
    ] {
        let (status, headers, json) = request(&app, get("/api/favorites", authorization)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{authorization:?}");
        assert_eq!(json["error"]["code"], "unauthorized");
        assert_eq!(headers[header::WWW_AUTHENTICATE], "Bearer");
    }

    for authorization in ["Bearer s3cret-token", "bearer s3cret-token"] {
        let (status, _, _) = request(&app, get("/api/favorites", Some(authorization))).await;
        assert_eq!(status, StatusCode::OK, "{authorization}");
    }
}

#[tokio::test]
async fn health_stays_open() {
    let app = app_with_token().await;

    let (status, _, json) = request(&app, get("/health", None)).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(json["status"], "ok");
}

#[tokio::test]
async fn web_app_stays_open() {
    let app = app_with_token().await;

    for path in ["/", "/fermata/39", "/assets/index-Ab12Cd34.js"] {
        let (status, _, _) = request(&app, get(path, None)).await;
        assert_eq!(status, StatusCode::OK, "{path}");
    }
}

#[tokio::test]
async fn no_token_configured_means_open_api() {
    let app = common::test_app("http://127.0.0.1:9/", at(NOW), Duration::from_secs(1))
        .await
        .router;

    let (status, _, _) = request(&app, get("/api/favorites", None)).await;

    assert_eq!(status, StatusCode::OK);
}

// ---- Cloudflare Access ----

use std::{
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use intime::api::access::AccessVerifier;
use jsonwebtoken::{Algorithm, EncodingKey, Header, encode};
use serde_json::{Value, json};
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{method, path},
};

const TEAM: &str = "team.cloudflareaccess.com";
const AUD: &str = "test-aud-tag";
const KEY_A: &str = include_str!("fixtures/access/test-key-a.pem");
const KEY_B: &str = include_str!("fixtures/access/test-key-b.pem");
const JWK_A: &str = include_str!("fixtures/access/test-jwk-a.json");

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

fn claims() -> Value {
    json!({
        "iss": format!("https://{TEAM}"),
        "aud": [AUD],
        "exp": now_secs() + 3600,
        "iat": now_secs(),
        "email": "me@example.com",
    })
}

fn sign(pem: &str, kid: &str, claims: &Value) -> String {
    let mut header = Header::new(Algorithm::RS256);
    header.kid = Some(kid.to_owned());
    encode(
        &header,
        claims,
        &EncodingKey::from_rsa_pem(pem.as_bytes()).unwrap(),
    )
    .unwrap()
}

fn valid_token() -> String {
    sign(KEY_A, "test-key-a", &claims())
}

async fn key_server() -> MockServer {
    let server = MockServer::start().await;
    let jwk: Value = serde_json::from_str(JWK_A).unwrap();
    Mock::given(method("GET"))
        .and(path("/cdn-cgi/access/certs"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "keys": [jwk],
            "public_cert": {"kid": "x", "cert": "ignored"},
        })))
        .mount(&server)
        .await;
    server
}

fn verifier(base: &str) -> Arc<AccessVerifier> {
    Arc::new(AccessVerifier::new(TEAM, AUD, &base.parse().unwrap()).unwrap())
}

async fn app_with_access(
    verifier: Arc<AccessVerifier>,
    api_token: Option<&'static str>,
) -> axum::Router {
    common::test_app_with(
        "http://127.0.0.1:9/",
        at(NOW),
        Duration::from_secs(1),
        Options {
            api_token,
            access: Some(verifier),
            ..Default::default()
        },
    )
    .await
    .router
}

async fn loaded_app(api_token: Option<&'static str>) -> (axum::Router, MockServer) {
    let server = key_server().await;
    let verifier = verifier(&server.uri());
    verifier.refresh().await.unwrap();
    (app_with_access(verifier, api_token).await, server)
}

fn with_jwt(jwt: Option<&str>, bearer: Option<&str>) -> Request<Body> {
    let mut builder = Request::get("/api/favorites");
    if let Some(jwt) = jwt {
        builder = builder.header("Cf-Access-Jwt-Assertion", jwt);
    }
    if let Some(bearer) = bearer {
        builder = builder.header(header::AUTHORIZATION, bearer);
    }
    builder.body(Body::empty()).unwrap()
}

async fn status_of(app: &axum::Router, jwt: Option<&str>, bearer: Option<&str>) -> StatusCode {
    request(app, with_jwt(jwt, bearer)).await.0
}

#[tokio::test]
async fn access_accepts_a_valid_token_with_audience_list() {
    let (app, _server) = loaded_app(None).await;

    assert_eq!(
        status_of(&app, Some(&valid_token()), None).await,
        StatusCode::OK
    );
}

#[tokio::test]
async fn access_accepts_a_single_string_audience() {
    let (app, _server) = loaded_app(None).await;
    let mut claims = claims();
    claims["aud"] = json!(AUD);

    let token = sign(KEY_A, "test-key-a", &claims);

    assert_eq!(status_of(&app, Some(&token), None).await, StatusCode::OK);
}

#[tokio::test]
async fn access_refuses_bad_tokens() {
    let (app, _server) = loaded_app(None).await;
    let mut cases: Vec<(&str, String)> = Vec::new();

    let mut expired = claims();
    expired["exp"] = json!(now_secs() - 3600);
    cases.push(("expired", sign(KEY_A, "test-key-a", &expired)));

    let mut slightly_late = claims();
    slightly_late["exp"] = json!(now_secs() - 30);
    // Within the 60 seconds of leeway: accepted, checked below.

    let mut audience = claims();
    audience["aud"] = json!(["another-aud"]);
    cases.push(("wrong audience", sign(KEY_A, "test-key-a", &audience)));

    let mut issuer = claims();
    issuer["iss"] = json!("https://other.cloudflareaccess.com");
    cases.push(("wrong issuer", sign(KEY_A, "test-key-a", &issuer)));

    let mut not_yet = claims();
    not_yet["nbf"] = json!(now_secs() + 3600);
    cases.push(("not before", sign(KEY_A, "test-key-a", &not_yet)));

    let mut no_exp = claims();
    no_exp.as_object_mut().unwrap().remove("exp");
    cases.push(("no exp", sign(KEY_A, "test-key-a", &no_exp)));

    cases.push((
        "signed by another key",
        sign(KEY_B, "test-key-a", &claims()),
    ));
    cases.push(("garbage", "not.a.jwt".to_owned()));
    cases.push(("empty", String::new()));

    // `alg: none` style token.
    let unsigned = {
        use base64ct::{Base64UrlUnpadded, Encoding};
        let header = Base64UrlUnpadded::encode_string(br#"{"alg":"none","kid":"test-key-a"}"#);
        let body = Base64UrlUnpadded::encode_string(claims().to_string().as_bytes());
        format!("{header}.{body}.")
    };
    cases.push(("alg none", unsigned));

    for (name, token) in &cases {
        assert_eq!(
            status_of(&app, Some(token), None).await,
            StatusCode::UNAUTHORIZED,
            "{name}"
        );
    }
    assert_eq!(
        status_of(&app, Some(&sign(KEY_A, "test-key-a", &slightly_late)), None).await,
        StatusCode::OK,
        "within leeway"
    );
}

#[tokio::test]
async fn unknown_kid_refreshes_the_keys_once_a_minute() {
    let (app, server) = loaded_app(None).await;
    assert_eq!(server.received_requests().await.unwrap().len(), 1);
    let token = sign(KEY_A, "unknown-kid", &claims());

    for _ in 0..3 {
        assert_eq!(
            status_of(&app, Some(&token), None).await,
            StatusCode::UNAUTHORIZED
        );
    }

    // The startup load plus one refresh, not one per bad token.
    assert_eq!(server.received_requests().await.unwrap().len(), 2);
}

#[tokio::test]
async fn unknown_kid_found_after_refresh_is_accepted() {
    let server = key_server().await;
    // Keys never loaded at startup: the first token triggers the fetch.
    let app = app_with_access(verifier(&server.uri()), None).await;

    assert_eq!(
        status_of(&app, Some(&valid_token()), None).await,
        StatusCode::OK
    );
}

#[tokio::test]
async fn access_without_loaded_keys_is_refused_but_the_bearer_works() {
    // Nothing listens there: the keys never load.
    let app = app_with_access(verifier("http://127.0.0.1:9/"), Some(TOKEN)).await;

    assert_eq!(
        status_of(&app, Some(&valid_token()), None).await,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        status_of(&app, None, Some("Bearer s3cret-token")).await,
        StatusCode::OK
    );
}

#[tokio::test]
async fn missing_header_is_refused_and_the_bearer_is_a_fallback() {
    let (app, _server) = loaded_app(Some(TOKEN)).await;

    assert_eq!(status_of(&app, None, None).await, StatusCode::UNAUTHORIZED);
    assert_eq!(
        status_of(&app, None, Some("Bearer wrong")).await,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        status_of(&app, None, Some("Bearer s3cret-token")).await,
        StatusCode::OK
    );
    assert_eq!(
        status_of(&app, Some(&valid_token()), None).await,
        StatusCode::OK
    );
    // A bad JWT with a good bearer still passes (either is enough).
    assert_eq!(
        status_of(&app, Some("junk"), Some("Bearer s3cret-token")).await,
        StatusCode::OK
    );
}

#[tokio::test]
async fn access_only_config_refuses_without_header() {
    let (app, _server) = loaded_app(None).await;

    let (status, headers, json) = request(&app, with_jwt(None, None)).await;

    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(json["error"]["code"], "unauthorized");
    assert_eq!(headers[header::WWW_AUTHENTICATE], "Bearer");
}

#[tokio::test]
async fn health_and_web_stay_open_with_access() {
    let (app, _server) = loaded_app(Some(TOKEN)).await;

    for path in ["/health", "/", "/fermata/39"] {
        let (status, _, _) = request(&app, get(path, None)).await;
        assert_eq!(status, StatusCode::OK, "{path}");
    }
}

#[tokio::test]
async fn access_refuses_tokens_without_kid_or_with_hs256() {
    let (app, _server) = loaded_app(None).await;

    let no_kid = encode(
        &Header::new(Algorithm::RS256),
        &claims(),
        &EncodingKey::from_rsa_pem(KEY_A.as_bytes()).unwrap(),
    )
    .unwrap();
    assert_eq!(
        status_of(&app, Some(&no_kid), None).await,
        StatusCode::UNAUTHORIZED
    );

    // Key confusion: HS256 with the public key bytes as the secret.
    let jwk: Value = serde_json::from_str(JWK_A).unwrap();
    let mut header = Header::new(Algorithm::HS256);
    header.kid = Some("test-key-a".to_owned());
    for secret in [jwk["n"].as_str().unwrap(), JWK_A] {
        let hs = encode(
            &header,
            &claims(),
            &EncodingKey::from_secret(secret.as_bytes()).unwrap(),
        )
        .unwrap();
        assert_eq!(
            status_of(&app, Some(&hs), None).await,
            StatusCode::UNAUTHORIZED
        );
    }
}

#[tokio::test]
async fn access_header_that_is_not_text_is_refused() {
    let (app, _server) = loaded_app(Some(TOKEN)).await;
    let bad = header::HeaderValue::from_bytes(b"\xff\xfe\x80").unwrap();
    let build = |bearer: Option<&str>| {
        let mut builder =
            Request::get("/api/favorites").header("Cf-Access-Jwt-Assertion", bad.clone());
        if let Some(bearer) = bearer {
            builder = builder.header(header::AUTHORIZATION, bearer);
        }
        builder.body(Body::empty()).unwrap()
    };

    assert_eq!(request(&app, build(None)).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(
        request(&app, build(Some("Bearer s3cret-token"))).await.0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn accesso_redirects_home_and_stays_open() {
    let (app, _server) = loaded_app(Some(TOKEN)).await;

    let (status, headers, _) =
        request(&app, get("/accesso?return=https://evil.example", None)).await;

    assert_eq!(status, StatusCode::SEE_OTHER);
    assert_eq!(headers[header::LOCATION], "/");
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
}
