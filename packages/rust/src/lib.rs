#![doc = include_str!("../README.md")]
#![cfg_attr(docsrs, feature(doc_cfg))]
#![warn(missing_debug_implementations)]

mod evaluate;
mod hash;
mod js;
mod types;

#[cfg(feature = "client")]
mod client;
#[cfg(feature = "client")]
mod transport;

pub use evaluate::{evaluate, evaluate_all};
pub use hash::{bucket, hash32};
pub use types::{Context, ErrorKind, EvalResult, Reason, ReasonKind};

#[cfg(feature = "client")]
pub use client::{Client, ClientBuilder, ContextArg, Mode, Subscription};
#[cfg(feature = "reqwest")]
pub use transport::ReqwestTransport;
#[cfg(feature = "client")]
pub use transport::{transport_fn, BoxFuture, Error, HttpRequest, HttpResponse, Method, Transport};

/// Re-exported so you can build contexts and fallbacks with `json!` without adding serde_json yourself.
pub use serde_json;
