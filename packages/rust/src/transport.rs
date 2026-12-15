//! How the client talks to the Rollout Lab API. The default is [`ReqwestTransport`]; tests and offline
//! demos can pass their own with [`transport_fn`].

use std::fmt;
use std::future::Future;
use std::pin::Pin;

/// A boxed, `Send` future, as returned by [`Transport::send`].
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// An error from the client's background work: a failed request or an unreadable response.
///
/// Flag reads never return errors. These reach you from [`crate::Client::refresh`],
/// [`crate::Client::flush`] and the `on_error` callback.
#[derive(Debug)]
#[non_exhaustive]
pub enum Error {
    /// The API answered with a non-2xx status.
    Status { request: &'static str, status: u16 },
    /// The request didn't complete (DNS, TLS, connection, timeout).
    Transport(Box<dyn std::error::Error + Send + Sync>),
    /// The response body wasn't the JSON the SDK expects.
    Decode(String),
    /// [`crate::ClientBuilder::build`] was called outside a Tokio runtime.
    NoRuntime,
    /// The default transport is turned off (no `reqwest` feature) and none was given.
    NoTransport,
}

impl Error {
    /// Wraps any error as [`Error::Transport`]. Handy in a custom [`Transport`].
    pub fn transport(e: impl Into<Box<dyn std::error::Error + Send + Sync>>) -> Self {
        Error::Transport(e.into())
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Status { request, status } => {
                write!(f, "rolloutlab: {request} failed ({status})")
            }
            Error::Transport(e) => write!(f, "rolloutlab: request failed: {e}"),
            Error::Decode(e) => write!(f, "rolloutlab: unexpected response: {e}"),
            Error::NoRuntime => {
                f.write_str("rolloutlab: Client::builder().build() must run inside a Tokio runtime")
            }
            Error::NoTransport => f.write_str(
                "rolloutlab: no HTTP transport (enable the `reqwest` feature or call .transport())",
            ),
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Error::Transport(e) => Some(e.as_ref()),
            _ => None,
        }
    }
}

/// HTTP method of an [`HttpRequest`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
}

/// A request the client wants to send.
#[derive(Debug, Clone)]
pub struct HttpRequest {
    pub method: Method,
    /// Full URL, e.g. `https://api.rolloutlab.dev/sdk/v1/flags`.
    pub url: String,
    /// Lower-case header names.
    pub headers: Vec<(String, String)>,
    /// JSON body, for POSTs.
    pub body: Option<Vec<u8>>,
}

impl HttpRequest {
    /// The URL's path, e.g. `/sdk/v1/flags`.
    pub fn path(&self) -> &str {
        let rest = self
            .url
            .split_once("://")
            .map_or(self.url.as_str(), |(_, r)| r);
        let path = rest.find('/').map_or("/", |i| &rest[i..]);
        path.split(['?', '#']).next().unwrap_or(path)
    }

    /// A header's value (case-insensitive name).
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

/// A response from the API.
#[derive(Debug, Clone, Default)]
pub struct HttpResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl HttpResponse {
    /// A response with a status and body.
    pub fn new(status: u16, body: impl Into<Vec<u8>>) -> Self {
        HttpResponse {
            status,
            headers: vec![],
            body: body.into(),
        }
    }

    /// Adds a header, builder style.
    #[must_use]
    pub fn with_header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }

    /// A header's value (case-insensitive name).
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

/// Sends the client's HTTP requests. Implement it to use another HTTP library, or use
/// [`transport_fn`] for a fake API in tests.
pub trait Transport: Send + Sync + 'static {
    fn send(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, Error>>;
}

/// A [`Transport`] from an async closure. Useful for tests and offline demos:
///
/// ```
/// use rolloutlab::{transport_fn, HttpResponse};
///
/// let offline = transport_fn(|req| async move {
///     Ok(if req.path() == "/sdk/v1/flags" {
///         HttpResponse::new(200, r#"{"flags":[]}"#)
///     } else {
///         HttpResponse::new(202, "")
///     })
/// });
/// ```
pub fn transport_fn<F, Fut>(f: F) -> FnTransport<F>
where
    F: Fn(HttpRequest) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<HttpResponse, Error>> + Send + 'static,
{
    FnTransport(f)
}

/// The [`Transport`] made by [`transport_fn`].
pub struct FnTransport<F>(F);

impl<F> fmt::Debug for FnTransport<F> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("FnTransport")
    }
}

impl<F, Fut> Transport for FnTransport<F>
where
    F: Fn(HttpRequest) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<HttpResponse, Error>> + Send + 'static,
{
    fn send(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, Error>> {
        Box::pin((self.0)(request))
    }
}

/// The default transport: [`reqwest`](https://docs.rs/reqwest) with rustls and a 10 second timeout.
#[cfg(feature = "reqwest")]
#[derive(Debug, Clone)]
pub struct ReqwestTransport {
    client: reqwest::Client,
}

#[cfg(feature = "reqwest")]
impl ReqwestTransport {
    /// A transport with its own connection pool.
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        ReqwestTransport { client }
    }

    /// Reuses your app's `reqwest::Client` (its pool, proxy and TLS settings).
    pub fn with_client(client: reqwest::Client) -> Self {
        ReqwestTransport { client }
    }
}

#[cfg(feature = "reqwest")]
impl Default for ReqwestTransport {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(feature = "reqwest")]
impl Transport for ReqwestTransport {
    fn send(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, Error>> {
        Box::pin(async move {
            let mut req = match request.method {
                Method::Get => self.client.get(&request.url),
                Method::Post => self.client.post(&request.url),
            };
            for (k, v) in &request.headers {
                req = req.header(k.as_str(), v.as_str());
            }
            if let Some(body) = request.body {
                req = req.body(body);
            }
            let res = req.send().await.map_err(Error::transport)?;
            let status = res.status().as_u16();
            let headers = res
                .headers()
                .iter()
                .filter_map(|(k, v)| Some((k.as_str().to_owned(), v.to_str().ok()?.to_owned())))
                .collect();
            let body = res.bytes().await.map_err(Error::transport)?.to_vec();
            Ok(HttpResponse {
                status,
                headers,
                body,
            })
        })
    }
}
